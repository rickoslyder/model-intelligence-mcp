import type { UnifiedModel, RankedModel } from '../types/unified-model.js';
import type { ParsedQuery, ModelFilters } from '../types/tool-schemas.js';
import { TTL } from '../types/cache.js';
import { CacheManager } from '../cache/cache-manager.js';
import { ArtificialAnalysisClient } from '../clients/artificial-analysis.js';
import { OpenRouterClient } from '../clients/openrouter.js';
import { normalizeAAModel, normalizeORModel, mergeModelData } from '../utils/normalizers.js';
import { idMapper } from '../utils/id-mapper.js';
import { ModelNotFoundError, RateLimitError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { rankingEngine } from './ranking-engine.js';

export interface ModelServiceDeps {
  aaClient: ArtificialAnalysisClient;
  orClient: OpenRouterClient;
  cache: CacheManager;
}

/**
 * Central service for model data aggregation, caching, and querying
 */
export class ModelService {
  private aaClient: ArtificialAnalysisClient;
  private orClient: OpenRouterClient;
  private cache: CacheManager;

  constructor(deps: ModelServiceDeps) {
    this.aaClient = deps.aaClient;
    this.orClient = deps.orClient;
    this.cache = deps.cache;
  }

  /**
   * Get all models with full data
   * Fetches from both sources and merges
   */
  async getAllModels(forceRefresh = false): Promise<UnifiedModel[]> {
    const cacheKey = 'all_models';

    if (!forceRefresh) {
      const cached = this.cache.get<UnifiedModel[]>(cacheKey);
      if (cached) {
        logger.debug('Returning cached models', { count: cached.length });
        return cached;
      }
    }

    // Fetch from both sources in parallel
    const [aaModels, orModels] = await Promise.all([
      this.fetchAAModels(),
      this.fetchORModels(),
    ]);

    // Build lookup maps
    // aaModelsById: canonical ID -> model (for iteration, no duplicates)
    // aaLookup: any ID/slug -> model (for flexible lookup)
    const aaModelsById = new Map<string, UnifiedModel>();
    const aaLookup = new Map<string, UnifiedModel>();
    for (const model of aaModels) {
      aaModelsById.set(model.id, model);
      aaLookup.set(model.id, model);
      if (model.aa_id) {
        aaLookup.set(model.aa_id, model);
      }
    }

    const orMap = new Map<string, UnifiedModel>();
    for (const model of orModels) {
      orMap.set(model.id, model);
    }

    // Merge: Start with OR (better coverage), enrich with AA
    const merged: UnifiedModel[] = [];
    const processedAAIds = new Set<string>();  // Track AA canonical IDs we've merged

    for (const [orId, orModel] of orMap) {
      // Try to find AA model by:
      // 1. Static ID mapping (e.g., gpt-4o -> openai/gpt-4o)
      // 2. Direct canonical ID match (e.g., openai/o3)
      const aaId = idMapper.orToAA(orId);
      let aaModel = aaId ? aaLookup.get(aaId) : null;

      // Also try direct match by canonical ID
      if (!aaModel) {
        aaModel = aaLookup.get(orId) ?? null;
      }

      merged.push(mergeModelData(aaModel, orModel));

      // Mark this AA model as processed (by its canonical ID)
      if (aaModel) {
        processedAAIds.add(aaModel.id);
      }
    }

    // Add AA-only models (not in OpenRouter)
    // Iterate over aaModelsById to avoid duplicates
    for (const [aaCanonicalId, aaModel] of aaModelsById) {
      if (!processedAAIds.has(aaCanonicalId)) {
        merged.push(aaModel);
      }
    }

    // Cache the merged result
    this.cache.set(cacheKey, merged, TTL.MODELS, 'merged');
    this.cache.recordModelRefresh(merged.length);

    logger.info('Merged model data', {
      aaCount: aaModels.length,
      orCount: orModels.length,
      mergedCount: merged.length,
    });

    return merged;
  }

  /**
   * Get a single model by ID
   * Tries multiple ID formats
   */
  async getModel(id: string): Promise<UnifiedModel | null> {
    const cacheKey = `model:${id}`;

    const cached = this.cache.get<UnifiedModel>(cacheKey);
    if (cached) return cached;

    // Try to find in all models first
    const allModels = await this.getAllModels();

    // Exact match
    let model = allModels.find(
      (m) =>
        m.id === id ||
        m.aa_id === id ||
        m.slug === id ||
        m.id.toLowerCase() === id.toLowerCase()
    );

    // Fuzzy match if exact fails
    if (!model) {
      model = this.fuzzyMatchModel(id, allModels);
    }

    if (model) {
      this.cache.set(cacheKey, model, TTL.MODEL_SINGLE);
    }

    return model ?? null;
  }

  /**
   * Query models with filters
   */
  async queryModels(filters: ModelFilters): Promise<UnifiedModel[]> {
    const allModels = await this.getAllModels();

    return allModels.filter((model) => {
      // Price filter
      if (filters.maxPrice !== undefined && model.pricing.output > filters.maxPrice) {
        return false;
      }
      if (filters.minPrice !== undefined && model.pricing.output < filters.minPrice) {
        return false;
      }

      // Context window filter
      if (filters.minContext !== undefined && model.context_window < filters.minContext) {
        return false;
      }
      if (filters.maxContext !== undefined && model.context_window > filters.maxContext) {
        return false;
      }

      // Provider filter
      if (filters.providers?.length) {
        const modelProvider = model.provider.toLowerCase();
        if (!filters.providers.some((p) => modelProvider.includes(p.toLowerCase()))) {
          return false;
        }
      }

      // Exclude providers
      if (filters.excludeProviders?.length) {
        const modelProvider = model.provider.toLowerCase();
        if (filters.excludeProviders.some((p) => modelProvider.includes(p.toLowerCase()))) {
          return false;
        }
      }

      // Required capabilities
      if (filters.requiredCapabilities?.length) {
        for (const cap of filters.requiredCapabilities) {
          if (!model.capabilities[cap]) {
            return false;
          }
        }
      }

      return true;
    });
  }

  /**
   * Recommend models based on parsed query
   */
  async recommend(query: ParsedQuery, limit: number): Promise<RankedModel[]> {
    // Get filtered models
    let models: UnifiedModel[];

    // If specific models mentioned, prioritize those
    if (query.specificModels.length > 0) {
      models = await this.findSpecificModels(query.specificModels);
      // Merge with filtered results if we have few matches
      if (models.length < limit) {
        const filtered = await this.queryModels(query.filters);
        const modelIds = new Set(models.map((m) => m.id));
        for (const model of filtered) {
          if (!modelIds.has(model.id)) {
            models.push(model);
          }
        }
      }
    } else {
      models = await this.queryModels(query.filters);
    }

    // Rank the models
    const ranked = rankingEngine.rank(models, query);

    return ranked.slice(0, limit);
  }

  /**
   * Compare specific models side by side
   */
  async compareModels(modelIds: string[]): Promise<UnifiedModel[]> {
    const models: UnifiedModel[] = [];
    const notFound: string[] = [];

    for (const id of modelIds) {
      const model = await this.getModel(id);
      if (model) {
        models.push(model);
      } else {
        notFound.push(id);
      }
    }

    if (notFound.length > 0) {
      // Get suggestions for not found models
      const allModels = await this.getAllModels();
      const suggestions = notFound.flatMap((id) =>
        idMapper.fuzzyMatch(id).slice(0, 3)
      );

      if (models.length === 0) {
        throw new ModelNotFoundError(notFound.join(', '), suggestions);
      }

      logger.warn('Some models not found for comparison', { notFound, suggestions });
    }

    return models;
  }

  /**
   * Fetch models from Artificial Analysis
   */
  private async fetchAAModels(): Promise<UnifiedModel[]> {
    try {
      const raw = await this.aaClient.getModels();
      this.cache.recordAARequest();
      return raw.map(normalizeAAModel);
    } catch (error) {
      if (error instanceof RateLimitError) {
        logger.warn('AA rate limit hit, using cached data');
        const cached = this.cache.get<UnifiedModel[]>('aa_models');
        return cached ?? [];
      }
      logger.error('Failed to fetch AA models', { error: (error as Error).message });
      return [];
    }
  }

  /**
   * Fetch models from OpenRouter
   */
  private async fetchORModels(): Promise<UnifiedModel[]> {
    try {
      const raw = await this.orClient.getModels();
      return raw.map(normalizeORModel);
    } catch (error) {
      logger.error('Failed to fetch OR models', { error: (error as Error).message });
      return [];
    }
  }

  /**
   * Find specific models by name or ID
   */
  private async findSpecificModels(names: string[]): Promise<UnifiedModel[]> {
    const allModels = await this.getAllModels();
    const results: UnifiedModel[] = [];

    for (const name of names) {
      const matches = idMapper.fuzzyMatch(name);
      for (const matchId of matches) {
        const model = allModels.find((m) => m.id === matchId);
        if (model && !results.includes(model)) {
          results.push(model);
        }
      }

      // Also try direct name matching
      const directMatch = allModels.find(
        (m) =>
          m.display_name.toLowerCase().includes(name.toLowerCase()) ||
          m.id.toLowerCase().includes(name.toLowerCase())
      );
      if (directMatch && !results.includes(directMatch)) {
        results.push(directMatch);
      }
    }

    return results;
  }

  /**
   * Fuzzy match a model ID
   */
  private fuzzyMatchModel(query: string, models: UnifiedModel[]): UnifiedModel | undefined {
    const normalized = query.toLowerCase().replace(/[-_\s]/g, '');

    for (const model of models) {
      const targets = [model.id, model.aa_id, model.display_name, model.slug]
        .filter(Boolean)
        .map((t) => t!.toLowerCase().replace(/[-_\s]/g, ''));

      if (targets.some((t) => t.includes(normalized) || normalized.includes(t))) {
        return model;
      }
    }

    return undefined;
  }
}
