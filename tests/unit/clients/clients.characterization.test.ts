import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BaseClient } from '../../../src/clients/base-client.js';
import { ArtificialAnalysisClient } from '../../../src/clients/artificial-analysis.js';
import { OpenRouterClient } from '../../../src/clients/openrouter.js';
import { APIError, RateLimitError } from '../../../src/utils/errors.js';
import { mockAAModels, mockORModels } from '../../fixtures/index.js';

class TestClient extends BaseClient {
  async request<T>(endpoint: string): Promise<T> {
    return this.fetchWithRetry<T>(endpoint);
  }
}

describe('HTTP Clients Characterization', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('BaseClient', () => {
    it('succeeds on 200 JSON response', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      const client = new TestClient({
        baseUrl: 'https://artificialanalysis.ai/api/v2',
        timeout: 5000,
        maxRetries: 2,
      });

      const res = await client.request<{ ok: boolean }>('/test');
      expect(res).toEqual({ ok: true });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it('does not retry non-429 4xx errors', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response('Not Found', { status: 404, statusText: 'Not Found' })
      );

      const client = new TestClient({
        baseUrl: 'https://artificialanalysis.ai/api/v2',
        timeout: 5000,
        maxRetries: 3,
      });

      await expect(client.request('/missing')).rejects.toThrow(APIError);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it('retries 5xx errors and succeeds when upstream recovers', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ recovered: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      globalThis.fetch = fetchMock;

      const client = new TestClient({
        baseUrl: 'https://artificialanalysis.ai/api/v2',
        timeout: 5000,
        maxRetries: 2,
      });

      const promise = client.request<{ recovered: boolean }>('/flaky');
      await vi.runAllTimersAsync();
      const res = await promise;
      expect(res).toEqual({ recovered: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('ArtificialAnalysisClient', () => {
    it('fetches models with x-api-key header and enforces rate limit', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: 200, data: mockAAModels }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      globalThis.fetch = fetchMock;

      const client = new ArtificialAnalysisClient({
        apiKey: 'secret-aa-test-key',
        baseUrl: 'https://artificialanalysis.ai/api/v2',
        timeout: 5000,
        maxRetries: 0,
        rateLimitConfig: { maxRequests: 1, windowMs: 60000 },
      });

      const models = await client.getModels();
      expect(models).toHaveLength(mockAAModels.length);
      expect(client.canMakeRequest()).toBe(false);
      await expect(client.getModels()).rejects.toThrow(RateLimitError);
    });
  });

  describe('OpenRouterClient', () => {
    it('caches models internally and serves stale cache on upstream error', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ data: mockORModels }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(new Response('Server Error', { status: 500, statusText: 'Error' }));
      globalThis.fetch = fetchMock;

      const client = new OpenRouterClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 0,
      });

      const first = await client.getModels();
      expect(first).toHaveLength(mockORModels.length);
      expect(client.isCacheValid()).toBe(true);

      // Cached hit without second fetch
      const second = await client.getModels();
      expect(second).toHaveLength(mockORModels.length);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Force refresh fails -> serves stale cache
      const stale = await client.getModels(true);
      expect(stale).toHaveLength(mockORModels.length);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Search & provider helpers
      expect((await client.searchModels('claude')).length).toBeGreaterThan(0);
      expect((await client.getModelsByProvider('openai')).length).toBe(2);
      expect((await client.getModel('openai/gpt-4o'))?.id).toBe('openai/gpt-4o');

      client.clearCache();
      expect(client.isCacheValid()).toBe(false);
    });
  });
});
