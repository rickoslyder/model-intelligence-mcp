import type { UnifiedModel, ModelBenchmarks, ModelSpeed, ModelCapabilities } from './unified-model.js';

/**
 * Query parser types
 */

export type QueryIntent = 'recommend' | 'compare' | 'lookup' | 'list';
export type CapabilityKey = keyof Pick<ModelCapabilities, 'vision' | 'function_calling' | 'json_mode' | 'audio_input'>;
export type SortField = 'price' | 'intelligence' | 'coding' | 'math' | 'speed' | 'context';

export interface ParsedQuery {
  intent: QueryIntent;
  filters: ModelFilters;
  specificModels: string[];
  sortBy: SortField;
  sortOrder: 'asc' | 'desc';
  rawQuery: string;
}

export interface ModelFilters {
  maxPrice?: number;                   // USD per 1M output tokens
  minPrice?: number;
  minContext?: number;
  maxContext?: number;
  providers?: string[];
  excludeProviders?: string[];
  requiredCapabilities?: CapabilityKey[];
}

/**
 * Tool result types
 */

// consult_model_database
export interface ConsultArgs {
  query: string;
  limit?: number;
  include_reasoning?: boolean;
}

export interface Recommendation {
  rank: number;
  model_id: string;
  display_name: string;
  provider: string;
  pricing: { input: number; output: number };
  scores: {
    intelligence_index?: number;
    coding_index?: number;
    math_index?: number;
  };
  reasoning?: string;
}

export interface ConsultResult {
  recommendations: Recommendation[];
  query_interpretation: string;
  data_freshness: string;
  total_models_evaluated: number;
}

// get_model_pricing
export interface PricingArgs {
  model_ids: string[];
  currency?: 'USD' | 'EUR' | 'GBP';
}

export interface ModelPricingResult {
  model_id: string;
  display_name: string;
  provider: string;
  input_cost_per_million: number;
  output_cost_per_million: number;
  image_cost?: number;
  request_cost?: number;
  source: 'artificial_analysis' | 'openrouter';
  last_updated: string;
}

export interface PricingResult {
  pricing: ModelPricingResult[];
  not_found: string[];
  currency: string;
}

// get_model_capabilities
export interface CapabilitiesArgs {
  model_id: string;
}

export interface CapabilitiesResult {
  model_id: string;
  display_name: string;
  provider: string;
  context_window: {
    max_tokens: number;
    max_output_tokens: number;
  };
  modalities: {
    text_input: boolean;
    text_output: boolean;
    image_input: boolean;
    image_output: boolean;
    audio_input: boolean;
    audio_output: boolean;
    video_input: boolean;
  };
  features: {
    function_calling: boolean;
    json_mode: boolean;
    streaming: boolean;
    system_prompts: boolean;
    logprobs: boolean;
  };
  training_cutoff?: string;
  release_date?: string;
  source: 'artificial_analysis' | 'openrouter' | 'merged';
}

// get_model_benchmarks
export interface BenchmarkArgs {
  model_id: string;
  benchmarks?: ('intelligence' | 'coding' | 'math' | 'arena_elo' | 'speed' | 'all')[];
}

export interface BenchmarkResult {
  model_id: string;
  display_name: string;
  provider: string;
  indices: {
    intelligence_index?: number;
    coding_index?: number;
    math_index?: number;
  };
  arena_ratings: {
    overall_elo?: number;
    coding_elo?: number;
    hard_prompts_elo?: number;
  };
  speed_metrics: {
    tokens_per_second?: number;
    time_to_first_token_ms?: number;
    latency_p50_ms?: number;
    latency_p95_ms?: number;
  };
  data_freshness: string;
  source: 'artificial_analysis';
}

// list_models
export interface ListModelsArgs {
  provider?: string;
  capability?: 'vision' | 'function_calling' | 'json_mode' | 'streaming';
  min_context?: number;
  max_price?: number;
  sort_by?: 'name' | 'price' | 'context_window' | 'intelligence_index' | 'release_date';
  limit?: number;
}

export interface ListModelsResult {
  models: {
    model_id: string;
    display_name: string;
    provider: string;
    context_window: number;
    pricing: { input: number; output: number };
    intelligence_index?: number;
    capabilities: string[];
  }[];
  total_count: number;
  filters_applied: Record<string, unknown>;
  data_freshness: string;
}

// compare_models
export interface CompareModelsArgs {
  model_ids: string[];
  aspects?: ('pricing' | 'capabilities' | 'benchmarks' | 'speed' | 'all')[];
}

export interface ComparisonRow {
  aspect: string;
  values: Record<string, string | number | boolean | null>;
  winner?: string;
}

export interface ComparisonResult {
  models: UnifiedModel[];
  comparison_table: ComparisonRow[];
  summary: string;
}

/**
 * Tool handler context
 */
export interface ToolContext {
  modelService: unknown;               // Will be ModelService
  cache: unknown;                      // Will be CacheManager
}
