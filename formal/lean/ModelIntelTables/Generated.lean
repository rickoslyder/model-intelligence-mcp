/-!
  AUTO-GENERATED FILE — DO NOT EDIT BY HAND.
  Generated from live Layer-0 TypeScript tables in src/core/*.ts
  by scripts/export_state_tables.mjs.
-/

namespace ModelIntelTables

-- ============================================================================
-- 1. Canonical Cache & Single-Flight State Machine (src/core/cache-state.ts)
-- ============================================================================

inductive CacheState where
  | empty
  | fresh
  | stale
  | refreshing
  | failed
  deriving DecidableEq, Repr

def allCacheStates : List CacheState := [.empty, .fresh, .stale, .refreshing, .failed]

inductive CacheReadAction where
  | serve_fresh
  | start_refresh
  | join_inflight
  | serve_stale_on_error
  deriving DecidableEq, Repr

def allCacheReadActions : List CacheReadAction := [.serve_fresh, .start_refresh, .join_inflight, .serve_stale_on_error]

inductive CacheEvent where
  | refresh_start
  | refresh_succeed_same_epoch
  | refresh_succeed_stale_epoch
  | refresh_fail_with_stale
  | refresh_fail_no_stale
  | invalidate
  | evict
  deriving DecidableEq, Repr

def allCacheEvents : List CacheEvent := [.refresh_start, .refresh_succeed_same_epoch, .refresh_succeed_stale_epoch, .refresh_fail_with_stale, .refresh_fail_no_stale, .invalidate, .evict]

structure CacheReadDecision where
  action : CacheReadAction
  startsUpstreamFetch : Bool
  deriving DecidableEq, Repr

def cacheReadDecision (state : CacheState) (hasInFlight : Bool) (forceRefresh : Bool) : CacheReadDecision :=
  match state, hasInFlight, forceRefresh with
  | .empty, false, false => { action := .start_refresh, startsUpstreamFetch := true }
  | .empty, false, true => { action := .start_refresh, startsUpstreamFetch := true }
  | .empty, true, false => { action := .join_inflight, startsUpstreamFetch := false }
  | .empty, true, true => { action := .join_inflight, startsUpstreamFetch := false }
  | .fresh, false, false => { action := .serve_fresh, startsUpstreamFetch := false }
  | .fresh, false, true => { action := .start_refresh, startsUpstreamFetch := true }
  | .fresh, true, false => { action := .serve_fresh, startsUpstreamFetch := false }
  | .fresh, true, true => { action := .join_inflight, startsUpstreamFetch := false }
  | .stale, false, false => { action := .start_refresh, startsUpstreamFetch := true }
  | .stale, false, true => { action := .start_refresh, startsUpstreamFetch := true }
  | .stale, true, false => { action := .join_inflight, startsUpstreamFetch := false }
  | .stale, true, true => { action := .join_inflight, startsUpstreamFetch := false }
  | .refreshing, false, false => { action := .start_refresh, startsUpstreamFetch := true }
  | .refreshing, false, true => { action := .start_refresh, startsUpstreamFetch := true }
  | .refreshing, true, false => { action := .join_inflight, startsUpstreamFetch := false }
  | .refreshing, true, true => { action := .join_inflight, startsUpstreamFetch := false }
  | .failed, false, false => { action := .start_refresh, startsUpstreamFetch := true }
  | .failed, false, true => { action := .start_refresh, startsUpstreamFetch := true }
  | .failed, true, false => { action := .join_inflight, startsUpstreamFetch := false }
  | .failed, true, true => { action := .join_inflight, startsUpstreamFetch := false }

structure CacheTransition where
  nextState : CacheState
  writeCache : Bool
  serveStale : Bool
  clearInFlight : Bool
  bumpEpoch : Bool
  deriving DecidableEq, Repr

def cacheTransition (fromState : CacheState) (event : CacheEvent) : CacheTransition :=
  match fromState, event with
  | .empty, .refresh_start => { nextState := .refreshing, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .empty, .refresh_succeed_same_epoch => { nextState := .fresh, writeCache := true, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .empty, .refresh_succeed_stale_epoch => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .empty, .refresh_fail_with_stale => { nextState := .stale, writeCache := false, serveStale := true, clearInFlight := true, bumpEpoch := false }
  | .empty, .refresh_fail_no_stale => { nextState := .failed, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .empty, .invalidate => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := true }
  | .empty, .evict => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .fresh, .refresh_start => { nextState := .refreshing, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .fresh, .refresh_succeed_same_epoch => { nextState := .fresh, writeCache := true, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .fresh, .refresh_succeed_stale_epoch => { nextState := .fresh, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .fresh, .refresh_fail_with_stale => { nextState := .stale, writeCache := false, serveStale := true, clearInFlight := true, bumpEpoch := false }
  | .fresh, .refresh_fail_no_stale => { nextState := .failed, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .fresh, .invalidate => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := true }
  | .fresh, .evict => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .stale, .refresh_start => { nextState := .refreshing, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .stale, .refresh_succeed_same_epoch => { nextState := .fresh, writeCache := true, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .stale, .refresh_succeed_stale_epoch => { nextState := .stale, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .stale, .refresh_fail_with_stale => { nextState := .stale, writeCache := false, serveStale := true, clearInFlight := true, bumpEpoch := false }
  | .stale, .refresh_fail_no_stale => { nextState := .failed, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .stale, .invalidate => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := true }
  | .stale, .evict => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .refreshing, .refresh_start => { nextState := .refreshing, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .refreshing, .refresh_succeed_same_epoch => { nextState := .fresh, writeCache := true, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .refreshing, .refresh_succeed_stale_epoch => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .refreshing, .refresh_fail_with_stale => { nextState := .stale, writeCache := false, serveStale := true, clearInFlight := true, bumpEpoch := false }
  | .refreshing, .refresh_fail_no_stale => { nextState := .failed, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .refreshing, .invalidate => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := true }
  | .refreshing, .evict => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .failed, .refresh_start => { nextState := .refreshing, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }
  | .failed, .refresh_succeed_same_epoch => { nextState := .fresh, writeCache := true, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .failed, .refresh_succeed_stale_epoch => { nextState := .failed, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .failed, .refresh_fail_with_stale => { nextState := .stale, writeCache := false, serveStale := true, clearInFlight := true, bumpEpoch := false }
  | .failed, .refresh_fail_no_stale => { nextState := .failed, writeCache := false, serveStale := false, clearInFlight := true, bumpEpoch := false }
  | .failed, .invalidate => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := true }
  | .failed, .evict => { nextState := .empty, writeCache := false, serveStale := false, clearInFlight := false, bumpEpoch := false }

def cacheMaxEntries : Nat := 500
def cacheMaxFileSizeBytes : Nat := 16777216

-- ============================================================================
-- 2. Canonical HTTP Classification & Retry Policy (src/core/http-policy.ts)
-- ============================================================================

inductive HttpOutcome where
  | ok_2xx
  | redirect_3xx
  | client_4xx
  | rate_limit_429
  | server_5xx
  | network_error
  | timeout
  | response_too_large
  | invalid_payload
  deriving DecidableEq, Repr

def allHttpOutcomes : List HttpOutcome := [.ok_2xx, .redirect_3xx, .client_4xx, .rate_limit_429, .server_5xx, .network_error, .timeout, .response_too_large, .invalid_payload]

inductive RetryBackoffKind where
  | none
  | standard
  | rate_limit
  deriving DecidableEq, Repr

def allRetryBackoffKinds : List RetryBackoffKind := [.none, .standard, .rate_limit]

structure HttpPolicy where
  retryable : Bool
  backoffKind : RetryBackoffKind
  isSecurityBlock : Bool
  isSuccess : Bool
  deriving DecidableEq, Repr

def httpPolicy (outcome : HttpOutcome) : HttpPolicy :=
  match outcome with
  | .ok_2xx => { retryable := false, backoffKind := .none, isSecurityBlock := false, isSuccess := true }
  | .redirect_3xx => { retryable := false, backoffKind := .none, isSecurityBlock := true, isSuccess := false }
  | .client_4xx => { retryable := false, backoffKind := .none, isSecurityBlock := false, isSuccess := false }
  | .rate_limit_429 => { retryable := true, backoffKind := .rate_limit, isSecurityBlock := false, isSuccess := false }
  | .server_5xx => { retryable := true, backoffKind := .standard, isSecurityBlock := false, isSuccess := false }
  | .network_error => { retryable := true, backoffKind := .standard, isSecurityBlock := false, isSuccess := false }
  | .timeout => { retryable := true, backoffKind := .standard, isSecurityBlock := false, isSuccess := false }
  | .response_too_large => { retryable := false, backoffKind := .none, isSecurityBlock := true, isSuccess := false }
  | .invalid_payload => { retryable := false, backoffKind := .none, isSecurityBlock := false, isSuccess := false }

def httpMaxResponseBytes : Nat := 10485760
def httpMaxRetriesCap : Nat := 5
def httpStandardBaseDelayMs : Nat := 1000
def httpStandardMaxDelayMs : Nat := 30000
def httpRateLimitBaseDelayMs : Nat := 5000
def httpRateLimitMaxDelayMs : Nat := 60000

-- ============================================================================
-- 3. Canonical Ranking Weights & Currency Rates (src/core/ranking-policy.ts)
-- ============================================================================

inductive SortField where
  | intelligence
  | coding
  | math
  | speed
  | context
  | price
  deriving DecidableEq, Repr

def allSortFields : List SortField := [.intelligence, .coding, .math, .speed, .context, .price]

inductive SortOrder where
  | asc
  | desc
  deriving DecidableEq, Repr

def allSortOrders : List SortOrder := [.asc, .desc]

inductive Currency where
  | USD
  | EUR
  | GBP
  deriving DecidableEq, Repr

def allCurrencies : List Currency := [.USD, .EUR, .GBP]

structure SortModePolicy where
  baseIntelligenceBps : Nat
  primaryDimensionBps : Nat
  defaultOrder : SortOrder
  usesDirectPriceOrder : Bool
  deriving DecidableEq, Repr

def sortModePolicy (field : SortField) : SortModePolicy :=
  match field with
  | .intelligence => { baseIntelligenceBps := 3000, primaryDimensionBps := 5000, defaultOrder := .desc, usesDirectPriceOrder := false }
  | .coding => { baseIntelligenceBps := 3000, primaryDimensionBps := 5000, defaultOrder := .desc, usesDirectPriceOrder := false }
  | .math => { baseIntelligenceBps := 3000, primaryDimensionBps := 5000, defaultOrder := .desc, usesDirectPriceOrder := false }
  | .speed => { baseIntelligenceBps := 3000, primaryDimensionBps := 5000, defaultOrder := .desc, usesDirectPriceOrder := false }
  | .context => { baseIntelligenceBps := 3000, primaryDimensionBps := 5000, defaultOrder := .desc, usesDirectPriceOrder := false }
  | .price => { baseIntelligenceBps := 3000, primaryDimensionBps := 5000, defaultOrder := .asc, usesDirectPriceOrder := true }

def currencyRateBps (currency : Currency) : Nat :=
  match currency with
  | .USD => 10000
  | .EUR => 9200
  | .GBP => 7900

def rankingBpsDenominator : Nat := 10000
def rankingMaxNormalizedScore : Nat := 100
def rankingDefaultMissingScore : Nat := 50
def rankingContextMinTokens : Nat := 4000
def rankingContextMaxTokens : Nat := 2000000

-- ============================================================================
-- 4. Canonical MCP Tool Policy Table (src/core/tool-policy.ts)
-- ============================================================================

inductive ToolName where
  | consult_model_database
  | get_model_pricing
  | get_model_capabilities
  | get_model_benchmarks
  | list_models
  | compare_models
  deriving DecidableEq, Repr

def allToolNames : List ToolName := [.consult_model_database, .get_model_pricing, .get_model_capabilities, .get_model_benchmarks, .list_models, .compare_models]

structure ToolPolicy where
  minItems : Nat
  maxItems : Nat
  defaultLimit : Nat
  maxLimit : Nat
  maxInputLength : Nat
  requiresModelLookup : Bool
  readOnly : Bool
  deriving DecidableEq, Repr

def toolPolicy (tool : ToolName) : ToolPolicy :=
  match tool with
  | .consult_model_database => { minItems := 0, maxItems := 0, defaultLimit := 5, maxLimit := 20, maxInputLength := 1000, requiresModelLookup := false, readOnly := true }
  | .get_model_pricing => { minItems := 1, maxItems := 50, defaultLimit := 0, maxLimit := 0, maxInputLength := 200, requiresModelLookup := true, readOnly := true }
  | .get_model_capabilities => { minItems := 0, maxItems := 0, defaultLimit := 0, maxLimit := 0, maxInputLength := 200, requiresModelLookup := true, readOnly := true }
  | .get_model_benchmarks => { minItems := 0, maxItems := 6, defaultLimit := 0, maxLimit := 0, maxInputLength := 200, requiresModelLookup := true, readOnly := true }
  | .list_models => { minItems := 0, maxItems := 0, defaultLimit := 50, maxLimit := 200, maxInputLength := 100, requiresModelLookup := false, readOnly := true }
  | .compare_models => { minItems := 2, maxItems := 5, defaultLimit := 0, maxLimit := 0, maxInputLength := 200, requiresModelLookup := true, readOnly := true }

end ModelIntelTables
