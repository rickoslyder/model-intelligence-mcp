import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { consultModelDatabase } from '../../../src/tools/consult-model-database.js';
import { getModelPricing } from '../../../src/tools/get-model-pricing.js';
import { getModelCapabilities } from '../../../src/tools/get-model-capabilities.js';
import { getModelBenchmarks } from '../../../src/tools/get-model-benchmarks.js';
import { listModels } from '../../../src/tools/list-models.js';
import { compareModels } from '../../../src/tools/compare-models.js';
import { tools, toolHandlers } from '../../../src/tools/index.js';
import { ModelService } from '../../../src/services/model-service.js';
import { CacheManager } from '../../../src/cache/cache-manager.js';
import type { ArtificialAnalysisClient } from '../../../src/clients/artificial-analysis.js';
import type { OpenRouterClient } from '../../../src/clients/openrouter.js';
import { createMockAAClient, createMockORClient } from '../../fixtures/index.js';

describe('MCP Tools Characterization', () => {
  let modelService: ModelService;
  let cache: CacheManager;

  beforeEach(() => {
    const aaClient = createMockAAClient() as unknown as ArtificialAnalysisClient;
    const orClient = createMockORClient() as unknown as OpenRouterClient;
    cache = new CacheManager({ defaultTTL: 3600000 });
    modelService = new ModelService({ aaClient, orClient, cache });
  });

  afterEach(() => {
    cache.shutdown();
  });

  describe('tool registry', () => {
    it('registers all 6 expected MCP tools', () => {
      const names = tools.map((t) => t.name);
      expect(names).toEqual([
        'consult_model_database',
        'get_model_pricing',
        'get_model_capabilities',
        'get_model_benchmarks',
        'list_models',
        'compare_models',
      ]);
      for (const name of names) {
        expect(typeof toolHandlers[name]).toBe('function');
      }
    });
  });

  describe('consult_model_database', () => {
    it('returns merged AA + OR benchmark scores for coding query', async () => {
      const res = await consultModelDatabase(
        { query: 'best coding model', limit: 3 },
        { modelService, cache }
      );
      expect(res.recommendations).toHaveLength(3);
      expect(res.recommendations[0].model_id).toBe('anthropic/claude-3.5-sonnet');
      expect(res.recommendations[0].scores.coding_index).toBe(92);
      expect(res.recommendations[0].scores.intelligence_index).toBe(90);
    });
  });

  describe('get_model_pricing', () => {
    it('returns pricing in USD, EUR, GBP and lists not_found IDs', async () => {
      const usd = await getModelPricing(
        { model_ids: ['openai/gpt-4o', 'nonexistent/model'], currency: 'USD' },
        { modelService, cache }
      );
      expect(usd.currency).toBe('USD');
      expect(usd.pricing).toHaveLength(1);
      expect(usd.pricing[0].input_cost_per_million).toBe(2.5);
      expect(usd.pricing[0].output_cost_per_million).toBe(10);
      expect(usd.not_found).toEqual(['nonexistent/model']);

      const eur = await getModelPricing(
        { model_ids: ['openai/gpt-4o'], currency: 'EUR' },
        { modelService, cache }
      );
      expect(eur.pricing[0].input_cost_per_million).toBe(2.3);
      expect(eur.pricing[0].output_cost_per_million).toBe(9.2);

      const gbp = await getModelPricing(
        { model_ids: ['openai/gpt-4o'], currency: 'GBP' },
        { modelService, cache }
      );
      expect(gbp.pricing[0].output_cost_per_million).toBe(7.9);
    });

    it('rejects empty or >50 model_ids', async () => {
      await expect(
        getModelPricing({ model_ids: [] }, { modelService, cache })
      ).rejects.toThrow('At least one model_id is required');

      const tooMany = Array.from({ length: 51 }, (_, i) => `model-${i}`);
      await expect(
        getModelPricing({ model_ids: tooMany }, { modelService, cache })
      ).rejects.toThrow('Maximum 50 models per request');
    });
  });

  describe('get_model_capabilities', () => {
    it('returns capabilities and modalities for merged and OR-only models', async () => {
      const merged = await getModelCapabilities(
        { model_id: 'google/gemini-pro-1.5' },
        { modelService, cache }
      );
      expect(merged.source).toBe('merged');
      expect(merged.context_window.max_tokens).toBe(2000000);
      expect(merged.modalities.image_input).toBe(true);
      expect(merged.modalities.audio_input).toBe(true);
      expect(merged.features.function_calling).toBe(true);

      const orOnly = await getModelCapabilities(
        { model_id: 'deepseek/deepseek-chat' },
        { modelService, cache }
      );
      expect(orOnly.source).toBe('openrouter');
      expect(orOnly.modalities.image_input).toBe(false);
    });

    it('throws ValidationError on empty model_id and ModelNotFoundError on unknown model', async () => {
      await expect(
        getModelCapabilities({ model_id: '   ' }, { modelService, cache })
      ).rejects.toThrow('model_id is required');

      await expect(
        getModelCapabilities({ model_id: 'zzz-totally-unknown' }, { modelService, cache })
      ).rejects.toThrow('Model not found');
    });
  });

  describe('get_model_benchmarks', () => {
    it('returns full and selective benchmark metrics', async () => {
      const all = await getModelBenchmarks(
        { model_id: 'openai/gpt-4o' },
        { modelService, cache }
      );
      expect(all.indices.intelligence_index).toBe(87);
      expect(all.indices.coding_index).toBe(85);
      expect(all.indices.math_index).toBe(82);
      expect(all.speed_metrics.tokens_per_second).toBe(150);
      expect(all.speed_metrics.time_to_first_token_ms).toBe(180);

      const codingOnly = await getModelBenchmarks(
        { model_id: 'openai/gpt-4o', benchmarks: ['coding'] },
        { modelService, cache }
      );
      expect(codingOnly.indices.coding_index).toBe(85);
      expect(codingOnly.indices.intelligence_index).toBeUndefined();
      expect(codingOnly.speed_metrics.tokens_per_second).toBeUndefined();
    });

    it('returns empty indices for OR-only models', async () => {
      const orOnly = await getModelBenchmarks(
        { model_id: 'deepseek/deepseek-chat' },
        { modelService, cache }
      );
      expect(orOnly.indices).toEqual({});
      expect(orOnly.speed_metrics).toEqual({});
    });
  });

  describe('list_models', () => {
    it('filters by provider, capability, min_context, max_price and sorts', async () => {
      const openai = await listModels(
        { provider: 'openai', sort_by: 'price' },
        { modelService, cache }
      );
      expect(openai.total_count).toBe(2);
      expect(openai.models[0].model_id).toBe('openai/gpt-4o-mini');
      expect(openai.models[1].model_id).toBe('openai/gpt-4o');

      const vision = await listModels(
        { capability: 'vision', min_context: 200000 },
        { modelService, cache }
      );
      expect(vision.models.map((m) => m.model_id).sort()).toEqual([
        'anthropic/claude-3.5-sonnet',
        'google/gemini-pro-1.5',
      ]);

      const cheap = await listModels(
        { max_price: 1, sort_by: 'name' },
        { modelService, cache }
      );
      expect(cheap.models.every((m) => m.pricing.output <= 1)).toBe(true);
    });
  });

  describe('compare_models', () => {
    it('compares 2-5 models with winners and respects aspects filter', async () => {
      const full = await compareModels(
        { model_ids: ['openai/gpt-4o', 'anthropic/claude-3.5-sonnet'] },
        { modelService, cache }
      );
      expect(full.models).toHaveLength(2);
      const intelRow = full.comparison_table.find((r) => r.aspect === 'Intelligence Index');
      expect(intelRow?.winner).toBe('anthropic/claude-3.5-sonnet');
      const priceRow = full.comparison_table.find((r) => r.aspect === 'Output Price');
      expect(priceRow?.winner).toBe('openai/gpt-4o');
      expect(full.summary).toContain('Claude 3.5 Sonnet');

      const pricingOnly = await compareModels(
        { model_ids: ['openai/gpt-4o', 'anthropic/claude-3.5-sonnet'], aspects: ['pricing'] },
        { modelService, cache }
      );
      expect(pricingOnly.comparison_table.some((r) => r.aspect === 'Output Price')).toBe(true);
      expect(pricingOnly.comparison_table.some((r) => r.aspect === 'Intelligence Index')).toBe(false);
    });

    it('rejects fewer than 2 or more than 5 models', async () => {
      await expect(
        compareModels({ model_ids: ['openai/gpt-4o'] }, { modelService, cache })
      ).rejects.toThrow('At least 2 model_ids are required');

      await expect(
        compareModels(
          { model_ids: ['a', 'b', 'c', 'd', 'e', 'f'] },
          { modelService, cache }
        )
      ).rejects.toThrow('Maximum 5 models for comparison');
    });
  });
});
