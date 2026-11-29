------------------------- MODULE CacheRefreshSingleFlight -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  Readers,
  MaxEpoch,
  AllowDuplicateFetch,
  SkipEpochCheck,
  LeakInFlightOnError,
  AllowStaleJoin

VARIABLES
  cacheState,
  cacheEpoch,
  cacheValEpoch,
  inflightLeader,
  activeFetches,
  fetchStartEpoch,
  readerState,
  readerStartEpoch,
  readerLeader

vars == <<cacheState, cacheEpoch, cacheValEpoch, inflightLeader,
          activeFetches, fetchStartEpoch, readerState, readerStartEpoch,
          readerLeader>>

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
  /\ readerStartEpoch = [r \in Readers |-> 0]
  /\ readerLeader = [r \in Readers |-> "none"]

TypeOK ==
  /\ cacheState \in CacheStates
  /\ cacheEpoch \in 0..MaxEpoch
  /\ cacheValEpoch \in 0..MaxEpoch
  /\ inflightLeader \in Readers \cup {"none"}
  /\ activeFetches \subseteq Readers
  /\ fetchStartEpoch \in [Readers -> 0..MaxEpoch]
  /\ readerState \in [Readers -> ReaderStates]
  /\ readerStartEpoch \in [Readers -> 0..MaxEpoch]
  /\ readerLeader \in [Readers -> Readers \cup {"none"}]

\* Reader gets a fresh cache hit without starting any upstream fetch.
ReaderHitFresh(r) ==
  /\ readerState[r] = "idle"
  /\ cacheState = "fresh"
  /\ readerState' = [readerState EXCEPT ![r] = "served_fresh"]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch, inflightLeader,
                 activeFetches, fetchStartEpoch, readerStartEpoch, readerLeader>>

\* Reader misses or sees stale entry and starts an upstream refresh.
ReaderStartFetch(r) ==
  /\ readerState[r] = "idle"
  /\ cacheState # "fresh"
  /\ (AllowDuplicateFetch \/ inflightLeader = "none")
  /\ inflightLeader' = IF inflightLeader = "none" THEN r ELSE inflightLeader
  /\ activeFetches' = activeFetches \cup {r}
  /\ fetchStartEpoch' = [fetchStartEpoch EXCEPT ![r] = cacheEpoch]
  /\ readerStartEpoch' = [readerStartEpoch EXCEPT ![r] = cacheEpoch]
  /\ readerLeader' = [readerLeader EXCEPT ![r] = "none"]
  /\ readerState' = [readerState EXCEPT ![r] = "fetching"]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch>>

\* Concurrent reader coalesces onto the active in-flight refresh.
ReaderJoinInFlight(r) ==
  /\ readerState[r] = "idle"
  /\ cacheState # "fresh"
  /\ inflightLeader # "none"
  /\ readerState' = [readerState EXCEPT ![r] = "joined"]
  /\ readerStartEpoch' = [readerStartEpoch EXCEPT ![r] = cacheEpoch]
  /\ readerLeader' = [readerLeader EXCEPT ![r] = inflightLeader]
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
              ELSE IF readerState[x] = "joined" /\ readerLeader[x] = r THEN "served_fresh"
              ELSE readerState[x]]
       /\ readerLeader' =
            [x \in Readers |->
              IF readerState[x] = "joined" /\ readerLeader[x] = r THEN "none"
              ELSE readerLeader[x]]
  /\ UNCHANGED <<cacheEpoch, fetchStartEpoch, readerStartEpoch>>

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
              ELSE IF readerState[x] = "joined" /\ readerLeader[x] = r THEN outcome
              ELSE readerState[x]]
       /\ readerLeader' =
            [x \in Readers |->
              IF readerState[x] = "joined" /\ readerLeader[x] = r THEN "none"
              ELSE readerLeader[x]]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch, fetchStartEpoch, readerStartEpoch>>

\* Fresh entry expires into stale grace window.
ExpireTTL ==
  /\ cacheState = "fresh"
  /\ cacheState' = "stale"
  /\ UNCHANGED <<cacheEpoch, cacheValEpoch, inflightLeader, activeFetches,
                 fetchStartEpoch, readerState, readerStartEpoch, readerLeader>>

\* Explicit invalidation / clear bumps generation epoch, empties cached value,
\* and detaches any superseded pre-invalidation in-flight leader (unless buggy).
Invalidate ==
  /\ cacheEpoch < MaxEpoch
  /\ cacheEpoch' = cacheEpoch + 1
  /\ cacheState' = "empty"
  /\ cacheValEpoch' = 0
  /\ inflightLeader' = IF AllowStaleJoin THEN inflightLeader ELSE "none"
  /\ UNCHANGED <<activeFetches, fetchStartEpoch, readerState, readerStartEpoch, readerLeader>>

\* Reader completes request and returns to idle for another read.
ReaderReset(r) ==
  /\ readerState[r] \in {"served_fresh", "served_stale", "failed"}
  /\ readerState' = [readerState EXCEPT ![r] = "idle"]
  /\ UNCHANGED <<cacheState, cacheEpoch, cacheValEpoch, inflightLeader,
                 activeFetches, fetchStartEpoch, readerStartEpoch, readerLeader>>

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

\* Safety Invariant 1: Per-epoch single-flight deduplication (at most one concurrent upstream fetch per epoch).
AtMostOneConcurrentFetch ==
  \A e \in 0..MaxEpoch :
    Cardinality({r \in activeFetches : fetchStartEpoch[r] = e}) <= 1

\* Safety Invariant 2: A pre-invalidation refresh NEVER overwrites post-invalidation cache state.
NoStaleEpochOverwrite ==
  cacheState # "empty" => cacheValEpoch = cacheEpoch

\* Safety Invariant 3: The in-flight registry never leaks a dead/finished leader.
InFlightMatchesActiveFetch ==
  inflightLeader # "none" => inflightLeader \in activeFetches

\* Safety Invariant 4: Post-invalidation callers NEVER join a stale pre-invalidation in-flight fetch.
NoStaleInFlightJoin ==
  \A r \in Readers :
    readerState[r] = "joined" =>
      (readerLeader[r] # "none" /\ fetchStartEpoch[readerLeader[r]] >= readerStartEpoch[r])

===============================================================================
