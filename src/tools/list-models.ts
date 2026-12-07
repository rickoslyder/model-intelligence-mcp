import type { ListModelsArgs, ListModelsResult } from '../types/tool-schemas.js';
import type { UnifiedModel } from '../types/unified-model.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import {
  compareStringsDeterministic,
  finiteOrDefault,
  nonNegativeFinite,
} from '../core/ranking-policy.js';
import { validateListModelsArgs } from '../core/validators.js';
import { unwrapValidation } from '../utils/errors.js';

export interface ListModelsContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * List available models with optional filtering and deterministic sorting.
 */
export async function listModels(
  args: ListModelsArgs,
  context: ListModelsContext
): Promise<ListModelsResult> {
  const validated = unwrapValidation(validateListModelsArgs(args));
  const { modelService, cache } = context;
  const {
    provider,
    capability,
    min_context,
    max_price,
    sort_by = 'intelligence_index',
    limit = 50,
  } = validated;

  const filters: Record<string, unknown> = {};
  let models = await modelService.getAllModels();

  if (provider) {
    const lowerProvider = provider.toLowerCase();
    models = models.filter((m) => m.provider.toLowerCase().includes(lowerProvider));
    filters.provider = provider;
  }

  if (capability) {
    models = models.filter((m) => m.capabilities[capability] === true);
    filters.capability = capability;
  }

  if (min_context !== undefined) {
    models = models.filter((m) => m.context_window >= min_context);
    filters.min_context = min_context;
  }

  if (max_price !== undefined) {
    models = models.filter((m) => m.pricing.output <= max_price);
    filters.max_price = max_price;
  }

  models = sortModels(models, sort_by);
  const totalCount = models.length;

  const effectiveLimit = Math.min(Math.max(1, limit), 200);
  models = models.slice(0, effectiveLimit);

  const stats = cache.getStats();

  return {
    models: models.map((m) => ({
      model_id: m.id,
      display_name: m.display_name,
      provider: m.provider,
      context_window: m.context_window,
      pricing: {
        input: m.pricing.input,
        output: m.pricing.output,
      },
      intelligence_index: m.benchmarks?.intelligence_index,
      capabilities: getCapabilityList(m),
    })),
    total_count: totalCount,
    filters_applied: filters,
    data_freshness: stats.lastRefresh,
  };
}

function parseReleaseTimestamp(rawDate: string | undefined): number {
  if (!rawDate) return 0;
  const ms = Date.parse(rawDate);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Sort models deterministically with canonical model.id tie-breaking.
 */
function sortModels(
  models: readonly UnifiedModel[],
  sortBy: ListModelsArgs['sort_by']
): UnifiedModel[] {
  return [...models].sort((a, b) => {
    let diff = 0;
    switch (sortBy) {
      case 'name':
        diff = compareStringsDeterministic(
          a.display_name.toLowerCase(),
          b.display_name.toLowerCase()
        );
        break;

      case 'price':
        diff =
          nonNegativeFinite(a.pricing.output, Number.MAX_SAFE_INTEGER) -
          nonNegativeFinite(b.pricing.output, Number.MAX_SAFE_INTEGER);
        break;

      case 'context_window':
        diff = nonNegativeFinite(b.context_window, 0) - nonNegativeFinite(a.context_window, 0);
        break;

      case 'release_date':
        diff = parseReleaseTimestamp(b.release_date) - parseReleaseTimestamp(a.release_date);
        break;

      case 'intelligence_index':
      default:
        diff =
          finiteOrDefault(b.benchmarks?.intelligence_index, 0) -
          finiteOrDefault(a.benchmarks?.intelligence_index, 0);
        break;
    }

    if (diff !== 0) {
      return diff;
    }
    return compareStringsDeterministic(a.id, b.id);
  });
}

function getCapabilityList(model: UnifiedModel): string[] {
  const caps: string[] = [];

  if (model.capabilities.vision) caps.push('vision');
  if (model.capabilities.function_calling) caps.push('function_calling');
  if (model.capabilities.json_mode) caps.push('json_mode');
  if (model.capabilities.streaming) caps.push('streaming');
  if (model.capabilities.audio_input) caps.push('audio_input');
  if (model.capabilities.audio_output) caps.push('audio_output');
  if (model.capabilities.image_output) caps.push('image_output');

  return caps;
}
