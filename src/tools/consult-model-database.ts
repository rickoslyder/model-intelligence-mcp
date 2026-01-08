import type { ConsultArgs, ConsultResult, Recommendation } from '../types/tool-schemas.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { queryParser } from '../services/query-parser.js';
import { ValidationError } from '../utils/errors.js';

export interface ConsultContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Master consultation tool handler
 * Accepts natural language queries and returns ranked model recommendations
 */
export async function consultModelDatabase(
  args: ConsultArgs,
  context: ConsultContext
): Promise<ConsultResult> {
  const { modelService, cache } = context;
  const { query, limit = 5, include_reasoning = true } = args;

  // Validate input
  if (!query || query.trim().length === 0) {
    throw new ValidationError('Query is required', 'query');
  }

  const effectiveLimit = Math.min(Math.max(1, limit), 20);

  // Parse the natural language query
  const parsed = queryParser.parse(query);

  // Get recommendations from model service
  const ranked = await modelService.recommend(parsed, effectiveLimit);

  // Format response
  const recommendations: Recommendation[] = ranked.map((model, index) => ({
    rank: index + 1,
    model_id: model.id,
    display_name: model.display_name,
    provider: model.provider,
    pricing: {
      input: model.pricing.input,
      output: model.pricing.output,
    },
    scores: {
      intelligence_index: model.benchmarks?.intelligence_index,
      coding_index: model.benchmarks?.coding_index,
      math_index: model.benchmarks?.math_index,
    },
    reasoning: include_reasoning ? model.reasoning : undefined,
  }));

  // Build interpretation string
  const interpretation = queryParser.buildInterpretation(parsed);

  // Get cache freshness
  const stats = cache.getStats();

  return {
    recommendations,
    query_interpretation: interpretation,
    data_freshness: stats.lastRefresh,
    total_models_evaluated: ranked.length,
  };
}
