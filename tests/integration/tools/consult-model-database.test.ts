import { describe, it, expect, beforeAll } from 'vitest';
import { consultModelDatabase } from '../../../src/tools/consult-model-database.js';
import { ModelService } from '../../../src/services/model-service.js';
import { CacheManager } from '../../../src/cache/cache-manager.js';
import type { ArtificialAnalysisClient } from '../../../src/clients/artificial-analysis.js';
import type { OpenRouterClient } from '../../../src/clients/openrouter.js';
import { createMockAAClient, createMockORClient } from '../../fixtures/index.js';

describe('consult_model_database tool', () => {
  let modelService: ModelService;
  let cache: CacheManager;

  beforeAll(() => {
    // Create mock clients
    const aaClient = createMockAAClient();
    const orClient = createMockORClient();

    cache = new CacheManager({ defaultTTL: 3600000 });
    modelService = new ModelService({
      aaClient: aaClient as unknown as ArtificialAnalysisClient,
      orClient: orClient as unknown as OpenRouterClient,
      cache,
    });
  });

  describe('price-based queries', () => {
    it('returns models under specified price', async () => {
      const result = await consultModelDatabase(
        { query: 'best model under $3', limit: 5 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      expect(result.recommendations.length).toBeGreaterThan(0);
      expect(result.query_interpretation).toContain('Max price: $3');
    });

    it('handles cheapest query', async () => {
      const result = await consultModelDatabase(
        { query: 'cheapest model', limit: 3 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      // Should be sorted by price
      expect(result.query_interpretation).toContain('price');
    });
  });

  describe('capability-based queries', () => {
    it('filters by vision capability', async () => {
      const result = await consultModelDatabase(
        { query: 'model with vision support', limit: 10 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      expect(result.query_interpretation).toContain('vision');
    });

    it('filters by function calling', async () => {
      const result = await consultModelDatabase(
        { query: 'model that supports tools', limit: 5 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      expect(result.query_interpretation).toContain('function_calling');
    });
  });

  describe('provider-based queries', () => {
    it('filters by OpenAI', async () => {
      const result = await consultModelDatabase(
        { query: 'best GPT model', limit: 5 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      expect(result.query_interpretation).toContain('openai');
    });

    it('filters by Anthropic', async () => {
      const result = await consultModelDatabase(
        { query: 'best Claude model', limit: 5 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      expect(result.query_interpretation).toContain('anthropic');
    });
  });

  describe('sort-based queries', () => {
    it('sorts by coding for coding queries', async () => {
      const result = await consultModelDatabase(
        { query: 'best coding model', limit: 5 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      expect(result.query_interpretation).toContain('coding');
    });

    it('sorts by speed for fast queries', async () => {
      const result = await consultModelDatabase(
        { query: 'fastest model', limit: 5 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      expect(result.query_interpretation).toContain('speed');
    });
  });

  describe('response format', () => {
    it('includes all required fields', async () => {
      const result = await consultModelDatabase(
        { query: 'best model', limit: 3 },
        { modelService, cache }
      );

      expect(result.recommendations).toBeDefined();
      expect(result.query_interpretation).toBeDefined();
      expect(result.data_freshness).toBeDefined();
      expect(result.total_models_evaluated).toBeDefined();
    });

    it('includes reasoning when requested', async () => {
      const result = await consultModelDatabase(
        { query: 'best model', limit: 1, include_reasoning: true },
        { modelService, cache }
      );

      expect(result.recommendations[0]?.reasoning).toBeDefined();
    });

    it('excludes reasoning when not requested', async () => {
      const result = await consultModelDatabase(
        { query: 'best model', limit: 1, include_reasoning: false },
        { modelService, cache }
      );

      expect(result.recommendations[0]?.reasoning).toBeUndefined();
    });

    it('includes pricing in recommendations', async () => {
      const result = await consultModelDatabase(
        { query: 'best model', limit: 1 },
        { modelService, cache }
      );

      const rec = result.recommendations[0];
      expect(rec?.pricing).toBeDefined();
      expect(rec?.pricing.input).toBeDefined();
      expect(rec?.pricing.output).toBeDefined();
    });

    it('includes benchmark scores when available', async () => {
      const result = await consultModelDatabase(
        { query: 'best model', limit: 1 },
        { modelService, cache }
      );

      const rec = result.recommendations[0];
      expect(rec?.scores).toBeDefined();
    });
  });

  describe('limit handling', () => {
    it('respects limit parameter', async () => {
      const result = await consultModelDatabase(
        { query: 'list all models', limit: 3 },
        { modelService, cache }
      );

      expect(result.recommendations.length).toBeLessThanOrEqual(3);
    });

    it('caps limit at 20', async () => {
      const result = await consultModelDatabase(
        { query: 'list all models', limit: 100 },
        { modelService, cache }
      );

      expect(result.recommendations.length).toBeLessThanOrEqual(20);
    });

    it('defaults limit to 5', async () => {
      const result = await consultModelDatabase(
        { query: 'best model' },
        { modelService, cache }
      );

      expect(result.recommendations.length).toBeLessThanOrEqual(5);
    });
  });

  describe('error handling', () => {
    it('throws on empty query', async () => {
      await expect(
        consultModelDatabase({ query: '' }, { modelService, cache })
      ).rejects.toThrow('Query is required');
    });

    it('throws on whitespace-only query', async () => {
      await expect(
        consultModelDatabase({ query: '   ' }, { modelService, cache })
      ).rejects.toThrow('Query is required');
    });
  });
});
