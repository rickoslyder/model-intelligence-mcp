import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { QueryParser } from '../../src/services/query-parser.js';
import { RankingEngine } from '../../src/services/ranking-engine.js';
import { ModelService } from '../../src/services/model-service.js';
import { CacheManager } from '../../src/cache/cache-manager.js';
import { dispatchToolCall } from '../../src/server.js';
import { compareModels } from '../../src/tools/compare-models.js';
import { RANKING_SORT_POLICY_TABLE, SORT_FIELDS } from '../../src/core/ranking-policy.js';
import { MCP_TOOL_DEFINITIONS, TOOL_POLICY_TABLE } from '../../src/core/tool-policy.js';
import type { ToolContext, UnifiedModel } from '../../src/types/index.js';
import type { ArtificialAnalysisClient } from '../../src/clients/artificial-analysis.js';
import type { OpenRouterClient } from '../../src/clients/openrouter.js';
import { createMockAAClient, createMockORClient } from '../fixtures/index.js';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeChaosModel(id: string, rand: () => number): UnifiedModel {
  const nastyNum = (normal: number): number => {
    const r = rand();
    if (r < 0.08) return Number.NaN;
    if (r < 0.14) return Number.POSITIVE_INFINITY;
    if (r < 0.2) return Number.NEGATIVE_INFINITY;
    if (r < 0.26) return -normal;
    return normal;
  };

  return {
    id,
    slug: id.replace('/', '-'),
    display_name: `Model ${id}`,
    provider: id.split('/')[0],
    provider_display_name: id.split('/')[0],
    pricing: {
      input: nastyNum(Math.round(rand() * 20 * 100) / 100),
      output: nastyNum(Math.round(rand() * 50 * 100) / 100),
      currency: 'USD',
    },
    context_window: nastyNum(Math.floor(rand() * 2_000_000)),
    max_output_tokens: 4096,
    capabilities: {
      vision: rand() < 0.5,
      function_calling: rand() < 0.5,
      json_mode: rand() < 0.5,
      streaming: true,
      system_prompts: true,
      logprobs: false,
      audio_input: rand() < 0.3,
      audio_output: false,
      image_output: false,
    },
    benchmarks:
      rand() < 0.8
        ? {
            intelligence_index: nastyNum(Math.round(rand() * 100)),
            coding_index: nastyNum(Math.round(rand() * 100)),
            math_index: nastyNum(Math.round(rand() * 100)),
          }
        : undefined,
    speed:
      rand() < 0.8
        ? {
            tokens_per_second: nastyNum(Math.round(rand() * 600)),
            ttft_ms: nastyNum(Math.round(rand() * 500)),
          }
        : undefined,
    is_deprecated: rand() < 0.15,
    sources: {
      artificial_analysis: rand() < 0.7,
      openrouter: rand() < 0.9,
    },
    last_updated: '2026-01-01T00:00:00.000Z',
  };
}

describe('QueryParser Fuzzing, Ranking Determinism & Hostile MCP Input Chaos', () => {
  describe('QueryParser ReDoS & fuzzing resilience', () => {
    it('handles 250 seeded random & adversarial ReDoS queries in bounded linear time', () => {
      const parser = new QueryParser();
      const rand = mulberry32(0xdeadbeef);
      const tokens = [
        'best',
        'cheapest',
        'fastest',
        'under',
        '$',
        '9999999999999',
        '1.23456',
        'less',
        'than',
        '   ',
        'gpt-4o-mini-2024',
        'claude-3.5-sonnet',
        'gemini-2.0-flash',
        'vision',
        'coding',
        'math',
        'per 1m',
        '/',
        '\t',
        '\n',
        'a'.repeat(50),
      ];

      // Explicit ReDoS-style huge adversarial inputs
      const adversarial = [
        'under' + ' '.repeat(50_000) + '$5',
        'less' + ' '.repeat(50_000) + 'than $10',
        'gpt-4o '.repeat(10_000),
        '1'.repeat(50_000) + '/1M',
        'max price ' + '0'.repeat(20_000) + '.99',
      ];

      const t0 = Date.now();

      for (const input of adversarial) {
        const parsed = parser.parse(input);
        expect(parsed.rawQuery.length).toBeLessThanOrEqual(1000);
        if (parsed.filters.maxPrice !== undefined) {
          expect(Number.isFinite(parsed.filters.maxPrice)).toBe(true);
          expect(parsed.filters.maxPrice).toBeGreaterThanOrEqual(0);
        }
      }

      for (let i = 0; i < 250; i++) {
        const len = 1 + Math.floor(rand() * 40);
        let q = '';
        for (let j = 0; j < len; j++) {
          q += tokens[Math.floor(rand() * tokens.length)] + ' ';
        }
        const parsed = parser.parse(q);
        expect(parsed.rawQuery.length).toBeLessThanOrEqual(1000);
        if (parsed.filters.maxPrice !== undefined) {
          expect(Number.isFinite(parsed.filters.maxPrice)).toBe(true);
        }
      }

      // Entire 255-query fuzz + 50KB adversarial batch must finish well under 500ms
      expect(Date.now() - t0).toBeLessThan(500);
    });
  });

  describe('RankingEngine determinism, finiteness & permutation invariance', () => {
    it('produces identical finite total ordering across random shuffles and NaN/Infinity models', () => {
      const engine = new RankingEngine();
      const rand = mulberry32(2026);

      for (let trial = 0; trial < 30; trial++) {
        const models = Array.from({ length: 12 }, (_, idx) =>
          makeChaosModel(`provider${idx % 3}/model-${idx}`, rand)
        );
        // Add intentional exact-tie duplicate scores with different IDs
        models.push({ ...models[0], id: 'aaa/tie-model' });
        models.push({ ...models[0], id: 'zzz/tie-model' });

        for (const sortBy of SORT_FIELDS) {
          const query = {
            intent: 'recommend' as const,
            filters: { requiredCapabilities: ['vision' as const] },
            specificModels: [],
            sortBy,
            sortOrder: sortBy === 'price' ? ('asc' as const) : ('desc' as const),
            rawQuery: `sort ${sortBy}`,
          };

          const baseline = engine.rank(models, query);

          // Every score is strictly finite and ranks are 1..N
          for (let i = 0; i < baseline.length; i++) {
            expect(Number.isFinite(baseline[i].score)).toBe(true);
            expect(baseline[i].rank).toBe(i + 1);
          }

          // Reversing or shuffling input MUST produce exact same order (strict determinism!)
          const reversed = engine.rank([...models].reverse(), query);
          expect(reversed.map((m) => m.id)).toEqual(baseline.map((m) => m.id));
          expect(reversed.map((m) => m.score)).toEqual(baseline.map((m) => m.score));

          const shuffled = [...models];
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
          }
          const fromShuffled = engine.rank(shuffled, query);
          expect(fromShuffled.map((m) => m.id)).toEqual(baseline.map((m) => m.id));
        }
      }
    });
  });

  describe('Hostile MCP tool dispatch inputs', () => {
    let cache: CacheManager;
    let modelService: ModelService;

    beforeEach(() => {
      cache = new CacheManager({ defaultTTL: 3600000 });
      modelService = new ModelService({
        aaClient: createMockAAClient() as unknown as ArtificialAnalysisClient,
        orClient: createMockORClient() as unknown as OpenRouterClient,
        cache,
      });
    });

    afterEach(() => {
      cache.shutdown();
    });

    it('rejects prototype keys as tool names and payload properties without polluting Object.prototype', async () => {
      for (const protoTool of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
        const res = await dispatchToolCall(protoTool, {}, { modelService, cache });
        expect(res.isError).toBe(true);
        const body = JSON.parse(res.content[0].text) as { error: { type: string } };
        expect(body.error.type).toBe('unknown_tool');
      }

      const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"query":"best model"}');
      const res = await dispatchToolCall('consult_model_database', protoPayload, {
        modelService,
        cache,
      });
      expect(res.isError).toBe(true);
      const body = JSON.parse(res.content[0].text) as { error: { type: string } };
      expect(body.error.type).toBe('validation_error');
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('rejects wrong types, NaN/Infinity, NUL bytes, and oversized inputs across all 6 tools', async () => {
      const hostileCalls: Array<[string, unknown]> = [
        ['consult_model_database', 'not-an-object'],
        ['consult_model_database', { query: 12345 }],
        ['consult_model_database', { query: 'ok', limit: Number.NaN }],
        ['consult_model_database', { query: 'ok', include_reasoning: 'yes' }],
        ['consult_model_database', { query: 'a'.repeat(1001) }],
        ['consult_model_database', { query: 'bad\0nul' }],
        ['get_model_pricing', { model_ids: 'openai/gpt-4o' }],
        ['get_model_pricing', { model_ids: [123] }],
        ['get_model_pricing', { model_ids: ['openai/gpt-4o'], currency: 'BTC' }],
        ['get_model_capabilities', { model_id: null }],
        ['get_model_capabilities', { model_id: 'x'.repeat(201) }],
        ['get_model_benchmarks', { model_id: 'openai/gpt-4o', benchmarks: ['invalid_bench'] }],
        ['list_models', { capability: '__proto__' }],
        ['list_models', { capability: 'constructor' }],
        ['list_models', { min_context: -1 }],
        ['list_models', { max_price: Number.POSITIVE_INFINITY }],
        ['list_models', { sort_by: 'drop table' }],
        ['compare_models', { model_ids: ['a', 'b'], aspects: ['bogus'] }],
        ['compare_models', { model_ids: ['a', 'b', 'c', 'd', 'e', 'f'] }],
      ];

      for (const [tool, payload] of hostileCalls) {
        const res = await dispatchToolCall(tool, payload, { modelService, cache });
        expect(res.isError).toBe(true);
        const body = JSON.parse(res.content[0].text) as { error: { type: string } };
        expect(body.error.type).toBe('validation_error');
      }
    });

    it('never leaks internal filesystem paths or raw messages on unexpected internal errors', async () => {
      const brokenService = {
        getAllModels: async () => {
          throw new Error('ENOENT: /home/testuser/private/db.sqlite secret=aa_leak_12345678');
        },
      } as unknown as ModelService;

      const res = await dispatchToolCall('list_models', {}, { modelService: brokenService, cache });
      expect(res.isError).toBe(true);
      const text = res.content[0].text;
      expect(text).not.toContain('/home/testuser/private');
      expect(text).not.toContain('aa_leak_12345678');
      const body = JSON.parse(text) as { error: { type: string } };
      expect(body.error.type).toBe('internal_error');
    });

    it('[Finding 13 & 16] wires readOnlyHint annotations, QueryParser defaultOrder, and ToolContext re-export', () => {
      const ctx: ToolContext = { modelService, cache };
      expect(ctx.modelService).toBe(modelService);

      for (const toolDef of MCP_TOOL_DEFINITIONS) {
        const policy = TOOL_POLICY_TABLE[toolDef.name];
        expect(toolDef.annotations.readOnlyHint).toBe(policy.readOnly);
        expect(toolDef.annotations.readOnlyHint).toBe(true);
      }

      const parser = new QueryParser();
      expect(parser.parse('cheapest model').sortOrder).toBe(
        RANKING_SORT_POLICY_TABLE.price.defaultOrder
      );
      expect(parser.parse('fastest model').sortOrder).toBe(
        RANKING_SORT_POLICY_TABLE.speed.defaultOrder
      );
      expect(parser.parse('best coding model').sortOrder).toBe(
        RANKING_SORT_POLICY_TABLE.coding.defaultOrder
      );
    });

    it('[Finding 15] rejects multi-megabyte whitespace-padded strings before trimming and prevents negative prices from winning compare_models', async () => {
      const t0 = Date.now();
      const hugePadded = ' '.repeat(2_000_000) + 'best coding model';
      const paddedRes = await dispatchToolCall(
        'consult_model_database',
        { query: hugePadded },
        { modelService, cache }
      );
      expect(Date.now() - t0).toBeLessThan(100);
      expect(paddedRes.isError).toBe(true);
      const parsed = JSON.parse(paddedRes.content[0].text) as { error: { type: string } };
      expect(parsed.error.type).toBe('validation_error');

      // Negative price model must NOT beat legitimate $0/1M model in compare_models
      const negPriceModel: UnifiedModel = {
        id: 'aaa/negative-price',
        slug: 'negative-price',
        display_name: 'Negative Price',
        provider: 'aaa',
        provider_display_name: 'AAA',
        pricing: { input: -5, output: -5, currency: 'USD' },
        context_window: 128000,
        max_output_tokens: 4096,
        capabilities: {
          vision: false,
          function_calling: false,
          json_mode: false,
          streaming: true,
          system_prompts: true,
          logprobs: false,
          audio_input: false,
          audio_output: false,
          image_output: false,
        },
        is_deprecated: false,
        sources: { artificial_analysis: false, openrouter: true },
        last_updated: '2026-01-01T00:00:00.000Z',
      };
      const freeModel: UnifiedModel = {
        ...negPriceModel,
        id: 'zzz/legit-free',
        slug: 'legit-free',
        display_name: 'Legit Free',
        provider: 'zzz',
        provider_display_name: 'ZZZ',
        pricing: { input: 0, output: 0, currency: 'USD' },
      };

      const customCache = new CacheManager({ defaultTTL: 60_000 });
      customCache.set('all_models', [negPriceModel, freeModel], 60_000, 'merged');
      const customService = new ModelService({
        aaClient: createMockAAClient() as unknown as ArtificialAnalysisClient,
        orClient: createMockORClient() as unknown as OpenRouterClient,
        cache: customCache,
      });

      const cmp = await compareModels(
        { model_ids: ['aaa/negative-price', 'zzz/legit-free'], aspects: ['pricing'] },
        { modelService: customService, cache: customCache }
      );
      const inputRow = cmp.comparison_table.find((r) => r.aspect === 'Input Price');
      const outputRow = cmp.comparison_table.find((r) => r.aspect === 'Output Price');
      expect(inputRow?.winner).toBe('zzz/legit-free');
      expect(outputRow?.winner).toBe('zzz/legit-free');
      customCache.shutdown();
    });
  });
});
