import type { ListModelsArgs, ListModelsResult, CapabilityKey } from '../types/tool-schemas.js';
import type { UnifiedModel } from '../types/unified-model.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';

export interface ListModelsContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * List available models with optional filtering and sorting
 */
export async function listModels(
  args: ListModelsArgs,
  context: ListModelsContext
): Promise<ListModelsResult> {
  const { modelService, cache } = context;
  const {
    provider,
    capability,
    min_context,
    max_price,
    sort_by = 'intelligence_index',
    limit = 50,
  } = args;

  // Build filters
  const filters: Record<string, unknown> = {};

  let models = await modelService.getAllModels();

  // Apply provider filter
  if (provider) {
    const lowerProvider = provider.toLowerCase();
    models = models.filter((m) => m.provider.toLowerCase().includes(lowerProvider));
    filters.provider = provider;
  }

  // Apply capability filter
  if (capability) {
    const capKey = capability as CapabilityKey;
    models = models.filter((m) => m.capabilities[capKey] === true);
    filters.capability = capability;
  }

  // Apply context filter
  if (min_context !== undefined) {
    models = models.filter((m) => m.context_window >= min_context);
    filters.min_context = min_context;
  }

  // Apply price filter
  if (max_price !== undefined) {
    models = models.filter((m) => m.pricing.output <= max_price);
    filters.max_price = max_price;
  }

  // Sort models
  models = sortModels(models, sort_by);

  // Get total before limiting
  const totalCount = models.length;

  // Apply limit
  const effectiveLimit = Math.min(Math.max(1, limit), 200);
  models = models.slice(0, effectiveLimit);

  // Get cache freshness
  const stats = cache.getStats();

  // Format response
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

/**
 * Sort models by specified field
 */
function sortModels(
  models: UnifiedModel[],
  sortBy: ListModelsArgs['sort_by']
): UnifiedModel[] {
  return [...models].sort((a, b) => {
    switch (sortBy) {
      case 'name':
        return a.display_name.localeCompare(b.display_name);

      case 'price':
        return a.pricing.output - b.pricing.output;

      case 'context_window':
        return b.context_window - a.context_window;

      case 'release_date':
        // Sort by release date descending (newest first)
        const dateA = a.release_date ? new Date(a.release_date).getTime() : 0;
        const dateB = b.release_date ? new Date(b.release_date).getTime() : 0;
        return dateB - dateA;

      case 'intelligence_index':
      default:
        // Sort by intelligence index descending
        const indexA = a.benchmarks?.intelligence_index ?? 0;
        const indexB = b.benchmarks?.intelligence_index ?? 0;
        return indexB - indexA;
    }
  });
}

/**
 * Convert capabilities object to list of enabled capabilities
 */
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
