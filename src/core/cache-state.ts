/**
 * Canonical Layer-0 pure cache & single-flight state machine.
 * Zero I/O, zero external dependencies, erasable TypeScript syntax only.
 * Live-exported directly to Lean 4 (formal/lean/ModelIntelTables/Generated.lean).
 */

export const CACHE_STATES = [
  'empty',
  'fresh',
  'stale',
  'refreshing',
  'failed',
] as const;

export type CacheState = (typeof CACHE_STATES)[number];

export const CACHE_LOOKUP_OUTCOMES = [
  'hit_fresh',
  'hit_stale',
  'miss',
] as const;

export type CacheLookupOutcome = (typeof CACHE_LOOKUP_OUTCOMES)[number];

export const CACHE_READ_ACTIONS = [
  'serve_fresh',
  'start_refresh',
  'join_inflight',
] as const;

export type CacheReadAction = (typeof CACHE_READ_ACTIONS)[number];

export const CACHE_EVENTS = [
  'refresh_start',
  'refresh_succeed_same_epoch',
  'refresh_succeed_stale_epoch',
  'refresh_fail_with_stale',
  'refresh_fail_no_stale',
  'invalidate',
  'evict',
] as const;

export type CacheEvent = (typeof CACHE_EVENTS)[number];

export interface CacheReadDecisionRule {
  readonly state: CacheState;
  readonly hasInFlight: boolean;
  readonly forceRefresh: boolean;
  readonly action: CacheReadAction;
  readonly startsUpstreamFetch: boolean;
}

export interface CacheTransitionRule {
  readonly fromState: CacheState;
  readonly event: CacheEvent;
  readonly nextState: CacheState;
  readonly writeCache: boolean;
  readonly serveStale: boolean;
  readonly clearInFlight: boolean;
  readonly bumpEpoch: boolean;
}

export const CACHE_DEFAULTS = {
  maxEntries: 500,
  maxFileSizeBytes: 16 * 1024 * 1024,
  staleGraceMs: 24 * 60 * 60 * 1000,
  persistIntervalMs: 5 * 60 * 1000,
  maxQuarantineFiles: 5,
  maxKeyEpochs: 1000,
} as const;

/**
 * Pure lookup classification from entry presence and freshness timestamps.
 */
export function classifyCacheEntry(
  exists: boolean,
  nowMs: number,
  expiresAtMs: number,
  staleUntilMs: number
): CacheLookupOutcome {
  if (!exists) {
    return 'miss';
  }
  if (nowMs <= expiresAtMs) {
    return 'hit_fresh';
  }
  if (nowMs <= staleUntilMs) {
    return 'hit_stale';
  }
  return 'miss';
}

/**
 * Total canonical read-decision table for single-flight cache access.
 * Covers all 5 states x 2 hasInFlight x 2 forceRefresh = 20 combinations.
 */
export function decideSingleFlightRead(
  state: CacheState,
  hasInFlight: boolean,
  forceRefresh: boolean
): CacheReadDecisionRule {
  // Fresh hit with no forceRefresh always serves immediately without upstream I/O
  if (state === 'fresh' && !forceRefresh) {
    return {
      state,
      hasInFlight,
      forceRefresh,
      action: 'serve_fresh',
      startsUpstreamFetch: false,
    };
  }

  // If a refresh is already in flight for this key, coalesce onto it
  if (hasInFlight) {
    return {
      state,
      hasInFlight,
      forceRefresh,
      action: 'join_inflight',
      startsUpstreamFetch: false,
    };
  }

  // Otherwise start a single new refresh
  return {
    state,
    hasInFlight,
    forceRefresh,
    action: 'start_refresh',
    startsUpstreamFetch: true,
  };
}

export const CACHE_READ_DECISION_TABLE: readonly CacheReadDecisionRule[] = (() => {
  const rows: CacheReadDecisionRule[] = [];
  for (const state of CACHE_STATES) {
    for (const hasInFlight of [false, true]) {
      for (const forceRefresh of [false, true]) {
        rows.push(decideSingleFlightRead(state, hasInFlight, forceRefresh));
      }
    }
  }
  return rows;
})();

/**
 * Total canonical state transition function for cache lifecycle events.
 * Covers all 5 states x 7 events = 35 combinations.
 */
export function transitionCacheState(
  fromState: CacheState,
  event: CacheEvent
): CacheTransitionRule {
  switch (event) {
    case 'refresh_start':
      return {
        fromState,
        event,
        nextState: 'refreshing',
        writeCache: false,
        serveStale: false,
        clearInFlight: false,
        bumpEpoch: false,
      };

    case 'refresh_succeed_same_epoch':
      return {
        fromState,
        event,
        nextState: 'fresh',
        writeCache: true,
        serveStale: false,
        clearInFlight: true,
        bumpEpoch: false,
      };

    case 'refresh_succeed_stale_epoch':
      // Invalidation happened while refresh was in flight: NEVER overwrite cache
      return {
        fromState,
        event,
        nextState: fromState === 'refreshing' ? 'empty' : fromState,
        writeCache: false,
        serveStale: false,
        clearInFlight: true,
        bumpEpoch: false,
      };

    case 'refresh_fail_with_stale':
      return {
        fromState,
        event,
        nextState: 'stale',
        writeCache: false,
        serveStale: true,
        clearInFlight: true,
        bumpEpoch: false,
      };

    case 'refresh_fail_no_stale':
      return {
        fromState,
        event,
        nextState: 'failed',
        writeCache: false,
        serveStale: false,
        clearInFlight: true,
        bumpEpoch: false,
      };

    case 'invalidate':
      return {
        fromState,
        event,
        nextState: 'empty',
        writeCache: false,
        serveStale: false,
        clearInFlight: true,
        bumpEpoch: true,
      };

    case 'evict':
      return {
        fromState,
        event,
        nextState: 'empty',
        writeCache: false,
        serveStale: false,
        clearInFlight: false,
        bumpEpoch: false,
      };
  }
}

export const CACHE_TRANSITION_TABLE: readonly CacheTransitionRule[] = (() => {
  const rows: CacheTransitionRule[] = [];
  for (const state of CACHE_STATES) {
    for (const event of CACHE_EVENTS) {
      rows.push(transitionCacheState(state, event));
    }
  }
  return rows;
})();
