/**
 * Canonical Layer-0 strict runtime validators for:
 *  - All 6 MCP tool argument payloads
 *  - Artificial Analysis & OpenRouter external API payloads
 *  - Persisted cache JSON files
 *
 * Zero `any`, zero blind `JSON.parse(...) as T`, explicit prototype-pollution guards.
 */

import type {
  ConsultArgs,
  PricingArgs,
  CapabilitiesArgs,
  BenchmarkArgs,
  ListModelsArgs,
  CompareModelsArgs,
} from '../types/tool-schemas.js';
import type { AAModelResponse, ORModelResponse } from '../types/api-responses.js';
import type { CacheEntry, CacheMetadata } from '../types/cache.js';
import type { UnifiedModel } from '../types/unified-model.js';
import {
  BENCHMARK_CATEGORIES,
  COMPARE_ASPECTS,
  CURRENCIES,
  LIST_CAPABILITY_KEYS,
  LIST_SORT_FIELDS,
  type CanonicalBenchmarkCategory,
  type CanonicalCompareAspect,
  type CanonicalCurrency,
  type CanonicalListCapabilityKey,
  type CanonicalListSortField,
} from './ranking-policy.js';
import { TOOL_POLICY_TABLE } from './tool-policy.js';

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly field: string; readonly message: string };

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const CACHE_SOURCE_VALUES = ['artificial_analysis', 'openrouter', 'merged'] as const;

function isValidCacheSource(value: unknown): value is CacheEntry<unknown>['source'] {
  return (
    typeof value === 'string' &&
    (CACHE_SOURCE_VALUES as readonly string[]).includes(value)
  );
}

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function rejectForbiddenKeys(obj: Record<string, unknown>, path: string): string | null {
  for (const key of Object.keys(obj)) {
    if (isForbiddenKey(key)) {
      return `${path}.${key}`;
    }
  }
  return null;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    // Allow tab (9), LF (10), CR (13); reject NUL (0) and other ASCII C0 controls
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
      return true;
    }
  }
  return false;
}

function validateNonEmptyString(
  raw: unknown,
  field: string,
  maxLength: number,
  emptyMessage: string
): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, field, message: emptyMessage };
  }
  const rawLengthCap = maxLength + 64;
  if (raw.length > rawLengthCap) {
    return {
      ok: false,
      field,
      message: `${field} must be at most ${maxLength} characters`,
    };
  }
  if (hasControlChars(raw)) {
    return { ok: false, field, message: `${field} contains disallowed control characters` };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, field, message: emptyMessage };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      field,
      message: `${field} must be at most ${maxLength} characters`,
    };
  }
  return { ok: true, value: trimmed };
}

function validateFiniteNumber(
  raw: unknown,
  field: string,
  min: number,
  max: number
): ValidationResult<number> {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return { ok: false, field, message: `${field} must be a finite number` };
  }
  if (raw < min || raw > max) {
    return { ok: false, field, message: `${field} must be between ${min} and ${max}` };
  }
  return { ok: true, value: raw };
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

/* ============================================================================
 * 1. MCP Tool Validators (All 6 tools)
 * ========================================================================== */

export function validateConsultArgs(raw: unknown): ValidationResult<ConsultArgs> {
  if (!isPlainObject(raw)) {
    return { ok: false, field: 'arguments', message: 'Arguments must be an object' };
  }
  const badKey = rejectForbiddenKeys(raw, 'arguments');
  if (badKey) {
    return { ok: false, field: badKey, message: 'Disallowed property key' };
  }

  const policy = TOOL_POLICY_TABLE.consult_model_database;
  const queryRes = validateNonEmptyString(
    raw.query,
    'query',
    policy.maxInputLength,
    'Query is required'
  );
  if (!queryRes.ok) {
    return queryRes;
  }

  let limit = policy.defaultLimit;
  if (hasOwn(raw, 'limit') && raw.limit !== undefined) {
    if (typeof raw.limit !== 'number' || !Number.isFinite(raw.limit)) {
      return { ok: false, field: 'limit', message: 'limit must be a finite number' };
    }
    limit = Math.min(Math.max(1, Math.floor(raw.limit)), policy.maxLimit);
  }

  let includeReasoning = true;
  if (hasOwn(raw, 'include_reasoning') && raw.include_reasoning !== undefined) {
    if (typeof raw.include_reasoning !== 'boolean') {
      return {
        ok: false,
        field: 'include_reasoning',
        message: 'include_reasoning must be a boolean',
      };
    }
    includeReasoning = raw.include_reasoning;
  }

  return {
    ok: true,
    value: {
      query: queryRes.value,
      limit,
      include_reasoning: includeReasoning,
    },
  };
}

export function validatePricingArgs(raw: unknown): ValidationResult<PricingArgs> {
  if (!isPlainObject(raw)) {
    return { ok: false, field: 'arguments', message: 'Arguments must be an object' };
  }
  const badKey = rejectForbiddenKeys(raw, 'arguments');
  if (badKey) {
    return { ok: false, field: badKey, message: 'Disallowed property key' };
  }

  const policy = TOOL_POLICY_TABLE.get_model_pricing;
  if (!Array.isArray(raw.model_ids) || raw.model_ids.length < policy.minItems) {
    return {
      ok: false,
      field: 'model_ids',
      message: 'At least one model_id is required',
    };
  }
  if (raw.model_ids.length > policy.maxItems) {
    return {
      ok: false,
      field: 'model_ids',
      message: `Maximum ${policy.maxItems} models per request`,
    };
  }

  const modelIds: string[] = [];
  for (let i = 0; i < raw.model_ids.length; i++) {
    const idRes = validateNonEmptyString(
      raw.model_ids[i],
      `model_ids[${i}]`,
      policy.maxInputLength,
      'Each model_id must be a non-empty string'
    );
    if (!idRes.ok) {
      return idRes;
    }
    modelIds.push(idRes.value);
  }

  let currency: CanonicalCurrency = 'USD';
  if (hasOwn(raw, 'currency') && raw.currency !== undefined) {
    if (!isOneOf(raw.currency, CURRENCIES)) {
      return {
        ok: false,
        field: 'currency',
        message: `currency must be one of: ${CURRENCIES.join(', ')}`,
      };
    }
    currency = raw.currency;
  }

  return {
    ok: true,
    value: {
      model_ids: modelIds,
      currency,
    },
  };
}

export function validateCapabilitiesArgs(raw: unknown): ValidationResult<CapabilitiesArgs> {
  if (!isPlainObject(raw)) {
    return { ok: false, field: 'arguments', message: 'Arguments must be an object' };
  }
  const badKey = rejectForbiddenKeys(raw, 'arguments');
  if (badKey) {
    return { ok: false, field: badKey, message: 'Disallowed property key' };
  }

  const policy = TOOL_POLICY_TABLE.get_model_capabilities;
  const idRes = validateNonEmptyString(
    raw.model_id,
    'model_id',
    policy.maxInputLength,
    'model_id is required'
  );
  if (!idRes.ok) {
    return idRes;
  }

  return {
    ok: true,
    value: { model_id: idRes.value },
  };
}

export function validateBenchmarkArgs(raw: unknown): ValidationResult<BenchmarkArgs> {
  if (!isPlainObject(raw)) {
    return { ok: false, field: 'arguments', message: 'Arguments must be an object' };
  }
  const badKey = rejectForbiddenKeys(raw, 'arguments');
  if (badKey) {
    return { ok: false, field: badKey, message: 'Disallowed property key' };
  }

  const policy = TOOL_POLICY_TABLE.get_model_benchmarks;
  const idRes = validateNonEmptyString(
    raw.model_id,
    'model_id',
    policy.maxInputLength,
    'model_id is required'
  );
  if (!idRes.ok) {
    return idRes;
  }

  let benchmarks: CanonicalBenchmarkCategory[] = ['all'];
  if (hasOwn(raw, 'benchmarks') && raw.benchmarks !== undefined) {
    if (!Array.isArray(raw.benchmarks)) {
      return { ok: false, field: 'benchmarks', message: 'benchmarks must be an array' };
    }
    if (raw.benchmarks.length > policy.maxItems) {
      return {
        ok: false,
        field: 'benchmarks',
        message: `benchmarks may contain at most ${policy.maxItems} items`,
      };
    }
    const parsed: CanonicalBenchmarkCategory[] = [];
    for (let i = 0; i < raw.benchmarks.length; i++) {
      const item = raw.benchmarks[i];
      if (!isOneOf(item, BENCHMARK_CATEGORIES)) {
        return {
          ok: false,
          field: `benchmarks[${i}]`,
          message: `Invalid benchmark category; expected one of: ${BENCHMARK_CATEGORIES.join(', ')}`,
        };
      }
      parsed.push(item);
    }
    benchmarks = parsed.length > 0 ? parsed : ['all'];
  }

  return {
    ok: true,
    value: {
      model_id: idRes.value,
      benchmarks,
    },
  };
}

export function validateListModelsArgs(raw: unknown): ValidationResult<ListModelsArgs> {
  if (!isPlainObject(raw)) {
    return { ok: false, field: 'arguments', message: 'Arguments must be an object' };
  }
  const badKey = rejectForbiddenKeys(raw, 'arguments');
  if (badKey) {
    return { ok: false, field: badKey, message: 'Disallowed property key' };
  }

  const policy = TOOL_POLICY_TABLE.list_models;
  const result: ListModelsArgs = {
    sort_by: 'intelligence_index',
    limit: policy.defaultLimit,
  };

  if (hasOwn(raw, 'provider') && raw.provider !== undefined) {
    const providerRes = validateNonEmptyString(
      raw.provider,
      'provider',
      policy.maxInputLength,
      'provider must be a non-empty string'
    );
    if (!providerRes.ok) {
      return providerRes;
    }
    result.provider = providerRes.value;
  }

  if (hasOwn(raw, 'capability') && raw.capability !== undefined) {
    if (!isOneOf<CanonicalListCapabilityKey>(raw.capability, LIST_CAPABILITY_KEYS)) {
      return {
        ok: false,
        field: 'capability',
        message: `capability must be one of: ${LIST_CAPABILITY_KEYS.join(', ')}`,
      };
    }
    result.capability = raw.capability;
  }

  if (hasOwn(raw, 'min_context') && raw.min_context !== undefined) {
    const ctxRes = validateFiniteNumber(raw.min_context, 'min_context', 0, 100_000_000);
    if (!ctxRes.ok) {
      return ctxRes;
    }
    result.min_context = ctxRes.value;
  }

  if (hasOwn(raw, 'max_price') && raw.max_price !== undefined) {
    const priceRes = validateFiniteNumber(raw.max_price, 'max_price', 0, 1_000_000);
    if (!priceRes.ok) {
      return priceRes;
    }
    result.max_price = priceRes.value;
  }

  if (hasOwn(raw, 'sort_by') && raw.sort_by !== undefined) {
    if (!isOneOf<CanonicalListSortField>(raw.sort_by, LIST_SORT_FIELDS)) {
      return {
        ok: false,
        field: 'sort_by',
        message: `sort_by must be one of: ${LIST_SORT_FIELDS.join(', ')}`,
      };
    }
    result.sort_by = raw.sort_by;
  }

  if (hasOwn(raw, 'limit') && raw.limit !== undefined) {
    if (typeof raw.limit !== 'number' || !Number.isFinite(raw.limit)) {
      return { ok: false, field: 'limit', message: 'limit must be a finite number' };
    }
    result.limit = Math.min(Math.max(1, Math.floor(raw.limit)), policy.maxLimit);
  }

  return { ok: true, value: result };
}

export function validateCompareModelsArgs(raw: unknown): ValidationResult<CompareModelsArgs> {
  if (!isPlainObject(raw)) {
    return { ok: false, field: 'arguments', message: 'Arguments must be an object' };
  }
  const badKey = rejectForbiddenKeys(raw, 'arguments');
  if (badKey) {
    return { ok: false, field: badKey, message: 'Disallowed property key' };
  }

  const policy = TOOL_POLICY_TABLE.compare_models;
  if (!Array.isArray(raw.model_ids) || raw.model_ids.length < policy.minItems) {
    return {
      ok: false,
      field: 'model_ids',
      message: `At least ${policy.minItems} model_ids are required`,
    };
  }
  if (raw.model_ids.length > policy.maxItems) {
    return {
      ok: false,
      field: 'model_ids',
      message: `Maximum ${policy.maxItems} models for comparison`,
    };
  }

  const modelIds: string[] = [];
  for (let i = 0; i < raw.model_ids.length; i++) {
    const idRes = validateNonEmptyString(
      raw.model_ids[i],
      `model_ids[${i}]`,
      policy.maxInputLength,
      'Each model_id must be a non-empty string'
    );
    if (!idRes.ok) {
      return idRes;
    }
    modelIds.push(idRes.value);
  }

  let aspects: CanonicalCompareAspect[] = ['all'];
  if (hasOwn(raw, 'aspects') && raw.aspects !== undefined) {
    if (!Array.isArray(raw.aspects)) {
      return { ok: false, field: 'aspects', message: 'aspects must be an array' };
    }
    if (raw.aspects.length > COMPARE_ASPECTS.length) {
      return {
        ok: false,
        field: 'aspects',
        message: `aspects may contain at most ${COMPARE_ASPECTS.length} items`,
      };
    }
    const parsed: CanonicalCompareAspect[] = [];
    for (let i = 0; i < raw.aspects.length; i++) {
      const item = raw.aspects[i];
      if (!isOneOf(item, COMPARE_ASPECTS)) {
        return {
          ok: false,
          field: `aspects[${i}]`,
          message: `Invalid comparison aspect; expected one of: ${COMPARE_ASPECTS.join(', ')}`,
        };
      }
      parsed.push(item);
    }
    aspects = parsed.length > 0 ? parsed : ['all'];
  }

  return {
    ok: true,
    value: {
      model_ids: modelIds,
      aspects,
    },
  };
}

/* ============================================================================
 * 2. External API Response Validators (AA + OpenRouter)
 * ========================================================================== */

function readOptionalFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

function readOptionalNonNegNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value === 'string' && !hasControlChars(value)) {
    return value;
  }
  return undefined;
}

function parseAAModelItem(raw: unknown): AAModelResponse | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const id = readOptionalString(raw.id);
  const name = readOptionalString(raw.name);
  const slug = readOptionalString(raw.slug);
  if (!id || !name || !slug) {
    return null;
  }

  const creator = raw.model_creator;
  if (!isPlainObject(creator)) {
    return null;
  }
  const creatorId = readOptionalString(creator.id) ?? '';
  const creatorName = readOptionalString(creator.name);
  const creatorSlug = readOptionalString(creator.slug);
  if (!creatorName || !creatorSlug) {
    return null;
  }

  const pricingRaw = raw.pricing;
  if (!isPlainObject(pricingRaw)) {
    return null;
  }
  const inputPrice = readOptionalNonNegNumber(pricingRaw.price_1m_input_tokens) ?? 0;
  const outputPrice = readOptionalNonNegNumber(pricingRaw.price_1m_output_tokens) ?? 0;
  const blended = readOptionalNonNegNumber(pricingRaw.price_1m_blended_3_to_1);

  const evalsRaw = isPlainObject(raw.evaluations) ? raw.evaluations : {};

  return {
    id,
    name,
    slug,
    release_date: readOptionalString(raw.release_date),
    model_creator: {
      id: creatorId,
      name: creatorName,
      slug: creatorSlug,
    },
    evaluations: {
      artificial_analysis_intelligence_index:
        readOptionalFiniteNumber(evalsRaw.artificial_analysis_intelligence_index) ?? null,
      artificial_analysis_coding_index:
        readOptionalFiniteNumber(evalsRaw.artificial_analysis_coding_index) ?? null,
      artificial_analysis_math_index:
        readOptionalFiniteNumber(evalsRaw.artificial_analysis_math_index) ?? null,
    },
    pricing: {
      price_1m_blended_3_to_1: blended,
      price_1m_input_tokens: inputPrice,
      price_1m_output_tokens: outputPrice,
    },
    median_output_tokens_per_second: readOptionalNonNegNumber(raw.median_output_tokens_per_second),
    median_time_to_first_token_seconds: readOptionalNonNegNumber(
      raw.median_time_to_first_token_seconds
    ),
    median_time_to_first_answer_token: readOptionalNonNegNumber(
      raw.median_time_to_first_answer_token
    ),
  };
}

export function validateAAModelsPayload(raw: unknown): ValidationResult<AAModelResponse[]> {
  if (!isPlainObject(raw) || !Array.isArray(raw.data)) {
    return {
      ok: false,
      field: 'data',
      message: 'Artificial Analysis response must be an object with a data array',
    };
  }

  const models: AAModelResponse[] = [];
  for (const item of raw.data) {
    const parsed = parseAAModelItem(item);
    if (parsed) {
      models.push(parsed);
    }
  }

  return { ok: true, value: models };
}

function parseORModelItem(raw: unknown): ORModelResponse | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const id = readOptionalString(raw.id);
  const name = readOptionalString(raw.name);
  if (!id || !name) {
    return null;
  }

  const contextLength = readOptionalNonNegNumber(raw.context_length) ?? 0;
  const pricingRaw = isPlainObject(raw.pricing) ? raw.pricing : {};
  const prompt = readOptionalString(pricingRaw.prompt) ?? '0';
  const completion = readOptionalString(pricingRaw.completion) ?? '0';

  const topProviderRaw = isPlainObject(raw.top_provider) ? raw.top_provider : undefined;
  const archRaw = isPlainObject(raw.architecture) ? raw.architecture : undefined;
  const limitsRaw = isPlainObject(raw.per_request_limits) ? raw.per_request_limits : undefined;

  return {
    id,
    name,
    description: readOptionalString(raw.description),
    context_length: contextLength,
    pricing: {
      prompt,
      completion,
      image: readOptionalString(pricingRaw.image),
      request: readOptionalString(pricingRaw.request),
    },
    top_provider: topProviderRaw
      ? {
          context_length: readOptionalNonNegNumber(topProviderRaw.context_length),
          max_completion_tokens: readOptionalNonNegNumber(topProviderRaw.max_completion_tokens),
          is_moderated:
            typeof topProviderRaw.is_moderated === 'boolean'
              ? topProviderRaw.is_moderated
              : undefined,
        }
      : undefined,
    architecture: archRaw
      ? {
          modality: readOptionalString(archRaw.modality),
          tokenizer: readOptionalString(archRaw.tokenizer),
          instruct_type: readOptionalString(archRaw.instruct_type),
        }
      : undefined,
    per_request_limits: limitsRaw
      ? {
          prompt_tokens: readOptionalNonNegNumber(limitsRaw.prompt_tokens),
          completion_tokens: readOptionalNonNegNumber(limitsRaw.completion_tokens),
        }
      : undefined,
  };
}

export function validateORModelsPayload(raw: unknown): ValidationResult<ORModelResponse[]> {
  if (!isPlainObject(raw) || !Array.isArray(raw.data)) {
    return {
      ok: false,
      field: 'data',
      message: 'OpenRouter response must be an object with a data array',
    };
  }

  const models: ORModelResponse[] = [];
  for (const item of raw.data) {
    const parsed = parseORModelItem(item);
    if (parsed) {
      models.push(parsed);
    }
  }

  return { ok: true, value: models };
}

/* ============================================================================
 * 3. Persisted Cache File Validator
 * ========================================================================== */

const MAX_PERSISTED_DATA_DEPTH = 16;
const MAX_PERSISTED_MODELS = 100_000;
const MODEL_LIST_CACHE_KEYS = new Set<string>(['all_models', 'aa_models', 'or_models']);

export interface ValidatedPersistedCache {
  readonly store: Record<string, CacheEntry<unknown>>;
  readonly metadata: CacheMetadata;
  readonly expiredCount: number;
}

function getDefaultMidnightUtc(nowMs: number): number {
  const now = new Date(nowMs);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
}

/**
 * Recursively strip forbidden prototype keys (`__proto__`, `constructor`, `prototype`)
 * from persisted JSON payloads with a strict nesting-depth bound.
 */
export function sanitizePersistedData(
  value: unknown,
  path: string,
  depth = 0
): ValidationResult<unknown> {
  if (depth > MAX_PERSISTED_DATA_DEPTH) {
    return {
      ok: false,
      field: path,
      message: `Persisted cache payload exceeds max nesting depth (${MAX_PERSISTED_DATA_DEPTH})`,
    };
  }

  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return { ok: true, value };
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return { ok: false, field: path, message: 'Persisted numeric value must be finite' };
    }
    return { ok: true, value };
  }

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const itemRes = sanitizePersistedData(value[i], `${path}[${i}]`, depth + 1);
      if (!itemRes.ok) {
        return itemRes;
      }
      out.push(itemRes.value);
    }
    return { ok: true, value: out };
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (isForbiddenKey(key)) {
        continue;
      }
      const propRes = sanitizePersistedData(value[key], `${path}.${key}`, depth + 1);
      if (!propRes.ok) {
        return propRes;
      }
      out[key] = propRes.value;
    }
    return { ok: true, value: out };
  }

  return { ok: false, field: path, message: 'Unsupported value type in persisted cache data' };
}

function readRequiredCleanString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) {
    return null;
  }
  if (hasControlChars(value)) {
    return null;
  }
  return value;
}

function readCleanStringAllowEmpty(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string' || value.length > maxLen) {
    return null;
  }
  if (hasControlChars(value)) {
    return null;
  }
  return value;
}

/**
 * Strictly validate a persisted UnifiedModel object before trusting disk cache data.
 */
export function validateUnifiedModel(
  raw: unknown,
  path: string
): ValidationResult<UnifiedModel> {
  if (!isPlainObject(raw)) {
    return { ok: false, field: path, message: 'Persisted model must be a plain object' };
  }

  const id = readRequiredCleanString(raw.id, 256);
  const slug = readCleanStringAllowEmpty(raw.slug, 256);
  const displayName = readRequiredCleanString(raw.display_name, 512);
  const provider = readRequiredCleanString(raw.provider, 256);
  const providerDisplayName = readRequiredCleanString(raw.provider_display_name, 256);
  const lastUpdated = readRequiredCleanString(raw.last_updated, 128);

  if (
    id === null ||
    slug === null ||
    displayName === null ||
    provider === null ||
    providerDisplayName === null ||
    lastUpdated === null
  ) {
    return { ok: false, field: path, message: 'Persisted model is missing required string fields' };
  }

  if (typeof raw.is_deprecated !== 'boolean') {
    return { ok: false, field: `${path}.is_deprecated`, message: 'is_deprecated must be a boolean' };
  }

  const contextWindow = readOptionalNonNegNumber(raw.context_window);
  const maxOutputTokens = readOptionalNonNegNumber(raw.max_output_tokens);
  if (contextWindow === undefined || maxOutputTokens === undefined) {
    return {
      ok: false,
      field: path,
      message: 'context_window and max_output_tokens must be non-negative finite numbers',
    };
  }

  if (!isPlainObject(raw.pricing)) {
    return { ok: false, field: `${path}.pricing`, message: 'pricing must be an object' };
  }
  const priceInput = readOptionalNonNegNumber(raw.pricing.input);
  const priceOutput = readOptionalNonNegNumber(raw.pricing.output);
  if (priceInput === undefined || priceOutput === undefined || raw.pricing.currency !== 'USD') {
    return {
      ok: false,
      field: `${path}.pricing`,
      message: 'pricing must contain valid USD non-negative input and output rates',
    };
  }

  if (!isPlainObject(raw.capabilities)) {
    return { ok: false, field: `${path}.capabilities`, message: 'capabilities must be an object' };
  }
  const caps = raw.capabilities;
  if (
    typeof caps.vision !== 'boolean' ||
    typeof caps.function_calling !== 'boolean' ||
    typeof caps.json_mode !== 'boolean' ||
    typeof caps.streaming !== 'boolean' ||
    typeof caps.system_prompts !== 'boolean' ||
    typeof caps.logprobs !== 'boolean' ||
    typeof caps.audio_input !== 'boolean' ||
    typeof caps.audio_output !== 'boolean' ||
    typeof caps.image_output !== 'boolean'
  ) {
    return {
      ok: false,
      field: `${path}.capabilities`,
      message: 'capabilities fields must all be booleans',
    };
  }

  if (!isPlainObject(raw.sources)) {
    return { ok: false, field: `${path}.sources`, message: 'sources must be an object' };
  }
  if (
    typeof raw.sources.artificial_analysis !== 'boolean' ||
    typeof raw.sources.openrouter !== 'boolean'
  ) {
    return {
      ok: false,
      field: `${path}.sources`,
      message: 'sources flags must be booleans',
    };
  }

  let benchmarks: UnifiedModel['benchmarks'];
  if (raw.benchmarks !== undefined) {
    if (!isPlainObject(raw.benchmarks)) {
      return { ok: false, field: `${path}.benchmarks`, message: 'benchmarks must be an object' };
    }
    benchmarks = {
      intelligence_index: readOptionalFiniteNumber(raw.benchmarks.intelligence_index),
      coding_index: readOptionalFiniteNumber(raw.benchmarks.coding_index),
      math_index: readOptionalFiniteNumber(raw.benchmarks.math_index),
      arena_elo: readOptionalFiniteNumber(raw.benchmarks.arena_elo),
      coding_elo: readOptionalFiniteNumber(raw.benchmarks.coding_elo),
    };
  }

  let speed: UnifiedModel['speed'];
  if (raw.speed !== undefined) {
    if (!isPlainObject(raw.speed)) {
      return { ok: false, field: `${path}.speed`, message: 'speed must be an object' };
    }
    speed = {
      tokens_per_second: readOptionalNonNegNumber(raw.speed.tokens_per_second),
      ttft_ms: readOptionalNonNegNumber(raw.speed.ttft_ms),
      latency_p50_ms: readOptionalNonNegNumber(raw.speed.latency_p50_ms),
      latency_p95_ms: readOptionalNonNegNumber(raw.speed.latency_p95_ms),
    };
  }

  const model: UnifiedModel = {
    id,
    slug,
    display_name: displayName,
    provider,
    provider_display_name: providerDisplayName,
    pricing: {
      input: priceInput,
      output: priceOutput,
      currency: 'USD',
      ...(readOptionalNonNegNumber(raw.pricing.image) !== undefined
        ? { image: readOptionalNonNegNumber(raw.pricing.image) }
        : {}),
      ...(readOptionalNonNegNumber(raw.pricing.request) !== undefined
        ? { request: readOptionalNonNegNumber(raw.pricing.request) }
        : {}),
    },
    context_window: contextWindow,
    max_output_tokens: maxOutputTokens,
    capabilities: {
      vision: caps.vision,
      function_calling: caps.function_calling,
      json_mode: caps.json_mode,
      streaming: caps.streaming,
      system_prompts: caps.system_prompts,
      logprobs: caps.logprobs,
      audio_input: caps.audio_input,
      audio_output: caps.audio_output,
      image_output: caps.image_output,
    },
    is_deprecated: raw.is_deprecated,
    sources: {
      artificial_analysis: raw.sources.artificial_analysis,
      openrouter: raw.sources.openrouter,
    },
    last_updated: lastUpdated,
  };

  const aaId = readOptionalString(raw.aa_id);
  if (aaId !== undefined) model.aa_id = aaId;
  const description = readOptionalString(raw.description);
  if (description !== undefined) model.description = description;
  if (benchmarks !== undefined) model.benchmarks = benchmarks;
  if (speed !== undefined) model.speed = speed;
  const releaseDate = readOptionalString(raw.release_date);
  if (releaseDate !== undefined) model.release_date = releaseDate;
  const trainingCutoff = readOptionalString(raw.training_cutoff);
  if (trainingCutoff !== undefined) model.training_cutoff = trainingCutoff;

  return { ok: true, value: model };
}

function validatePersistedEntryData(
  key: string,
  rawData: unknown
): ValidationResult<unknown> {
  const sanitized = sanitizePersistedData(rawData, `store.${key}.data`);
  if (!sanitized.ok) {
    return sanitized;
  }

  if (MODEL_LIST_CACHE_KEYS.has(key)) {
    if (!Array.isArray(sanitized.value)) {
      return {
        ok: false,
        field: `store.${key}.data`,
        message: `Persisted cache key '${key}' must contain an array of models`,
      };
    }
    if (sanitized.value.length > MAX_PERSISTED_MODELS) {
      return {
        ok: false,
        field: `store.${key}.data`,
        message: `Persisted cache key '${key}' exceeds maximum model count`,
      };
    }
    const validatedModels: UnifiedModel[] = [];
    for (let i = 0; i < sanitized.value.length; i++) {
      const mRes = validateUnifiedModel(sanitized.value[i], `store.${key}.data[${i}]`);
      if (!mRes.ok) {
        return mRes;
      }
      validatedModels.push(mRes.value);
    }
    return { ok: true, value: validatedModels };
  }

  if (key.startsWith('model:')) {
    return validateUnifiedModel(sanitized.value, `store.${key}.data`);
  }

  return sanitized;
}

export function validatePersistedCachePayload(
  raw: unknown,
  nowMs: number,
  maxEntries: number
): ValidationResult<ValidatedPersistedCache> {
  if (!isPlainObject(raw)) {
    return { ok: false, field: 'root', message: 'Persisted cache must be a JSON object' };
  }
  if (!isPlainObject(raw.store)) {
    return { ok: false, field: 'store', message: 'Persisted cache store must be an object' };
  }

  const validStore: Record<string, CacheEntry<unknown>> = {};
  let accepted = 0;
  let expiredCount = 0;

  for (const [key, entryRaw] of Object.entries(raw.store)) {
    if (isForbiddenKey(key)) {
      continue;
    }
    if (key.length === 0 || key.length > 512) {
      return {
        ok: false,
        field: 'store',
        message: 'Persisted cache key length out of bounds',
      };
    }
    if (!isPlainObject(entryRaw)) {
      return {
        ok: false,
        field: `store.${key}`,
        message: 'Persisted cache entry must be an object',
      };
    }
    const createdAt = readOptionalNonNegNumber(entryRaw.created_at);
    const expiresAt = readOptionalNonNegNumber(entryRaw.expires_at);
    const sourceRaw = entryRaw.source;
    if (
      createdAt === undefined ||
      expiresAt === undefined ||
      !isValidCacheSource(sourceRaw)
    ) {
      return {
        ok: false,
        field: `store.${key}`,
        message: 'Persisted cache entry has invalid timestamps or source',
      };
    }

    if (expiresAt <= nowMs) {
      expiredCount++;
      continue;
    }

    if (accepted >= maxEntries) {
      continue;
    }

    const validatedData = validatePersistedEntryData(key, entryRaw.data);
    if (!validatedData.ok) {
      return validatedData;
    }

    validStore[key] = {
      data: validatedData.value,
      created_at: createdAt,
      expires_at: expiresAt,
      source: sourceRaw,
      etag: readOptionalString(entryRaw.etag),
    };
    accepted++;
  }

  const metaRaw = isPlainObject(raw.metadata) ? raw.metadata : {};
  const metadata: CacheMetadata = {
    last_full_refresh: readOptionalNonNegNumber(metaRaw.last_full_refresh) ?? 0,
    aa_requests_today: readOptionalNonNegNumber(metaRaw.aa_requests_today) ?? 0,
    aa_requests_reset_at:
      readOptionalNonNegNumber(metaRaw.aa_requests_reset_at) ?? getDefaultMidnightUtc(nowMs),
    total_models: readOptionalNonNegNumber(metaRaw.total_models) ?? 0,
    cache_hits: readOptionalNonNegNumber(metaRaw.cache_hits) ?? 0,
    cache_misses: readOptionalNonNegNumber(metaRaw.cache_misses) ?? 0,
  };

  return {
    ok: true,
    value: {
      store: validStore,
      metadata,
      expiredCount,
    },
  };
}
