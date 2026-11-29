/**
 * Canonical Layer-0 pure ranking weights, sort/capability/currency tables, and finite math.
 * Zero I/O, zero external dependencies, erasable TypeScript syntax only.
 * Live-exported directly to Lean 4 (formal/lean/ModelIntelTables/Generated.lean).
 */

export const SORT_FIELDS = [
  'intelligence',
  'coding',
  'math',
  'speed',
  'context',
  'price',
] as const;

export type CanonicalSortField = (typeof SORT_FIELDS)[number];

export const QUERY_INTENTS = [
  'recommend',
  'compare',
  'lookup',
  'list',
] as const;

export type CanonicalQueryIntent = (typeof QUERY_INTENTS)[number];

export const CAPABILITY_KEYS = [
  'vision',
  'function_calling',
  'json_mode',
  'audio_input',
] as const;

export type CanonicalCapabilityKey = (typeof CAPABILITY_KEYS)[number];

export const LIST_CAPABILITY_KEYS = [
  'vision',
  'function_calling',
  'json_mode',
  'streaming',
] as const;

export type CanonicalListCapabilityKey = (typeof LIST_CAPABILITY_KEYS)[number];

export const LIST_SORT_FIELDS = [
  'name',
  'price',
  'context_window',
  'intelligence_index',
  'release_date',
] as const;

export type CanonicalListSortField = (typeof LIST_SORT_FIELDS)[number];

export const CURRENCIES = ['USD', 'EUR', 'GBP'] as const;

export type CanonicalCurrency = (typeof CURRENCIES)[number];

export const BENCHMARK_CATEGORIES = [
  'intelligence',
  'coding',
  'math',
  'arena_elo',
  'speed',
  'all',
] as const;

export type CanonicalBenchmarkCategory = (typeof BENCHMARK_CATEGORIES)[number];

export const COMPARE_ASPECTS = [
  'pricing',
  'capabilities',
  'benchmarks',
  'speed',
  'all',
] as const;

export type CanonicalCompareAspect = (typeof COMPARE_ASPECTS)[number];

export interface SortModePolicy {
  readonly sortField: CanonicalSortField;
  readonly baseIntelligenceBps: number;
  readonly primaryDimensionBps: number;
  readonly defaultOrder: 'asc' | 'desc';
  readonly usesDirectPriceOrder: boolean;
}

/**
 * Canonical ranking weight policy per sort mode (basis points out of 10000).
 * Every sort mode has strictly positive total weight <= 10000 bps.
 */
export const RANKING_SORT_POLICY_TABLE: Readonly<Record<CanonicalSortField, SortModePolicy>> = {
  intelligence: {
    sortField: 'intelligence',
    baseIntelligenceBps: 3000,
    primaryDimensionBps: 5000,
    defaultOrder: 'desc',
    usesDirectPriceOrder: false,
  },
  coding: {
    sortField: 'coding',
    baseIntelligenceBps: 3000,
    primaryDimensionBps: 5000,
    defaultOrder: 'desc',
    usesDirectPriceOrder: false,
  },
  math: {
    sortField: 'math',
    baseIntelligenceBps: 3000,
    primaryDimensionBps: 5000,
    defaultOrder: 'desc',
    usesDirectPriceOrder: false,
  },
  speed: {
    sortField: 'speed',
    baseIntelligenceBps: 3000,
    primaryDimensionBps: 5000,
    defaultOrder: 'desc',
    usesDirectPriceOrder: false,
  },
  context: {
    sortField: 'context',
    baseIntelligenceBps: 3000,
    primaryDimensionBps: 5000,
    defaultOrder: 'desc',
    usesDirectPriceOrder: false,
  },
  price: {
    sortField: 'price',
    baseIntelligenceBps: 3000,
    primaryDimensionBps: 5000,
    defaultOrder: 'asc',
    usesDirectPriceOrder: true,
  },
};

export const RANKING_CONSTANTS = {
  bpsDenominator: 10000,
  capabilityBonusMax: 10,
  mergedSourceBonus: 2,
  deprecatedPenalty: 20,
  defaultMissingScore: 50,
  minNormalizedScore: 0,
  maxNormalizedScore: 100,
  speedExcellentTps: 500,
  contextMinTokens: 4000,
  contextMaxTokens: 2000000,
  priceMaxUsdPerMillion: 100,
} as const;

/**
 * Canonical currency conversion rates in integer basis points (USD = 10000).
 */
export const CURRENCY_RATE_BPS: Readonly<Record<CanonicalCurrency, number>> = {
  USD: 10000,
  EUR: 9200,
  GBP: 7900,
};

/**
 * Return value if finite, otherwise fallback.
 */
export function finiteOrDefault(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return value;
}

/**
 * Return non-negative finite value, otherwise fallback.
 */
export function nonNegativeFinite(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

/**
 * Normalize an index metric into finite [0, 100].
 */
export function normalizeIndexScore(value: number | undefined): number {
  const safe = finiteOrDefault(value, RANKING_CONSTANTS.defaultMissingScore);
  return Math.min(
    RANKING_CONSTANTS.maxNormalizedScore,
    Math.max(RANKING_CONSTANTS.minNormalizedScore, safe)
  );
}

/**
 * Normalize speed (tokens/sec) into finite [0, 100].
 */
export function normalizeSpeedScore(tokensPerSec: number | undefined): number {
  if (typeof tokensPerSec !== 'number' || !Number.isFinite(tokensPerSec)) {
    return RANKING_CONSTANTS.defaultMissingScore;
  }
  if (tokensPerSec <= 0) {
    return 0;
  }
  return Math.min(
    RANKING_CONSTANTS.maxNormalizedScore,
    (tokensPerSec / RANKING_CONSTANTS.speedExcellentTps) * 100
  );
}

/**
 * Normalize context window logarithmically into finite [0, 100].
 * Covers 4K -> 0 up to 2M -> 100 cleanly so 2M models beat 200K models.
 */
export function normalizeContextScore(contextWindow: number): number {
  const minContext = RANKING_CONSTANTS.contextMinTokens;
  const maxContext = RANKING_CONSTANTS.contextMaxTokens;
  const safe = finiteOrDefault(contextWindow, minContext);
  const clamped = Math.max(minContext, Math.min(maxContext, safe));
  const logMin = Math.log(minContext);
  const logMax = Math.log(maxContext);
  const logValue = Math.log(clamped);
  const ratio = (logValue - logMin) / (logMax - logMin);
  return Math.min(
    RANKING_CONSTANTS.maxNormalizedScore,
    Math.max(RANKING_CONSTANTS.minNormalizedScore, ratio * 100)
  );
}

/**
 * Normalize price inversely into finite [0, 100] ($0 -> 100, >= $100 -> 0).
 */
export function normalizePriceInverseScore(pricePerMillion: number): number {
  if (typeof pricePerMillion !== 'number' || !Number.isFinite(pricePerMillion)) {
    return 0;
  }
  if (pricePerMillion <= 0) {
    return RANKING_CONSTANTS.maxNormalizedScore;
  }
  if (pricePerMillion >= RANKING_CONSTANTS.priceMaxUsdPerMillion) {
    return 0;
  }
  return Math.max(0, RANKING_CONSTANTS.priceMaxUsdPerMillion - pricePerMillion);
}

/**
 * Convert USD amount to requested canonical currency rounded to 2 decimals.
 */
export function convertUsdAmount(amountUsd: number, currency: CanonicalCurrency): number {
  const safe = nonNegativeFinite(amountUsd, 0);
  const rate = CURRENCY_RATE_BPS[currency] / RANKING_CONSTANTS.bpsDenominator;
  return Math.round(safe * rate * 100) / 100;
}

/**
 * Locale-independent deterministic string comparator for total-order tie-breaking.
 */
export function compareStringsDeterministic(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
