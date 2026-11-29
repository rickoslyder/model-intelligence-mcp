import ModelIntelTables.Generated

/-!
  Behavioral safety and totality proofs over live-exported production tables
  from `src/core/*.ts`.

  All theorems are kernel-checked via structural case analysis and `decide`
  (zero `sorry`, zero `axiom`, zero `native_decide`).
-/

namespace ModelIntelTables

-- ============================================================================
-- 1. Constructor-List Completeness Theorems (8 theorems)
-- ============================================================================

theorem allCacheStates_complete : ∀ s : CacheState, s ∈ allCacheStates := by
  intro s; cases s <;> decide

theorem allCacheReadActions_complete : ∀ a : CacheReadAction, a ∈ allCacheReadActions := by
  intro a; cases a <;> decide

theorem allCacheEvents_complete : ∀ e : CacheEvent, e ∈ allCacheEvents := by
  intro e; cases e <;> decide

theorem allHttpOutcomes_complete : ∀ o : HttpOutcome, o ∈ allHttpOutcomes := by
  intro o; cases o <;> decide

theorem allRetryBackoffKinds_complete : ∀ b : RetryBackoffKind, b ∈ allRetryBackoffKinds := by
  intro b; cases b <;> decide

theorem allSortFields_complete : ∀ f : SortField, f ∈ allSortFields := by
  intro f; cases f <;> decide

theorem allCurrencies_complete : ∀ c : Currency, c ∈ allCurrencies := by
  intro c; cases c <;> decide

theorem allToolNames_complete : ∀ t : ToolName, t ∈ allToolNames := by
  intro t; cases t <;> decide

-- ============================================================================
-- 2. Cache Single-Flight & Epoch Invalidation Soundness (7 theorems)
-- ============================================================================

/-- Fresh cache hit without forceRefresh always serves fresh and never triggers upstream I/O. -/
theorem fresh_hit_never_fetches :
    ∀ h : Bool,
      (cacheReadDecision .fresh h false).action = .serve_fresh ∧
      (cacheReadDecision .fresh h false).startsUpstreamFetch = false := by
  intro h; cases h <;> decide

/-- Whenever a refresh is already in flight, no reader may start a duplicate upstream fetch. -/
theorem inflight_never_starts_duplicate_fetch :
    ∀ (s : CacheState) (forceRefresh : Bool),
      (cacheReadDecision s true forceRefresh).startsUpstreamFetch = false := by
  intro s forceRefresh; cases s <;> cases forceRefresh <;> decide

/-- Upstream fetch is started if and only if the read action is `start_refresh`. -/
theorem starts_fetch_iff_start_refresh :
    ∀ (s : CacheState) (hasInFlight forceRefresh : Bool),
      (cacheReadDecision s hasInFlight forceRefresh).startsUpstreamFetch = true ↔
      (cacheReadDecision s hasInFlight forceRefresh).action = .start_refresh := by
  intro s hasInFlight forceRefresh
  cases s <;> cases hasInFlight <;> cases forceRefresh <;> decide

/-- A refresh completing after an epoch invalidation NEVER writes stale data to cache and clears inflight. -/
theorem stale_epoch_refresh_never_writes_cache :
    ∀ s : CacheState,
      (cacheTransition s .refresh_succeed_stale_epoch).writeCache = false ∧
      (cacheTransition s .refresh_succeed_stale_epoch).clearInFlight = true := by
  intro s; cases s <;> decide

/-- A same-epoch successful refresh always writes cache, lands in `fresh`, and clears inflight. -/
theorem same_epoch_refresh_writes_fresh_and_clears :
    ∀ s : CacheState,
      (cacheTransition s .refresh_succeed_same_epoch).writeCache = true ∧
      (cacheTransition s .refresh_succeed_same_epoch).nextState = .fresh ∧
      (cacheTransition s .refresh_succeed_same_epoch).clearInFlight = true := by
  intro s; cases s <;> decide

/-- Refresh failure always clears inflight and serves stale data if and only if stale data exists. -/
theorem refresh_failure_clears_inflight_and_respects_stale :
    ∀ s : CacheState,
      (cacheTransition s .refresh_fail_with_stale).clearInFlight = true ∧
      (cacheTransition s .refresh_fail_with_stale).serveStale = true ∧
      (cacheTransition s .refresh_fail_with_stale).nextState = .stale ∧
      (cacheTransition s .refresh_fail_with_stale).writeCache = false ∧
      (cacheTransition s .refresh_fail_no_stale).clearInFlight = true ∧
      (cacheTransition s .refresh_fail_no_stale).serveStale = false ∧
      (cacheTransition s .refresh_fail_no_stale).nextState = .failed ∧
      (cacheTransition s .refresh_fail_no_stale).writeCache = false := by
  intro s; cases s <;> decide

/-- Explicit invalidation always bumps the generation epoch, empties state, clears inflight, and never writes cache. -/
theorem invalidate_bumps_epoch_and_empties :
    ∀ s : CacheState,
      (cacheTransition s .invalidate).bumpEpoch = true ∧
      (cacheTransition s .invalidate).clearInFlight = true ∧
      (cacheTransition s .invalidate).nextState = .empty ∧
      (cacheTransition s .invalidate).writeCache = false := by
  intro s; cases s <;> decide

-- ============================================================================
-- 3. HTTP Classification, Security Block & Retry Soundness (5 theorems)
-- ============================================================================

/-- Security-blocked outcomes (redirects, oversized payloads) are never retried and never succeed. -/
theorem security_blocks_never_retried_or_success :
    ∀ o : HttpOutcome,
      (httpPolicy o).isSecurityBlock = true →
      (httpPolicy o).retryable = false ∧ (httpPolicy o).isSuccess = false := by
  intro o; cases o <;> decide

/-- Redirects and oversized responses are explicitly classified as security blocks. -/
theorem redirects_and_oversized_are_security_blocked :
    (httpPolicy .redirect_3xx).isSecurityBlock = true ∧
    (httpPolicy .redirect_3xx).retryable = false ∧
    (httpPolicy .response_too_large).isSecurityBlock = true ∧
    (httpPolicy .response_too_large).retryable = false := by
  decide

/-- An HTTP outcome is retryable if and only if it specifies a non-`none` backoff kind. -/
theorem retryable_iff_non_none_backoff :
    ∀ o : HttpOutcome,
      (httpPolicy o).retryable = true ↔ (httpPolicy o).backoffKind ≠ .none := by
  intro o; cases o <;> decide

/-- Only `ok_2xx` is classified as success; client 4xx errors are never retried. -/
theorem only_ok_2xx_succeeds_and_4xx_non_retryable :
    (∀ o : HttpOutcome, (httpPolicy o).isSuccess = true ↔ o = .ok_2xx) ∧
    (httpPolicy .client_4xx).retryable = false ∧
    (httpPolicy .rate_limit_429).backoffKind = .rate_limit := by
  refine ⟨?_, by decide, by decide⟩
  intro o; cases o <;> decide

/-- HTTP and cache resource caps and retry delay bounds are strictly positive and ordered. -/
theorem http_limits_well_formed :
    httpMaxResponseBytes > 0 ∧
    httpMaxRetriesCap > 0 ∧
    httpStandardBaseDelayMs > 0 ∧
    httpStandardBaseDelayMs ≤ httpStandardMaxDelayMs ∧
    httpRateLimitBaseDelayMs > 0 ∧
    httpRateLimitBaseDelayMs ≤ httpRateLimitMaxDelayMs ∧
    cacheMaxEntries > 0 ∧
    cacheMaxFileSizeBytes > 0 ∧
    cacheMaxQuarantineFiles > 0 ∧
    cacheMaxKeyEpochs > 0 := by
  decide

-- ============================================================================
-- 4. Ranking Weights, Bounds & Currency Soundness (3 theorems)
-- ============================================================================

/-- Every sort mode has strictly positive base and primary weights summing within 10000 bps. -/
theorem ranking_weights_positive_and_bounded :
    ∀ f : SortField,
      (sortModePolicy f).baseIntelligenceBps > 0 ∧
      (sortModePolicy f).primaryDimensionBps > 0 ∧
      (sortModePolicy f).baseIntelligenceBps + (sortModePolicy f).primaryDimensionBps ≤
        rankingBpsDenominator := by
  intro f; cases f <;> decide

/-- Direct price ordering is enabled if and only if sorting by `price` (which defaults to ascending). -/
theorem direct_price_order_iff_price_sort :
    ∀ f : SortField,
      (sortModePolicy f).usesDirectPriceOrder = true ↔
      (f = .price ∧ (sortModePolicy f).defaultOrder = .asc) := by
  intro f; cases f <;> decide

/-- All supported currency conversion rates are strictly positive and USD is unity (10000 bps). -/
theorem currency_rates_positive_and_context_bounds_ordered :
    (∀ c : Currency, currencyRateBps c > 0) ∧
    currencyRateBps .USD = rankingBpsDenominator ∧
    rankingContextMinTokens < rankingContextMaxTokens ∧
    rankingDefaultMissingScore ≤ rankingMaxNormalizedScore := by
  refine ⟨?_, by decide, by decide, by decide⟩
  intro c; cases c <;> decide

-- ============================================================================
-- 5. MCP Tool Policy Totality & Bounds (2 theorems)
-- ============================================================================

/-- Every MCP tool has valid item bounds, valid limit bounds, positive max input length, and readOnly = true. -/
theorem tool_policies_well_formed_and_readonly :
    ∀ t : ToolName,
      (toolPolicy t).minItems ≤ (toolPolicy t).maxItems ∧
      (toolPolicy t).defaultLimit ≤ (toolPolicy t).maxLimit ∧
      (toolPolicy t).maxInputLength > 0 ∧
      (toolPolicy t).readOnly = true := by
  intro t; cases t <;> decide

/-- Concrete bounds for array-taking and limit-taking tools match documented MCP schemas. -/
theorem tool_concrete_bounds_exact :
    (toolPolicy .compare_models).minItems = 2 ∧
    (toolPolicy .compare_models).maxItems = 5 ∧
    (toolPolicy .get_model_pricing).minItems = 1 ∧
    (toolPolicy .get_model_pricing).maxItems = 50 ∧
    (toolPolicy .consult_model_database).defaultLimit = 5 ∧
    (toolPolicy .consult_model_database).maxLimit = 20 ∧
    (toolPolicy .list_models).defaultLimit = 50 ∧
    (toolPolicy .list_models).maxLimit = 200 := by
  decide

end ModelIntelTables
