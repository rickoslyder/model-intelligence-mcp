/**
 * Canonical model representation merging Artificial Analysis and OpenRouter data
 */
export interface UnifiedModel {
  // Identifiers
  id: string;                          // Canonical ID (OpenRouter format: provider/model-name)
  aa_id?: string;                      // Artificial Analysis ID if different
  slug: string;                        // URL-friendly name

  // Basic Info
  display_name: string;
  provider: string;
  provider_display_name: string;
  description?: string;

  // Pricing (USD per 1M tokens)
  pricing: ModelPricing;

  // Context & Limits
  context_window: number;
  max_output_tokens: number;

  // Capabilities
  capabilities: ModelCapabilities;

  // Benchmarks (from AA only)
  benchmarks?: ModelBenchmarks;

  // Speed Metrics (from AA)
  speed?: ModelSpeed;

  // Metadata
  release_date?: string;
  training_cutoff?: string;
  is_deprecated: boolean;

  // Data Source Tracking
  sources: DataSources;
  last_updated: string;                // ISO timestamp
}

export interface ModelPricing {
  input: number;                       // USD per 1M input tokens
  output: number;                      // USD per 1M output tokens
  image?: number;                      // Per image for vision models
  request?: number;                    // Fixed per-request fee if applicable
  currency: 'USD';
}

export interface ModelCapabilities {
  vision: boolean;
  function_calling: boolean;
  json_mode: boolean;
  streaming: boolean;
  system_prompts: boolean;
  logprobs: boolean;
  audio_input: boolean;
  audio_output: boolean;
  image_output: boolean;
}

export interface ModelBenchmarks {
  intelligence_index?: number;         // 0-100 scale
  coding_index?: number;
  math_index?: number;
  arena_elo?: number;
  coding_elo?: number;
}

export interface ModelSpeed {
  tokens_per_second?: number;
  ttft_ms?: number;                    // Time to first token
  latency_p50_ms?: number;
  latency_p95_ms?: number;
}

export interface DataSources {
  artificial_analysis: boolean;
  openrouter: boolean;
}

/**
 * Model with ranking score for recommendations
 */
export interface RankedModel extends UnifiedModel {
  rank: number;
  score: number;
  reasoning?: string;
}
