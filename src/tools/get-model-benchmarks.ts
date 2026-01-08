import type { BenchmarkArgs, BenchmarkResult } from '../types/tool-schemas.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { ModelNotFoundError, ValidationError } from '../utils/errors.js';
import { idMapper } from '../utils/id-mapper.js';

export interface BenchmarkContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Get benchmark scores and performance indices for a model
 */
export async function getModelBenchmarks(
  args: BenchmarkArgs,
  context: BenchmarkContext
): Promise<BenchmarkResult> {
  const { modelService, cache } = context;
  const { model_id, benchmarks = ['all'] } = args;

  // Validate input
  if (!model_id || model_id.trim().length === 0) {
    throw new ValidationError('model_id is required', 'model_id');
  }

  const model = await modelService.getModel(model_id);

  if (!model) {
    const suggestions = idMapper.fuzzyMatch(model_id);
    throw new ModelNotFoundError(model_id, suggestions);
  }

  // Determine which benchmark categories to include
  const includeAll = benchmarks.includes('all');
  const includeIntelligence = includeAll || benchmarks.includes('intelligence');
  const includeCoding = includeAll || benchmarks.includes('coding');
  const includeMath = includeAll || benchmarks.includes('math');
  const includeArena = includeAll || benchmarks.includes('arena_elo');
  const includeSpeed = includeAll || benchmarks.includes('speed');

  // Get cache freshness
  const stats = cache.getStats();

  const result: BenchmarkResult = {
    model_id: model.id,
    display_name: model.display_name,
    provider: model.provider,
    indices: {},
    arena_ratings: {},
    speed_metrics: {},
    data_freshness: stats.lastRefresh,
    source: 'artificial_analysis',
  };

  // Populate indices
  if (model.benchmarks) {
    if (includeIntelligence && model.benchmarks.intelligence_index !== undefined) {
      result.indices.intelligence_index = model.benchmarks.intelligence_index;
    }
    if (includeCoding && model.benchmarks.coding_index !== undefined) {
      result.indices.coding_index = model.benchmarks.coding_index;
    }
    if (includeMath && model.benchmarks.math_index !== undefined) {
      result.indices.math_index = model.benchmarks.math_index;
    }
    if (includeArena) {
      if (model.benchmarks.arena_elo !== undefined) {
        result.arena_ratings.overall_elo = model.benchmarks.arena_elo;
      }
      if (model.benchmarks.coding_elo !== undefined) {
        result.arena_ratings.coding_elo = model.benchmarks.coding_elo;
      }
    }
  }

  // Populate speed metrics
  if (includeSpeed && model.speed) {
    if (model.speed.tokens_per_second !== undefined) {
      result.speed_metrics.tokens_per_second = model.speed.tokens_per_second;
    }
    if (model.speed.ttft_ms !== undefined) {
      result.speed_metrics.time_to_first_token_ms = model.speed.ttft_ms;
    }
    if (model.speed.latency_p50_ms !== undefined) {
      result.speed_metrics.latency_p50_ms = model.speed.latency_p50_ms;
    }
    if (model.speed.latency_p95_ms !== undefined) {
      result.speed_metrics.latency_p95_ms = model.speed.latency_p95_ms;
    }
  }

  // Note: If no benchmark data available, fields will be empty objects
  // This is expected for models only in OpenRouter

  return result;
}
