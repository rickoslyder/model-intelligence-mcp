import type { UnifiedModel, ModelCapabilities } from '../types/unified-model.js';
import type { AAModelResponse, ORModelResponse } from '../types/api-responses.js';
import { idMapper } from './id-mapper.js';

/**
 * Convert Artificial Analysis model to unified format
 */
export function normalizeAAModel(aa: AAModelResponse): UnifiedModel {
  // Use slug for ID mapping (e.g., "gpt-5" -> "openai/gpt-5")
  const canonicalId = idMapper.aaToOR(aa.slug) || `${aa.model_creator.slug}/${aa.slug}`;

  // Extract benchmark values (may be null)
  const intelligenceIndex = aa.evaluations.artificial_analysis_intelligence_index;
  const codingIndex = aa.evaluations.artificial_analysis_coding_index;
  const mathIndex = aa.evaluations.artificial_analysis_math_index;

  const hasBenchmarks = intelligenceIndex != null || codingIndex != null || mathIndex != null;

  return {
    id: canonicalId,
    aa_id: aa.slug,  // Use slug as the AA identifier
    slug: aa.slug,
    display_name: aa.name,
    provider: aa.model_creator.slug,
    provider_display_name: aa.model_creator.name,

    pricing: {
      input: aa.pricing.price_1m_input_tokens,
      output: aa.pricing.price_1m_output_tokens,
      currency: 'USD',
    },

    // AA doesn't provide context_window - will be filled from OR merge
    context_window: 0,
    max_output_tokens: 0,

    // AA doesn't provide capabilities - will be filled from OR merge
    capabilities: {
      vision: false,
      function_calling: false,
      json_mode: false,
      streaming: true,
      system_prompts: true,
      logprobs: false,
      audio_input: false,
      audio_output: false,
      image_output: false,
    },

    benchmarks: hasBenchmarks
      ? {
          intelligence_index: intelligenceIndex ?? undefined,
          coding_index: codingIndex ?? undefined,
          math_index: mathIndex ?? undefined,
        }
      : undefined,

    speed: aa.median_output_tokens_per_second
      ? {
          tokens_per_second: aa.median_output_tokens_per_second,
          ttft_ms: aa.median_time_to_first_token_seconds
            ? aa.median_time_to_first_token_seconds * 1000  // Convert seconds to ms
            : undefined,
        }
      : undefined,

    release_date: aa.release_date,
    is_deprecated: false,

    sources: { artificial_analysis: true, openrouter: false },
    last_updated: new Date().toISOString(),
  };
}

/**
 * Convert OpenRouter model to unified format
 */
export function normalizeORModel(or: ORModelResponse): UnifiedModel {
  const modality = or.architecture?.modality || 'text->text';
  const capabilities = inferCapabilitiesFromModality(modality, or);

  return {
    id: or.id,
    slug: slugify(or.name),
    display_name: or.name,
    provider: or.id.split('/')[0],
    provider_display_name: capitalizeProvider(or.id.split('/')[0]),
    description: or.description,

    pricing: {
      input: parseORPrice(or.pricing.prompt),
      output: parseORPrice(or.pricing.completion),
      image: or.pricing.image ? parseORPrice(or.pricing.image) : undefined,
      request: or.pricing.request ? parseORPrice(or.pricing.request) : undefined,
      currency: 'USD',
    },

    context_window: or.context_length,
    max_output_tokens: or.top_provider?.max_completion_tokens || inferMaxOutput(or.context_length),

    capabilities,

    // No benchmarks from OpenRouter
    benchmarks: undefined,
    speed: undefined,

    is_deprecated: false,
    sources: { artificial_analysis: false, openrouter: true },
    last_updated: new Date().toISOString(),
  };
}

/**
 * Merge AA and OR data, preferring AA for benchmarks/speed, OR for capabilities/context
 */
export function mergeModelData(
  aa: UnifiedModel | null,
  or: UnifiedModel | null
): UnifiedModel {
  if (!aa && !or) {
    throw new Error('At least one data source required');
  }
  if (!aa) return or!;
  if (!or) return aa;

  // Merge capabilities - prefer OR since AA doesn't provide these
  const mergedCapabilities: ModelCapabilities = {
    vision: or.capabilities.vision || aa.capabilities.vision,
    function_calling: or.capabilities.function_calling || aa.capabilities.function_calling,
    json_mode: or.capabilities.json_mode || aa.capabilities.json_mode,
    streaming: or.capabilities.streaming || aa.capabilities.streaming,
    system_prompts: or.capabilities.system_prompts || aa.capabilities.system_prompts,
    logprobs: or.capabilities.logprobs || aa.capabilities.logprobs,
    audio_input: or.capabilities.audio_input || aa.capabilities.audio_input,
    audio_output: or.capabilities.audio_output || aa.capabilities.audio_output,
    image_output: or.capabilities.image_output || aa.capabilities.image_output,
  };

  return {
    // Use OR ID as canonical
    id: or.id,
    aa_id: aa.aa_id,
    slug: or.slug || aa.slug,
    display_name: aa.display_name || or.display_name,
    provider: or.provider,
    provider_display_name: aa.provider_display_name || or.provider_display_name,
    description: or.description || aa.description,

    // Prefer AA pricing if available (more accurate), fallback to OR
    pricing: aa.pricing.input > 0 ? aa.pricing : or.pricing,

    // Use OR for context since AA doesn't provide it
    context_window: or.context_window || aa.context_window,
    max_output_tokens: or.max_output_tokens || aa.max_output_tokens,

    capabilities: mergedCapabilities,

    // Benchmarks and speed only from AA
    benchmarks: aa.benchmarks,
    speed: aa.speed,

    release_date: aa.release_date || or.release_date,
    training_cutoff: aa.training_cutoff || or.training_cutoff,
    is_deprecated: aa.is_deprecated || or.is_deprecated,

    sources: { artificial_analysis: true, openrouter: true },
    last_updated: new Date().toISOString(),
  };
}

/**
 * Parse OpenRouter price string to number per 1M tokens
 * OR prices are per-token as strings (e.g., "0.0000025")
 */
export function parseORPrice(priceStr: string | undefined): number {
  if (!priceStr) return 0;
  const perToken = parseFloat(priceStr);
  if (isNaN(perToken)) return 0;
  return perToken * 1_000_000;
}

/**
 * Infer capabilities from OpenRouter modality string
 */
function inferCapabilitiesFromModality(
  modality: string,
  or: ORModelResponse
): ModelCapabilities {
  const hasVision = modality.includes('image->') || modality.includes('+image');
  const hasAudio = modality.includes('audio');

  // Infer function calling from known models
  const hasFunctionCalling = inferFunctionCalling(or.id);
  const hasJsonMode = inferJsonMode(or.id);

  return {
    vision: hasVision,
    function_calling: hasFunctionCalling,
    json_mode: hasJsonMode,
    streaming: true,
    system_prompts: true,
    logprobs: false,
    audio_input: hasAudio,
    audio_output: modality.includes('->audio'),
    image_output: modality.includes('->image'),
  };
}

/**
 * Infer function calling support from model ID
 */
function inferFunctionCalling(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  // Most modern models support function calling
  const supportedPrefixes = [
    'openai/gpt-4',
    'openai/gpt-3.5-turbo',
    'openai/o1',
    'openai/o3',
    'anthropic/claude-3',
    'google/gemini',
    'mistralai/mistral-large',
    'mistralai/mistral-medium',
  ];
  return supportedPrefixes.some((p) => lower.startsWith(p));
}

/**
 * Infer JSON mode support from model ID
 */
function inferJsonMode(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  // JSON mode is well-supported by major providers
  const supportedPrefixes = [
    'openai/gpt-4',
    'openai/gpt-3.5-turbo',
    'anthropic/claude-3',
    'google/gemini',
  ];
  return supportedPrefixes.some((p) => lower.startsWith(p));
}

/**
 * Infer max output tokens from context window
 */
function inferMaxOutput(contextWindow: number): number {
  // Typical ratios: smaller models have lower output limits
  if (contextWindow >= 200000) return 8192;
  if (contextWindow >= 128000) return 4096;
  if (contextWindow >= 32000) return 4096;
  return 2048;
}

/**
 * Create URL-friendly slug from model name
 */
function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Capitalize provider name for display
 */
function capitalizeProvider(provider: string): string {
  const displayNames: Record<string, string> = {
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    google: 'Google',
    'meta-llama': 'Meta',
    mistralai: 'Mistral AI',
    deepseek: 'DeepSeek',
    cohere: 'Cohere',
    ai21: 'AI21 Labs',
    perplexity: 'Perplexity',
  };
  return displayNames[provider] || provider.charAt(0).toUpperCase() + provider.slice(1);
}
