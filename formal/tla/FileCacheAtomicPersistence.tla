----------------------- MODULE FileCacheAtomicPersistence -----------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  Writers,
  MaxGen,
  WriteInPlace,
  SharedTempPath,
  SkipTempCleanupOnFail

VARIABLES
  diskFile,
  diskGen,
  tempFiles,
  tempGen,
  writerState,
  readerObserved,
  quarantinedCount,
  nextGen

vars == <<diskFile, diskGen, tempFiles, tempGen, writerState,
          readerObserved, quarantinedCount, nextGen>>

DiskStates == {"missing", "valid_v1", "valid_v2", "partial", "corrupt"}
TempStates == {"none", "writing", "synced"}
WriterStates == {"idle", "writing_tmp", "synced_tmp", "failed"}
ReaderStates == {"none", "miss", "valid_v1", "valid_v2", "torn_read"}

ValidTag(g) == IF g % 2 = 1 THEN "valid_v1" ELSE "valid_v2"

Init ==
  /\ diskFile = "missing"
  /\ diskGen = 0
  /\ tempFiles = [w \in Writers |-> "none"]
  /\ tempGen = [w \in Writers |-> 0]
  /\ writerState = [w \in Writers |-> "idle"]
  /\ readerObserved = "none"
  /\ quarantinedCount = 0
  /\ nextGen = 1

TypeOK ==
  /\ diskFile \in DiskStates
  /\ diskGen \in 0..MaxGen
  /\ tempFiles \in [Writers -> TempStates]
  /\ tempGen \in [Writers -> 0..MaxGen]
  /\ writerState \in [Writers -> WriterStates]
  /\ readerObserved \in ReaderStates
  /\ quarantinedCount \in 0..2
  /\ nextGen \in 1..(MaxGen + 1)

\* Writer starts writing a new snapshot generation.
WriterBegin(w) ==
  /\ writerState[w] = "idle"
  /\ nextGen <= MaxGen
  /\ LET g == nextGen IN
       /\ nextGen' = nextGen + 1
       /\ tempGen' = [tempGen EXCEPT ![w] = g]
       /\ writerState' = [writerState EXCEPT ![w] = "writing_tmp"]
       /\ IF WriteInPlace THEN
            /\ diskFile' = "partial"
            /\ UNCHANGED tempFiles
          ELSE
            /\ UNCHANGED diskFile
            /\ IF SharedTempPath THEN
                 \* Buggy fixed `.tmp` filename: another writer opening `.tmp` truncates any existing synced temp file.
                 tempFiles' = [x \in Writers |->
                   IF x = w THEN "writing"
                   ELSE IF tempFiles[x] = "synced" THEN "writing"
                   ELSE tempFiles[x]]
               ELSE
                 tempFiles' = [tempFiles EXCEPT ![w] = "writing"]
  /\ UNCHANGED <<diskGen, readerObserved, quarantinedCount>>

\* Writer finishes writing bytes and fsyncs its temp file.
WriterSync(w) ==
  /\ writerState[w] = "writing_tmp"
  /\ writerState' = [writerState EXCEPT ![w] = "synced_tmp"]
  /\ IF WriteInPlace THEN
       UNCHANGED tempFiles
     ELSE
       tempFiles' = [tempFiles EXCEPT ![w] = "synced"]
  /\ UNCHANGED <<diskFile, diskGen, tempGen, readerObserved, quarantinedCount, nextGen>>

\* Writer atomically renames its synced temp file into place (or finishes in-place write).
WriterCommitRename(w) ==
  /\ writerState[w] = "synced_tmp"
  /\ IF WriteInPlace THEN
       /\ diskFile' = ValidTag(tempGen[w])
       /\ diskGen' = tempGen[w]
       /\ UNCHANGED tempFiles
     ELSE
       /\ IF tempFiles[w] = "synced" THEN
            /\ diskFile' = ValidTag(tempGen[w])
            /\ diskGen' = tempGen[w]
          ELSE
            \* Shared temp path was clobbered before rename -> torn snapshot lands on disk!
            /\ diskFile' = "partial"
            /\ UNCHANGED diskGen
       /\ tempFiles' = [tempFiles EXCEPT ![w] = "none"]
  /\ writerState' = [writerState EXCEPT ![w] = "idle"]
  /\ UNCHANGED <<tempGen, readerObserved, quarantinedCount, nextGen>>

\* Writer encounters I/O error mid-write or before rename.
WriterFail(w) ==
  /\ writerState[w] \in {"writing_tmp", "synced_tmp"}
  /\ writerState' = [writerState EXCEPT ![w] = "failed"]
  /\ IF WriteInPlace \/ SkipTempCleanupOnFail THEN
       UNCHANGED tempFiles
     ELSE
       tempFiles' = [tempFiles EXCEPT ![w] = "none"]
  /\ UNCHANGED <<diskFile, diskGen, tempGen, readerObserved, quarantinedCount, nextGen>>

\* Failed writer resets back to idle after cleanup.
WriterRecover(w) ==
  /\ writerState[w] = "failed"
  /\ tempFiles[w] = "none"
  /\ writerState' = [writerState EXCEPT ![w] = "idle"]
  /\ UNCHANGED <<diskFile, diskGen, tempFiles, tempGen, readerObserved, quarantinedCount, nextGen>>

\* External disk corruption damages a previously valid cache file.
DiskExternalCorrupt ==
  /\ diskFile \in {"valid_v1", "valid_v2"}
  /\ quarantinedCount < 2
  /\ diskFile' = "corrupt"
  /\ UNCHANGED <<diskGen, tempFiles, tempGen, writerState, readerObserved, quarantinedCount, nextGen>>

\* Reader loads the cache file; quarantines corrupt JSON into a clean miss.
ReaderLoad ==
  /\ readerObserved = "none"
  /\ CASE diskFile = "missing" ->
            /\ readerObserved' = "miss"
            /\ UNCHANGED <<diskFile, quarantinedCount>>
       [] diskFile \in {"valid_v1", "valid_v2"} ->
            /\ readerObserved' = diskFile
            /\ UNCHANGED <<diskFile, quarantinedCount>>
       [] diskFile = "corrupt" ->
            /\ diskFile' = "missing"
            /\ quarantinedCount' = quarantinedCount + 1
            /\ readerObserved' = "miss"
       [] diskFile = "partial" ->
            /\ readerObserved' = "torn_read"
            /\ UNCHANGED <<diskFile, quarantinedCount>>
  /\ UNCHANGED <<diskGen, tempFiles, tempGen, writerState, nextGen>>

\* Explicit delete() / deleteKey() safely unlinks a committed or corrupt file while racing concurrent save() writes.
DeleteFile ==
  /\ diskFile \in {"valid_v1", "valid_v2", "corrupt"}
  /\ diskFile' = "missing"
  /\ diskGen' = 0
  /\ UNCHANGED <<tempFiles, tempGen, writerState, readerObserved, quarantinedCount, nextGen>>

\* Reader finishes consuming observed result.
ReaderClear ==
  /\ readerObserved # "none"
  /\ readerObserved' = "none"
  /\ UNCHANGED <<diskFile, diskGen, tempFiles, tempGen, writerState, quarantinedCount, nextGen>>

Next ==
  \/ \E w \in Writers : WriterBegin(w)
  \/ \E w \in Writers : WriterSync(w)
  \/ \E w \in Writers : WriterCommitRename(w)
  \/ \E w \in Writers : WriterFail(w)
  \/ \E w \in Writers : WriterRecover(w)
  \/ DiskExternalCorrupt
  \/ DeleteFile
  \/ ReaderLoad
  \/ ReaderClear

Spec == Init /\ [][Next]_vars

\* Safety Invariant 1: Readers NEVER observe a torn/partial file write.
ReaderNeverSeesTornWrite ==
  readerObserved # "torn_read"

\* Safety Invariant 2: The committed cache file on disk is NEVER in a partial state.
DiskNeverPartial ==
  diskFile # "partial"

\* Safety Invariant 3: Failed or idle writers NEVER leave orphaned temporary files behind.
NoOrphanedTempFile ==
  \A w \in Writers : writerState[w] \in {"idle", "failed"} => tempFiles[w] = "none"

===============================================================================
