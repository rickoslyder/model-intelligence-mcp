------------------------- MODULE CacheRefreshSingleFlight -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  Readers,
  MaxEpoch,
  AllowDuplicateFetch,
  SkipEpochCheck,
  LeakInFlightOnError

VARIABLES
  cacheState,
  cacheEpoch,
  cacheValEpoch,
  inflightLeader,
  activeFetches,
  fetchStartEpoch,
  readerState

vars == <<cacheState, cacheEpoch, cacheValEpoch, inflightLeader,
          activeFetches, fetchStartEpoch, readerState>>

CacheStates == {"empty", "fresh", "stale"}
ReaderStates == {"idle", "fetching", "joined", "served_fresh", "served_stale", "failed"}

Init ==
  /\ cacheState = "empty"
  /\ cacheEpoch = 0
  /\ cacheValEpoch = 0
  /\ inflightLeader = "none"
  /\ activeFetches = {}
  /\ fetchStartEpoch = [r \in Readers |-> 0]
  /\ readerState = [r \in Readers |-> "idle"]

TypeOK ==
  /\ cacheState \in CacheStates
  /\ cacheEpoch \in 0..MaxEpoch
  /\ cacheValEpoch \in 0..MaxEpoch
  /\ inflightLeader \in Readers \cup {"none"}
  /\ activeFetches \subseteq Readers
  /\ fetchStartEpoch \in [Readers -> 0..MaxEpoch]
  /\ readerState \in [Readers -> ReaderStates]

\* Reader gets a fresh cache hit without starting any upstream fetch.
ReaderHitFresh(r) ==
  /\ readerState[r] = "idle"
  /\ cacheState = "fresh"
  /\ readerState' = [readerState EXCEPT ![r] = "served_fresh"]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch, inflightLeader,
                 activeFetches, fetchStartEpoch>>

\* Reader misses or sees stale entry and starts an upstream refresh.
ReaderStartFetch(r) ==
  /\ readerState[r] = "idle"
  /\ cacheState # "fresh"
  /\ (AllowDuplicateFetch \/ inflightLeader = "none")
  /\ inflightLeader' = IF inflightLeader = "none" THEN r ELSE inflightLeader
  /\ activeFetches' = activeFetches \cup {r}
  /\ fetchStartEpoch' = [fetchStartEpoch EXCEPT ![r] = cacheEpoch]
  /\ readerState' = [readerState EXCEPT ![r] = "fetching"]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch>>

\* Concurrent reader coalesces onto the already in-flight refresh.
ReaderJoinInFlight(r) ==
  /\ readerState[r] = "idle"
  /\ cacheState # "fresh"
  /\ inflightLeader # "none"
  /\ readerState' = [readerState EXCEPT ![r] = "joined"]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch, inflightLeader,
                 activeFetches, fetchStartEpoch>>

\* Active upstream refresh succeeds; writes cache ONLY if epoch matches (unless buggy).
FetchSucceed(r) ==
  /\ r \in activeFetches
  /\ LET canWrite == SkipEpochCheck \/ (fetchStartEpoch[r] = cacheEpoch)
         isLeader == (inflightLeader = r)
     IN
       /\ cacheState' = IF canWrite THEN "fresh" ELSE cacheState
       /\ cacheValEpoch' = IF canWrite THEN fetchStartEpoch[r] ELSE cacheValEpoch
       /\ activeFetches' = activeFetches \ {r}
       /\ inflightLeader' = IF isLeader THEN "none" ELSE inflightLeader
       /\ readerState' =
            [x \in Readers |->
              IF x = r THEN "served_fresh"
              ELSE IF isLeader /\ readerState[x] = "joined" THEN "served_fresh"
              ELSE readerState[x]]
  /\ UNCHANGED <<cacheEpoch, fetchStartEpoch>>

\* Active upstream refresh fails; cleans up inflight (unless buggy) and falls back to stale if same epoch.
FetchFail(r) ==
  /\ r \in activeFetches
  /\ LET hasValidStale == (cacheState = "stale") /\ (fetchStartEpoch[r] = cacheEpoch)
         outcome == IF hasValidStale THEN "served_stale" ELSE "failed"
         isLeader == (inflightLeader = r)
     IN
       /\ activeFetches' = activeFetches \ {r}
       /\ inflightLeader' =
            IF LeakInFlightOnError THEN inflightLeader
            ELSE IF isLeader THEN "none"
            ELSE inflightLeader
       /\ readerState' =
            [x \in Readers |->
              IF x = r THEN outcome
              ELSE IF isLeader /\ readerState[x] = "joined" THEN outcome
              ELSE readerState[x]]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch, fetchStartEpoch>>

\* Fresh entry expires into stale grace window.
ExpireTTL ==
  /\ cacheState = "fresh"
  /\ cacheState' = "stale"
  /\ UNCHANGED <<cacheEpoch, cacheValEpoch, inflightLeader, activeFetches,
                 fetchStartEpoch, readerState>>

\* Explicit invalidation / clear bumps generation epoch and empties cached value.
Invalidate ==
  /\ cacheEpoch < MaxEpoch
  /\ cacheEpoch' = cacheEpoch + 1
  /\ cacheState' = "empty"
  /\ cacheValEpoch' = 0
  /\ UNCHANGED <<inflightLeader, activeFetches, fetchStartEpoch, readerState>>

\* Reader completes request and returns to idle for another read.
ReaderReset(r) ==
  /\ readerState[r] \in {"served_fresh", "served_stale", "failed"}
  /\ readerState' = [readerState EXCEPT ![r] = "idle"]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch, inflightLeader,
                 activeFetches, fetchStartEpoch>>

Next ==
  \/ \E r \in Readers : ReaderHitFresh(r)
  \/ \E r \in Readers : ReaderStartFetch(r)
  \/ \E r \in Readers : ReaderJoinInFlight(r)
  \/ \E r \in Readers : FetchSucceed(r)
  \/ \E r \in Readers : FetchFail(r)
  \/ ExpireTTL
  \/ Invalidate
  \/ \E r \in Readers : ReaderReset(r)

Spec == Init /\ [][Next]_vars

\* Safety Invariant 1: Single-flight deduplication (at most one concurrent upstream fetch).
AtMostOneConcurrentFetch ==
  Cardinality(activeFetches) <= 1

\* Safety Invariant 2: A pre-invalidation refresh NEVER overwrites post-invalidation cache state.
NoStaleEpochOverwrite ==
  cacheState # "empty" => cacheValEpoch = cacheEpoch

\* Safety Invariant 3: The in-flight registry never leaks a dead/finished leader.
InFlightMatchesActiveFetch ==
  inflightLeader # "none" => inflightLeader \in activeFetches

===============================================================================
