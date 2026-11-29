import type { UnifiedModel, RankedModel } from '../types/unified-model.js';
import type { ParsedQuery, ModelFilters } from '../types/tool-schemas.js';
import { TTL } from '../types/cache.js';
import { CacheManager } from '../cache/cache-manager.js';
import { ArtificialAnalysisClient } from '../clients/artificial-analysis.js';
import { OpenRouterClient } from '../clients/openrouter.js';
import { compareStringsDeterministic } from '../core/ranking-policy.js';
import { normalizeAAModel, normalizeORModel, mergeModelData } from '../utils/normalizers.js';
import { idMapper } from '../utils/id-mapper.js';
import { APIError, ModelNotFoundError, RateLimitError, getErrorMessage } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { rankingEngine } from './ranking-engine.js';

export interface ModelServiceDeps {
  aaClient: ArtificialAnalysisClient;
  orClient: OpenRouterClient;
  cache: CacheManager;
}

interface SourceFetchOutcome {
  readonly ok: boolean;
  readonly fresh: boolean;
  readonly models: UnifiedModel[];
}

const ALL_MODELS_CACHE_KEY = 'all_models';
const AA_MODELS_CACHE_KEY = 'aa_models';
const OR_MODELS_CACHE_KEY = 'or_models';
const DEGRADED_MODELS_TTL_MS = 5 * 60 * 1000; // 5 minutes when merging stale/partial source data

/**
 * Central service for model data aggregation, single-flight caching, and deterministic querying.
 */
export class ModelService {
  private readonly aaClient: ArtificialAnalysisClient;
  private readonly orClient: OpenRouterClient;
  private readonly cache: CacheManager;

  constructor(deps: ModelServiceDeps) {
    this.aaClient = deps.aaClient;
    this.orClient = deps.orClient;
    this.cache = deps.cache;
  }

  /**
   * Get all models with full data.
   * Uses CacheManager single-flight coalescing + epoch guard + stale-on-error fallback.
   * Preserves stale AA/OR source data across partial transient outages with shorter degraded TTL.
   */
  async getAllModels(forceRefresh = false, signal?: AbortSignal): Promise<UnifiedModel[]> {
    let usedDegradedData = false;

    return this.cache.getOrRefresh<UnifiedModel[]>(
      ALL_MODELS_CACHE_KEY,
      async (sharedSignal) => {
        usedDegradedData = false;
        const [aaOutcome, orOutcome] = await Promise.all([
          this.fetchAAModels(sharedSignal),
          this.fetchORModels(sharedSignal),
        ]);

        if (sharedSignal?.aborted) {
          throw new APIError('Request aborted by caller', undefined, undefined, false);
        }

        // If BOTH upstream sources failed fresh fetch and we have stale merged data, fail so CacheManager serves stale
        if (!aaOutcome.fresh && !orOutcome.fresh) {
          if (this.cache.getStale<UnifiedModel[]>(ALL_MODELS_CACHE_KEY) !== null) {
            throw new APIError('All upstream model sources failed; falling back to stale cache');
          }
          if (!aaOutcome.ok && !orOutcome.ok) {
            return [];
          }
        }

        usedDegradedData = !aaOutcome.fresh || !orOutcome.fresh;

        const merged = this.mergeModelLists(aaOutcome.models, orOutcome.models);
        if (merged.length > 0 && (!usedDegradedData || this.cache.getMetadata().last_full_refresh === 0)) {
          this.cache.recordModelRefresh(merged.length);
        }

        logger.info('Merged model data', {
          aaCount: aaOutcome.models.length,
          orCount: orOutcome.models.length,
          mergedCount: merged.length,
          degraded: usedDegradedData,
        });

        return merged;
      },
      {
        ttl: TTL.MODELS,
        resolveTtl: () => (usedDegradedData ? DEGRADED_MODELS_TTL_MS : TTL.MODELS),
        source: 'merged',
        forceRefresh,
        allowStaleOnError: true,
        shouldCache: (models) => models.length > 0,
        signal,
      }
    );
  }

  /**
   * Get a single model by ID (resolves canonical IDs, AA IDs, aliases, and normalized fuzzy matches).
   */
  async getModel(id: string): Promise<UnifiedModel | null> {
    const trimmed = id.trim();
    if (!trimmed) {
      return null;
    }

    const cacheKey = `model:${trimmed.toLowerCase()}`;
    const cached = this.cache.get<UnifiedModel>(cacheKey);
    if (cached) {
      return cached;
    }

    const allModels = await this.getAllModels();
    const canonical = idMapper.getCanonicalId(trimmed);
    const lowerInput = trimmed.toLowerCase();
    const lowerCanonical = canonical.toLowerCase();

    // 1. Exact ID / canonical ID / AA ID / slug match
    let model = allModels.find(
      (m) =>
        m.id === trimmed ||
        m.id === canonical ||
        m.aa_id === trimmed ||
        m.slug === trimmed ||
        m.id.toLowerCase() === lowerInput ||
        m.id.toLowerCase() === lowerCanonical ||
        m.aa_id?.toLowerCase() === lowerInput ||
        m.slug.toLowerCase() === lowerInput
    );

    // 2. Normalized exact or fuzzy match
    if (!model) {
      model = this.fuzzyMatchModel(trimmed, allModels);
    }

    if (model) {
      this.cache.set(cacheKey, model, TTL.MODEL_SINGLE);
    }

    return model ?? null;
  }

  /**
   * Query models with filters.
   */
  async queryModels(filters: ModelFilters): Promise<UnifiedModel[]> {
    const allModels = await this.getAllModels();

    return allModels.filter((model) => {
      if (
        filters.maxPrice !== undefined &&
        (!Number.isFinite(model.pricing.output) ||
          model.pricing.output < 0 ||
          model.pricing.output > filters.maxPrice)
      ) {
        return false;
      }
      if (
        filters.minPrice !== undefined &&
        (!Number.isFinite(model.pricing.output) ||
          model.pricing.output < 0 ||
          model.pricing.output < filters.minPrice)
      ) {
        return false;
      }
      if (
        filters.minContext !== undefined &&
        (!Number.isFinite(model.context_window) ||
          model.context_window < 0 ||
          model.context_window < filters.minContext)
      ) {
        return false;
      }
      if (
        filters.maxContext !== undefined &&
        (!Number.isFinite(model.context_window) ||
          model.context_window < 0 ||
          model.context_window > filters.maxContext)
      ) {
        return false;
      }

      if (filters.providers?.length) {
        const modelProvider = model.provider.toLowerCase();
        if (!filters.providers.some((p) => modelProvider.includes(p.toLowerCase()))) {
          return false;
        }
      }

      if (filters.excludeProviders?.length) {
        const modelProvider = model.provider.toLowerCase();
        if (filters.excludeProviders.some((p) => modelProvider.includes(p.toLowerCase()))) {
          return false;
        }
      }

      if (filters.requiredCapabilities?.length) {
        for (const cap of filters.requiredCapabilities) {
          if (model.capabilities[cap] !== true) {
            return false;
          }
        }
      }

      return true;
    });
  }

  /**
   * Recommend models based on parsed query.
   */
  async recommend(query: ParsedQuery, limit: number): Promise<RankedModel[]> {
    let models: UnifiedModel[];

    if (query.specificModels.length > 0) {
      models = await this.findSpecificModels(query.specificModels);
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

    const ranked = rankingEngine.rank(models, query);
    return ranked.slice(0, limit);
  }

  /**
   * Compare specific models side by side.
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
      const suggestions = notFound.flatMap((id) => idMapper.fuzzyMatch(id).slice(0, 3));

      if (models.length === 0) {
        throw new ModelNotFoundError(notFound.join(', '), suggestions);
      }

      logger.warn('Some models not found for comparison', { notFound, suggestions });
    }

    return models;
  }

  private mergeModelLists(
    aaModels: readonly UnifiedModel[],
    orModels: readonly UnifiedModel[]
  ): UnifiedModel[] {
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

    const merged: UnifiedModel[] = [];
    const processedAAIds = new Set<string>();

    for (const [orId, orModel] of orMap) {
      const aaId = idMapper.orToAA(orId);
      let aaModel = aaId ? (aaLookup.get(aaId) ?? null) : null;

      if (!aaModel) {
        aaModel = aaLookup.get(orId) ?? null;
      }

      merged.push(mergeModelData(aaModel, orModel));

      if (aaModel) {
        processedAAIds.add(aaModel.id);
      }
    }

    for (const [aaCanonicalId, aaModel] of aaModelsById) {
      if (!processedAAIds.has(aaCanonicalId)) {
        merged.push(aaModel);
      }
    }

    // Deterministic canonical ordering for repeatable results regardless of upstream order
    merged.sort((a, b) => compareStringsDeterministic(a.id, b.id));
    return merged;
  }

  private async fetchAAModels(signal?: AbortSignal): Promise<SourceFetchOutcome> {
    try {
      const raw = await this.aaClient.getModels(signal);
      this.cache.recordAARequest();
      const normalized = raw.map(normalizeAAModel);
      if (normalized.length > 0) {
        this.cache.set(AA_MODELS_CACHE_KEY, normalized, TTL.MODELS, 'artificial_analysis');
      }
      return { ok: true, fresh: true, models: normalized };
    } catch (error) {
      if (signal?.aborted) {
        return { ok: false, fresh: false, models: [] };
      }

      const cached = this.cache.getStale<UnifiedModel[]>(AA_MODELS_CACHE_KEY);
      if (error instanceof RateLimitError) {
        logger.warn('AA rate limit hit, checking stale cached AA data');
      } else {
        logger.error('Failed to fetch AA models, checking stale cached AA data', {
          error: getErrorMessage(error),
        });
      }

      if (cached && cached.length > 0) {
        logger.warn('Serving stale cached AA models to preserve benchmark data', {
          count: cached.length,
        });
        return { ok: true, fresh: false, models: cached };
      }

      return { ok: false, fresh: false, models: [] };
    }
  }

  private async fetchORModels(signal?: AbortSignal): Promise<SourceFetchOutcome> {
    try {
      const raw = await this.orClient.getModels(false, signal);
      const normalized = raw.map(normalizeORModel);
      if (normalized.length > 0) {
        this.cache.set(OR_MODELS_CACHE_KEY, normalized, TTL.MODELS, 'openrouter');
      }
      return { ok: true, fresh: true, models: normalized };
    } catch (error) {
      if (signal?.aborted) {
        return { ok: false, fresh: false, models: [] };
      }

      logger.error('Failed to fetch OR models, checking stale cached OR data', {
        error: getErrorMessage(error),
      });
      const cached = this.cache.getStale<UnifiedModel[]>(OR_MODELS_CACHE_KEY);
      if (cached && cached.length > 0) {
        logger.warn('Serving stale cached OR models during transient outage', {
          count: cached.length,
        });
        return { ok: true, fresh: false, models: cached };
      }

      return { ok: false, fresh: false, models: [] };
    }
  }

  private async findSpecificModels(names: string[]): Promise<UnifiedModel[]> {
    const allModels = await this.getAllModels();
    const results: UnifiedModel[] = [];
    const seen = new Set<string>();

    for (const name of names) {
      const matches = idMapper.fuzzyMatch(name);
      for (const matchId of matches) {
        const model = allModels.find((m) => m.id === matchId);
        if (model && !seen.has(model.id)) {
          seen.add(model.id);
          results.push(model);
        }
      }

      const lowerName = name.toLowerCase();
      const directMatch = allModels.find(
        (m) =>
          m.display_name.toLowerCase().includes(lowerName) ||
          m.id.toLowerCase().includes(lowerName)
      );
      if (directMatch && !seen.has(directMatch.id)) {
        seen.add(directMatch.id);
        results.push(directMatch);
      }
    }

    return results;
  }

  private fuzzyMatchModel(query: string, models: readonly UnifiedModel[]): UnifiedModel | undefined {
    const normalized = query.slice(0, 200).toLowerCase().replace(/[-_\s]/g, '');
    if (normalized.length === 0) {
      return undefined;
    }

    // Pass 1: exact normalized match
    for (const model of models) {
      const targets = [model.id, model.aa_id, model.display_name, model.slug]
        .filter((t): t is string => typeof t === 'string' && t.length > 0)
        .map((t) => t.toLowerCase().replace(/[-_\s]/g, ''));

      if (targets.some((t) => t === normalized)) {
        return model;
      }
    }

    // Pass 2: target contains query (more specific than query contains target)
    for (const model of models) {
      const targets = [model.id, model.aa_id, model.display_name, model.slug]
        .filter((t): t is string => typeof t === 'string' && t.length > 0)
        .map((t) => t.toLowerCase().replace(/[-_\s]/g, ''));

      if (targets.some((t) => t.includes(normalized))) {
        return model;
      }
    }

    // Pass 3: query contains target (prefer longest target match to avoid gpt-4o shadowing gpt-4o-mini)
    let bestModel: UnifiedModel | undefined;
    let bestLen = 0;

    for (const model of models) {
      const targets = [model.id, model.aa_id, model.display_name, model.slug]
        .filter((t): t is string => typeof t === 'string' && t.length > 0)
        .map((t) => t.toLowerCase().replace(/[-_\s]/g, ''));

      for (const t of targets) {
        if (t.length > bestLen && normalized.includes(t)) {
          bestLen = t.length;
          bestModel = model;
        }
      }
    }

    return bestModel;
  }
}
