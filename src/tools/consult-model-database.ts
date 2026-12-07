import type { ConsultArgs, ConsultResult, Recommendation } from '../types/tool-schemas.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { validateConsultArgs } from '../core/validators.js';
import { queryParser } from '../services/query-parser.js';
import { unwrapValidation } from '../utils/errors.js';

export interface ConsultContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Master consultation tool handler.
 * Accepts natural language queries and returns ranked model recommendations.
 */
export async function consultModelDatabase(
  args: ConsultArgs,
  context: ConsultContext
): Promise<ConsultResult> {
  const validated = unwrapValidation(validateConsultArgs(args));
  const { modelService, cache } = context;
  const query = validated.query;
  const effectiveLimit = validated.limit ?? 5;
  const includeReasoning = validated.include_reasoning ?? true;

  const parsed = queryParser.parse(query);
  const ranked = await modelService.recommend(parsed, effectiveLimit);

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
    reasoning: includeReasoning ? model.reasoning : undefined,
  }));

  const interpretation = queryParser.buildInterpretation(parsed);
  const stats = cache.getStats();

  return {
    recommendations,
    query_interpretation: interpretation,
    data_freshness: stats.lastRefresh,
    total_models_evaluated: ranked.length,
  };
}
