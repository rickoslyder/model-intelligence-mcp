import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ModelService } from '../../../src/services/model-service.js';
import { RankingEngine } from '../../../src/services/ranking-engine.js';
import { QueryParser } from '../../../src/services/query-parser.js';
import { CacheManager } from '../../../src/cache/cache-manager.js';
import { RateLimitError, ModelNotFoundError } from '../../../src/utils/errors.js';
import type { ArtificialAnalysisClient } from '../../../src/clients/artificial-analysis.js';
import type { OpenRouterClient } from '../../../src/clients/openrouter.js';
import { createMockAAClient, createMockORClient, mockAAModels } from '../../fixtures/index.js';

describe('ModelService & RankingEngine Characterization', () => {
  let aaMock: ReturnType<typeof createMockAAClient>;
  let orMock: ReturnType<typeof createMockORClient>;
  let cache: CacheManager;
  let service: ModelService;

  beforeEach(() => {
    aaMock = createMockAAClient();
    orMock = createMockORClient();
    cache = new CacheManager({ defaultTTL: 3600000 });
    service = new ModelService({
      aaClient: aaMock as unknown as ArtificialAnalysisClient,
      orClient: orMock as unknown as OpenRouterClient,
      cache,
    });
  });

  afterEach(() => {
    cache.shutdown();
  });

  it('merges AA and OR models without duplicates and caches result', async () => {
    const models = await service.getAllModels();
    expect(models).toHaveLength(6); // 5 merged + 1 OR-only (deepseek)
    const sonnet = models.find((m) => m.id === 'anthropic/claude-3.5-sonnet');
    expect(sonnet?.sources).toEqual({ artificial_analysis: true, openrouter: true });
    expect(sonnet?.benchmarks?.coding_index).toBe(92);
    expect(sonnet?.context_window).toBe(200000);

    // Second call hits cache
    await service.getAllModels();
    expect(aaMock.getModels).toHaveBeenCalledTimes(1);
    expect(orMock.getModels).toHaveBeenCalledTimes(1);

    // forceRefresh re-fetches
    await service.getAllModels(true);
    expect(aaMock.getModels).toHaveBeenCalledTimes(2);
    expect(orMock.getModels).toHaveBeenCalledTimes(2);
  });

  it('retains AA-only models not present in OpenRouter', async () => {
    orMock.getModels.mockResolvedValueOnce([]);
    const models = await service.getAllModels();
    expect(models).toHaveLength(mockAAModels.length);
    expect(models.every((m) => m.sources.artificial_analysis && !m.sources.openrouter)).toBe(true);
  });

  it('falls back to OpenRouter when AA fails or hits rate limit', async () => {
    aaMock.getModels.mockRejectedValueOnce(new RateLimitError('limit reached', 60));
    const models = await service.getAllModels();
    expect(models).toHaveLength(6);
    expect(models.every((m) => m.sources.openrouter)).toBe(true);
  });

  it('resolves getModel by canonical id, aa_id, case-insensitive id, and fuzzy query', async () => {
    const byId = await service.getModel('openai/gpt-4o');
    const byAA = await service.getModel('claude-3-5-sonnet');
    const byCase = await service.getModel('OPENAI/GPT-4O');
    const byFuzzy = await service.getModel('gemini-pro');
    const missing = await service.getModel('does-not-exist-xyz');

    expect(byId?.id).toBe('openai/gpt-4o');
    expect(byAA?.id).toBe('anthropic/claude-3.5-sonnet');
    expect(byCase?.id).toBe('openai/gpt-4o');
    expect(byFuzzy?.id).toBe('google/gemini-pro-1.5');
    expect(missing).toBeNull();
  });

  it('applies all ModelFilters in queryModels', async () => {
    const filtered = await service.queryModels({
      minPrice: 1,
      maxPrice: 12,
      minContext: 100000,
      maxContext: 2000000,
      providers: ['openai', 'google'],
      excludeProviders: ['google'],
      requiredCapabilities: ['vision', 'function_calling'],
    });
    expect(filtered.map((m) => m.id)).toEqual(['openai/gpt-4o']);
  });

  it('throws ModelNotFoundError when compareModels finds none', async () => {
    await expect(service.compareModels(['nope-1', 'nope-2'])).rejects.toThrow(ModelNotFoundError);
  });

  it('ranks models across intelligence, coding, math, speed, context, and price', async () => {
    const models = await service.getAllModels();
    const engine = new RankingEngine();
    const parser = new QueryParser();

    const byCoding = engine.rank(models, parser.parse('best coding model'));
    expect(byCoding[0].id).toBe('anthropic/claude-3.5-sonnet');
    expect(byCoding[0].reasoning).toContain('Coding Index: 92');

    const bySpeed = engine.rank(models, parser.parse('fastest model'));
    expect(bySpeed[0].id).toBe('openai/gpt-4o-mini');
    expect(bySpeed[0].reasoning).toContain('250 tokens/sec');

    const byContext = engine.rank(models, parser.parse('longest context model'));
    expect(byContext[0].reasoning).toContain('Context:');
    expect(['anthropic/claude-3.5-sonnet', 'google/gemini-pro-1.5']).toContain(byContext[0].id);

    const byPrice = engine.rank(models, parser.parse('cheapest model'));
    expect(byPrice[0].id).toBe('deepseek/deepseek-chat');
  });
});
