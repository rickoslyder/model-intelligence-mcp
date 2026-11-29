import type { UnifiedModel, ModelCapabilities } from '../types/unified-model.js';
import type { AAModelResponse, ORModelResponse } from '../types/api-responses.js';
import { nonNegativeFinite } from '../core/ranking-policy.js';
import { idMapper } from './id-mapper.js';

const PROVIDER_DISPLAY_NAMES = new Map<string, string>([
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google'],
  ['meta-llama', 'Meta'],
  ['mistralai', 'Mistral AI'],
  ['deepseek', 'DeepSeek'],
  ['cohere', 'Cohere'],
  ['ai21', 'AI21 Labs'],
  ['perplexity', 'Perplexity'],
]);

function optionalFiniteMetric(value: number | null | undefined): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

function optionalPositiveFinite(value: number | null | undefined): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return undefined;
}

/**
 * Convert Artificial Analysis model to unified format with strict finite numeric sanitization.
 */
export function normalizeAAModel(aa: AAModelResponse): UnifiedModel {
  const canonicalId = idMapper.aaToOR(aa.slug) || `${aa.model_creator.slug}/${aa.slug}`;

  const intelligenceIndex = optionalFiniteMetric(
    aa.evaluations.artificial_analysis_intelligence_index
  );
  const codingIndex = optionalFiniteMetric(aa.evaluations.artificial_analysis_coding_index);
  const mathIndex = optionalFiniteMetric(aa.evaluations.artificial_analysis_math_index);

  const hasBenchmarks =
    intelligenceIndex !== undefined || codingIndex !== undefined || mathIndex !== undefined;

  const tps = optionalPositiveFinite(aa.median_output_tokens_per_second);
  const ttftSec = optionalPositiveFinite(aa.median_time_to_first_token_seconds);

  return {
    id: canonicalId,
    aa_id: aa.slug,
    slug: aa.slug,
    display_name: aa.name,
    provider: aa.model_creator.slug,
    provider_display_name: aa.model_creator.name,

    pricing: {
      input: nonNegativeFinite(aa.pricing.price_1m_input_tokens, 0),
      output: nonNegativeFinite(aa.pricing.price_1m_output_tokens, 0),
      currency: 'USD',
    },

    context_window: 0,
    max_output_tokens: 0,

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
          intelligence_index: intelligenceIndex,
          coding_index: codingIndex,
          math_index: mathIndex,
        }
      : undefined,

    speed:
      tps !== undefined
        ? {
            tokens_per_second: tps,
            ttft_ms: ttftSec !== undefined ? Math.round(ttftSec * 1000 * 100) / 100 : undefined,
          }
        : undefined,

    release_date: aa.release_date,
    is_deprecated: false,

    sources: { artificial_analysis: true, openrouter: false },
    last_updated: new Date().toISOString(),
  };
}

/**
 * Convert OpenRouter model to unified format with strict finite numeric sanitization.
 */
export function normalizeORModel(or: ORModelResponse): UnifiedModel {
  const modality = or.architecture?.modality || 'text->text';
  const capabilities = inferCapabilitiesFromModality(modality, or);
  const provider = or.id.includes('/') ? or.id.split('/')[0] : idMapper.extractProvider(or.id);
  const contextWindow = nonNegativeFinite(or.context_length, 0);
  const topMaxOut = optionalPositiveFinite(or.top_provider?.max_completion_tokens);

  return {
    id: or.id,
    slug: slugify(or.name),
    display_name: or.name,
    provider,
    provider_display_name: capitalizeProvider(provider),
    description: or.description,

    pricing: {
      input: parseORPrice(or.pricing.prompt),
      output: parseORPrice(or.pricing.completion),
      image: or.pricing.image !== undefined ? parseORPrice(or.pricing.image) : undefined,
      request: or.pricing.request !== undefined ? parseORPrice(or.pricing.request) : undefined,
      currency: 'USD',
    },

    context_window: contextWindow,
    max_output_tokens: topMaxOut ?? inferMaxOutput(contextWindow),

    capabilities,

    benchmarks: undefined,
    speed: undefined,

    is_deprecated: false,
    sources: { artificial_analysis: false, openrouter: true },
    last_updated: new Date().toISOString(),
  };
}

/**
 * Merge AA and OR data, preferring AA for benchmarks/speed, OR for capabilities/context.
 */
export function mergeModelData(
  aa: UnifiedModel | null,
  or: UnifiedModel | null
): UnifiedModel {
  if (!aa) {
    if (!or) {
      throw new Error('At least one data source required');
    }
    return or;
  }
  if (!or) return aa;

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

  const aaHasPricing = aa.pricing.input > 0 || aa.pricing.output > 0;

  return {
    id: or.id,
    aa_id: aa.aa_id,
    slug: or.slug || aa.slug,
    display_name: aa.display_name || or.display_name,
    provider: or.provider,
    provider_display_name: aa.provider_display_name || or.provider_display_name,
    description: or.description || aa.description,

    pricing: aaHasPricing ? aa.pricing : or.pricing,

    context_window: or.context_window || aa.context_window,
    max_output_tokens: or.max_output_tokens || aa.max_output_tokens,

    capabilities: mergedCapabilities,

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
 * Parse OpenRouter price string to non-negative finite USD per 1M tokens.
 * OR prices are per-token as strings (e.g., "0.0000025").
 */
export function parseORPrice(priceStr: string | undefined): number {
  if (!priceStr) return 0;
  const perToken = Number(priceStr);
  if (!Number.isFinite(perToken) || perToken < 0) return 0;
  const perMillion = perToken * 1_000_000;
  return Number.isFinite(perMillion) ? perMillion : 0;
}

function inferCapabilitiesFromModality(
  modality: string,
  or: ORModelResponse
): ModelCapabilities {
  const hasVision = modality.includes('image->') || modality.includes('+image');
  const hasAudio = modality.includes('audio');

  return {
    vision: hasVision,
    function_calling: inferFunctionCalling(or.id),
    json_mode: inferJsonMode(or.id),
    streaming: true,
    system_prompts: true,
    logprobs: false,
    audio_input: hasAudio,
    audio_output: modality.includes('->audio'),
    image_output: modality.includes('->image'),
  };
}

function inferFunctionCalling(modelId: string): boolean {
  const lower = modelId.toLowerCase();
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

function inferJsonMode(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  const supportedPrefixes = [
    'openai/gpt-4',
    'openai/gpt-3.5-turbo',
    'anthropic/claude-3',
    'google/gemini',
  ];
  return supportedPrefixes.some((p) => lower.startsWith(p));
}

function inferMaxOutput(contextWindow: number): number {
  if (contextWindow >= 200000) return 8192;
  if (contextWindow >= 128000) return 4096;
  if (contextWindow >= 32000) return 4096;
  return 2048;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function capitalizeProvider(provider: string): string {
  const known = PROVIDER_DISPLAY_NAMES.get(provider);
  if (known) return known;
  if (provider.length === 0) return 'Unknown';
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}
