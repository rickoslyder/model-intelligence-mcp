import { describe, it, expect, afterEach, vi } from 'vitest';
import { BaseClient } from '../../src/clients/base-client.js';
import { ArtificialAnalysisClient } from '../../src/clients/artificial-analysis.js';
import { OpenRouterClient } from '../../src/clients/openrouter.js';
import { loadConfig, resetConfig } from '../../src/config/index.js';
import { createServer } from '../../src/server.js';
import { parseRetryAfterMs, validateOutboundUrl } from '../../src/core/http-policy.js';
import {
  clearRegisteredSecrets,
  redactFilePaths,
  redactSecrets,
  redactStructuredData,
  registerSecret,
  sanitizeExternalErrorMessage,
} from '../../src/core/redact.js';
import { APIError, ConfigurationError, RateLimitError, formatError } from '../../src/utils/errors.js';
import { RateLimiter } from '../../src/utils/rate-limiter.js';
import { mockAAModels, mockORModels } from '../fixtures/index.js';

class RawTestClient extends BaseClient {
  async call(endpoint: string, signal?: AbortSignal): Promise<unknown> {
    return this.fetchWithRetry(endpoint, { signal });
  }
}

describe('HTTP Security, SSRF, Byte-Cap, Redirect & Secret Redaction Chaos', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearRegisteredSecrets();
    vi.restoreAllMocks();
  });

  describe('SSRF & outbound URL guard', () => {
    const blockedUrls = [
      'http://artificialanalysis.ai/api/v2/data/llms/models',
      'file:///etc/passwd',
      'https://user:pass@openrouter.ai/api/v1/models',
      'https://localhost/api',
      'https://sub.localhost/api',
      'https://metadata.internal/latest',
      'https://127.0.0.1/api',
      'https://127.255.255.254/api',
      'https://10.0.0.1/api',
      'https://172.16.5.1/api',
      'https://192.168.1.10/api',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.0.1/api',
      'https://0.0.0.0/api',
      'https://[::1]/api',
      'https://[::ffff:127.0.0.1]/api',
      'https://[::ffff:7f00:1]/api',
      'https://[::ffff:8.8.8.8]/api',
      'https://[fe80::1]/api',
      'https://[fc00::1]/api',
      'https://2130706433/api',
      'https://0x7f000001/api',
      'https://localhost../api',
      'https://sub.localhost../api',
      'https://artificialanalysis.ai./api/v2',
      'https://artificialanalysis.ai../api/v2',
      'https://artificialanalysis.ai:8443/api/v2',
      'https://openrouter.ai:80/api/v1',
      'https://198.51.100.1/api',
      'https://203.0.113.1/api',
      'https://192.88.99.1/api',
      'https://artificialanalysis.ai/api/v2?leak=1',
      'https://openrouter.ai/api/v1#frag',
    ];

    it.each(blockedUrls)('blocks unsafe outbound URL: %s', (url) => {
      const check = validateOutboundUrl(url, undefined, { disallowQueryOrHash: true });
      expect(check.ok).toBe(false);
      expect(
        () =>
          new RawTestClient({
            baseUrl: url,
            timeout: 1000,
            maxRetries: 0,
            sleep: async () => undefined,
          })
      ).toThrow(APIError);
    });

    it('enforces explicit host allowlist and default HTTPS port (:443 allowed, :8443 blocked)', () => {
      expect(
        validateOutboundUrl('https://evil.example.com/api', ['artificialanalysis.ai']).ok
      ).toBe(false);
      expect(
        validateOutboundUrl('https://artificialanalysis.ai:8443/api/v2', ['artificialanalysis.ai'])
          .ok
      ).toBe(false);
      expect(
        validateOutboundUrl('https://artificialanalysis.ai:443/api/v2', ['artificialanalysis.ai'])
          .ok
      ).toBe(true);
      expect(
        validateOutboundUrl('https://artificialanalysis.ai/api/v2', ['artificialanalysis.ai']).ok
      ).toBe(true);
    });

    it('[Finding 6] loadConfig enforces DEFAULT_ALLOWED_HOSTS unless explicitly opted in and rejects query/hash', () => {
      const savedEnv = { ...process.env };
      try {
        resetConfig();
        process.env.ARTIFICIAL_ANALYSIS_API_KEY = 'aa_test_config_key_1234';
        delete process.env.AA_BASE_URL;
        delete process.env.OR_BASE_URL;
        delete process.env.ALLOWED_API_HOSTS;
        delete process.env.ALLOW_CUSTOM_API_HOSTS;

        // Default endpoints pass with pinned default hosts
        const cfg = loadConfig();
        expect(cfg.artificialAnalysis.allowedHosts).toEqual(['artificialanalysis.ai']);
        expect(cfg.openRouter.allowedHosts).toEqual(['openrouter.ai']);

        // Arbitrary host is rejected by default
        process.env.AA_BASE_URL = 'https://attacker.example.com/api/v2';
        expect(() => loadConfig()).toThrow(ConfigurationError);

        // Query string or hash on base URL is rejected even on allowlisted host
        process.env.AA_BASE_URL = 'https://artificialanalysis.ai/api/v2?leak=1';
        expect(() => loadConfig()).toThrow(ConfigurationError);
        process.env.AA_BASE_URL = 'https://artificialanalysis.ai/api/v2#hash';
        expect(() => loadConfig()).toThrow(ConfigurationError);

        // Explicit ALLOWED_API_HOSTS opt-in permits that specific public host
        process.env.AA_BASE_URL = 'https://proxy.example.com/api/v2';
        process.env.ALLOWED_API_HOSTS = 'proxy.example.com';
        const customCfg = loadConfig();
        expect(customCfg.artificialAnalysis.allowedHosts).toEqual(['proxy.example.com']);

        // Explicit ALLOW_CUSTOM_API_HOSTS=true permits public host but STILL blocks private/IPv6/ports
        delete process.env.ALLOWED_API_HOSTS;
        process.env.ALLOW_CUSTOM_API_HOSTS = 'true';
        expect(loadConfig().artificialAnalysis.allowedHosts).toEqual(['proxy.example.com']);

        process.env.AA_BASE_URL = 'https://[::ffff:8.8.8.8]/api';
        expect(() => loadConfig()).toThrow(ConfigurationError);
        process.env.AA_BASE_URL = 'https://proxy.example.com:8443/api';
        expect(() => loadConfig()).toThrow(ConfigurationError);
      } finally {
        process.env = savedEnv;
        resetConfig();
      }
    });
  });

  describe('Redirect blocking & manual redirect mode', () => {
    it.each([301, 302, 307, 308])(
      'blocks HTTP %i redirect without retrying or following',
      async (status) => {
        const fetchMock = vi.fn().mockResolvedValue(
          new Response(null, {
            status,
            headers: { location: 'https://attacker.example.com/steal' },
          })
        );
        globalThis.fetch = fetchMock;

        const client = new RawTestClient({
          baseUrl: 'https://artificialanalysis.ai/api/v2',
          timeout: 5000,
          maxRetries: 3,
          sleep: async () => undefined,
        });

        await expect(client.call('/data/llms/models')).rejects.toThrow('Blocked upstream redirect');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const init = fetchMock.mock.calls[0][1] as RequestInit;
        expect(init.redirect).toBe('manual');
      }
    );
  });

  describe('Response byte-cap enforcement', () => {
    it('rejects oversized response via content-length header immediately', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response('{"data":[]}', {
          status: 200,
          headers: { 'content-length': '99999999' },
        })
      );
      globalThis.fetch = fetchMock;

      const client = new RawTestClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 2,
        maxResponseBytes: 2048,
        sleep: async () => undefined,
      });

      await expect(client.call('/models')).rejects.toThrow('exceeds size limit');
      expect(fetchMock).toHaveBeenCalledTimes(1); // non-retryable security block
    });

    it('rejects streaming response exceeding maxResponseBytes without content-length', async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1500).fill(65));
          controller.enqueue(new Uint8Array(1500).fill(66));
          controller.close();
        },
      });
      const fetchMock = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));
      globalThis.fetch = fetchMock;

      const client = new RawTestClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 2,
        maxResponseBytes: 2048,
        sleep: async () => undefined,
      });

      await expect(client.call('/models')).rejects.toThrow('exceeds size limit');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('[Finding 13] tags oversized HTTP 200 response with outcome response_too_large (security block)', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response('x'.repeat(4096), {
          status: 200,
          headers: { 'content-length': '4096' },
        })
      );
      globalThis.fetch = fetchMock;

      const client = new RawTestClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 3,
        maxResponseBytes: 1024,
        sleep: async () => undefined,
      });

      let caught: unknown;
      try {
        await client.call('/models');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(APIError);
      expect((caught as APIError).outcome).toBe('response_too_large');
      expect((caught as APIError).retryable).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('Retries, Retry-After & caller AbortSignal', () => {
    it('retries 429 honoring Retry-After via injectable sleeper with 0 real wait', async () => {
      const delays: number[] = [];
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '7' } })
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
      globalThis.fetch = fetchMock;

      const client = new RawTestClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 2,
        sleep: async (ms) => {
          delays.push(ms);
        },
      });

      expect(await client.call('/models')).toEqual({ ok: 1 });
      expect(delays).toEqual([7000]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('aborts immediately when caller AbortSignal is aborted without retrying', async () => {
      const ac = new AbortController();
      ac.abort();
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock;

      const client = new RawTestClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 3,
        sleep: async () => undefined,
      });

      await expect(client.call('/models', ac.signal)).rejects.toThrow('aborted');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('[Finding 8] parseRetryAfterMs rejects negative numbers and caps large delta-seconds cleanly', () => {
      const now = Date.UTC(2026, 0, 1, 0, 0, 0);
      expect(parseRetryAfterMs('-10', now)).toBeUndefined();
      expect(parseRetryAfterMs('-1', now)).toBeUndefined();
      expect(parseRetryAfterMs('not-a-date', now)).toBeUndefined();
      expect(parseRetryAfterMs('0', now)).toBe(0);
      expect(parseRetryAfterMs('7', now)).toBe(7000);
      expect(parseRetryAfterMs('1000000', now)).toBe(60_000);
      expect(parseRetryAfterMs('9999999999999999999', now)).toBe(60_000);
      expect(parseRetryAfterMs('Thu, 01 Jan 2026 00:00:15 GMT', now)).toBe(15_000);
    });

    it('[Finding 8] aborts immediately during Retry-After sleep when caller AbortSignal fires', async () => {
      vi.useFakeTimers();
      try {
        const fetchMock = vi
          .fn()
          .mockResolvedValueOnce(
            new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '30' } })
          )
          .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
        globalThis.fetch = fetchMock;

        const client = new RawTestClient({
          baseUrl: 'https://openrouter.ai/api/v1',
          timeout: 5000,
          maxRetries: 2,
          // Uses defaultSleep (real abort-aware timer under fake timers!)
        });

        const ac = new AbortController();
        const promise = client.call('/models', ac.signal);

        // Advance only 50ms into the 30s Retry-After wait, then abort
        await vi.advanceTimersByTimeAsync(50);
        ac.abort();

        await expect(promise).rejects.toThrow('Request aborted by caller');
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('[Findings 2 & 3] OpenRouterClient isolates caller AbortSignal, aborts upstream when all abort, and detaches inFlight on clearCache()', async () => {
      let resolveReq1!: (res: Response) => void;
      let capturedSignal1: AbortSignal | undefined;
      let resolvePre!: (res: Response) => void;
      let resolvePost!: (res: Response) => void;
      let capturedSignalAllAbort: AbortSignal | undefined;

      const fetchMock = vi
        .fn()
        .mockImplementationOnce((_url: string, init?: RequestInit) => {
          capturedSignal1 = init?.signal ?? undefined;
          return new Promise<Response>((resolve) => {
            resolveReq1 = resolve;
          });
        })
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolvePre = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolvePost = resolve;
            })
        )
        .mockImplementationOnce((_url: string, init?: RequestInit) => {
          capturedSignalAllAbort = init?.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        });
      globalThis.fetch = fetchMock;

      const or = new OpenRouterClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 0,
        sleep: async () => undefined,
      });

      // Finding 3a: Caller A aborts -> Caller A rejects immediately; innocent Caller B STILL succeeds
      const acA = new AbortController();
      const acB = new AbortController();
      const pA = or.getModels(false, acA.signal);
      const pB = or.getModels(false, acB.signal);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      acA.abort();
      await expect(pA).rejects.toThrow('Request aborted by caller');
      expect(capturedSignal1?.aborted).toBe(false);

      resolveReq1(new Response(JSON.stringify({ data: mockORModels }), { status: 200 }));
      const resB = await pB;
      expect(resB).toHaveLength(mockORModels.length);

      // Finding 2: clearCache() mid-flight detaches stale flight so post-invalidation caller starts fresh request
      or.clearCache();
      const pPre = or.getModels(false);
      or.clearCache();
      const pPost = or.getModels(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      resolvePre(new Response(JSON.stringify({ data: [mockORModels[0]] }), { status: 200 }));
      resolvePost(new Response(JSON.stringify({ data: mockORModels }), { status: 200 }));

      expect(await pPre).toHaveLength(1);
      expect(await pPost).toHaveLength(mockORModels.length);

      // Finding 3b: When ALL coalesced callers abort, the shared upstream request IS aborted
      or.clearCache();
      const ac1 = new AbortController();
      const ac2 = new AbortController();
      const q1 = or.getModels(false, ac1.signal);
      const q2 = or.getModels(false, ac2.signal);
      expect(fetchMock).toHaveBeenCalledTimes(4);

      ac1.abort();
      await expect(q1).rejects.toThrow('Request aborted by caller');
      expect(capturedSignalAllAbort?.aborted).toBe(false);

      ac2.abort();
      await expect(q2).rejects.toThrow('Request aborted by caller');
      expect(capturedSignalAllAbort?.aborted).toBe(true);
    });
  });

  describe('Malformed upstream payloads & NaN sanitization', () => {
    it('rejects non-JSON and wrong-envelope AA/OR payloads cleanly', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(new Response('<html>oops</html>', { status: 200 }));
      const aa = new ArtificialAnalysisClient({
        apiKey: 'aa_secret_token_99999',
        baseUrl: 'https://artificialanalysis.ai/api/v2',
        timeout: 5000,
        maxRetries: 0,
        sleep: async () => undefined,
      });
      await expect(aa.getModels()).rejects.toThrow('invalid JSON');

      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: 'not-an-array' }), { status: 200 })
      );
      const or = new OpenRouterClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 0,
        sleep: async () => undefined,
      });
      await expect(or.getModels()).rejects.toThrow('Invalid upstream payload');
    });

    it('filters corrupt items and sanitizes negative/NaN prices in OR payloads', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              null,
              42,
              { id: 'bad-no-name' },
              {
                id: 'openai/safe-model',
                name: 'Safe Model',
                context_length: -100,
                pricing: { prompt: '-5', completion: 'NaN' },
              },
            ],
          }),
          { status: 200 }
        )
      );

      const or = new OpenRouterClient({
        baseUrl: 'https://openrouter.ai/api/v1',
        timeout: 5000,
        maxRetries: 0,
        sleep: async () => undefined,
      });

      const models = await or.getModels();
      expect(models).toHaveLength(1);
      expect(models[0].id).toBe('openai/safe-model');
      expect(models[0].context_length).toBe(0);
    });

    it('getModel(slug) charges AA rate limiter once, not twice', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: 200, data: mockAAModels }), { status: 200 })
      );
      const aa = new ArtificialAnalysisClient({
        apiKey: 'aa_single_charge_key_1234',
        baseUrl: 'https://artificialanalysis.ai/api/v2',
        timeout: 5000,
        maxRetries: 0,
        rateLimitConfig: { maxRequests: 1, windowMs: 60_000 },
        sleep: async () => undefined,
      });

      const model = await aa.getModel('gpt-4o');
      expect(model?.slug).toBe('gpt-4o');
      expect(aa.getRateLimitStatus().usedToday).toBe(1);
    });

    it('[Finding 15] AA client charges rate limiter on retry attempts and RateLimiter hydrates initialUsedCount', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ status: 200, data: mockAAModels }), { status: 200 })
        );
      globalThis.fetch = fetchMock;

      // Quota of 1 with maxRetries: 2 -> initial attempt uses unit 1, retry throws RateLimitError!
      const tightAA = new ArtificialAnalysisClient({
        apiKey: 'aa_retry_budget_key_1234',
        baseUrl: 'https://artificialanalysis.ai/api/v2',
        timeout: 5000,
        maxRetries: 2,
        rateLimitConfig: { maxRequests: 1, windowMs: 60_000 },
        sleep: async () => undefined,
      });

      await expect(tightAA.getModels()).rejects.toThrow(RateLimitError);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Hydrated RateLimiter respects initialUsedCount across restart
      const limiter = new RateLimiter({
        maxRequests: 10,
        windowMs: 60_000,
        initialUsedCount: 9,
      });
      expect(limiter.getStatus().remaining).toBe(1);
      limiter.acquire();
      expect(() => limiter.acquire()).toThrow(RateLimitError);
    });
  });

  describe('Secret & path redaction under error paths', () => {
    it('[Finding 14] redacts JSON/quoted x-api-key, URL-encoded secrets, broader Unix paths, and Error objects', () => {
      const secretWithSymbols = ['aa_key', 'plus', 'slash'].join('+') + '=' + 'eq123';
      registerSecret(secretWithSymbols);
      const unregisteredFixture = ['myUnregistered', 'Fixture', '12345'].join('');

      expect(redactSecrets(`{"x-api-key":"${unregisteredFixture}"}`)).toBe(
        '{"x-api-key":"[REDACTED]"}'
      );
      expect(redactSecrets(`x-api-key="${unregisteredFixture}"`)).toBe('x-api-key="[REDACTED]"');
      expect(
        redactSecrets(`token=${encodeURIComponent(secretWithSymbols)}`)
      ).not.toContain(encodeURIComponent(secretWithSymbols));

      expect(redactFilePaths('Error at /app/src/index.ts')).toBe('Error at [PATH]');
      expect(redactFilePaths('Missing /mnt/vol/cache.json')).toBe('Missing [PATH]');
      expect(redactFilePaths('Open /data/models/cache.json')).toBe('Open [PATH]');
      expect(redactFilePaths('Read /workspace/project/file.ts')).toBe('Read [PATH]');
      // Legitimate API URL containing /data/ must NOT be mangled
      expect(redactFilePaths('https://artificialanalysis.ai/api/v2/data/llms/models')).toBe(
        'https://artificialanalysis.ai/api/v2/data/llms/models'
      );

      // Error serialization in redactStructuredData preserves redacted name/message/cause without stack
      const causeErr = new Error(`Cause with ${secretWithSymbols} at /app/secret.ts`);
      const topErr = new Error('Top failure x-api-key="unregistered99999"', { cause: causeErr });
      const serialized = redactStructuredData({ err: topErr }) as {
        err: { name: string; message: string; cause: { name: string; message: string }; stack?: string };
      };
      expect(serialized.err.name).toBe('Error');
      expect(serialized.err.message).not.toContain('unregistered99999');
      expect(serialized.err.cause.message).not.toContain(secretWithSymbols);
      expect(serialized.err.cause.message).not.toContain('/app/secret.ts');
      expect(serialized.err.stack).toBeUndefined();
    });

    it('[Finding 15] createServer aborts in-flight startup prefetch when server.close() is called', async () => {
      const savedEnv = { ...process.env };
      const capturedSignals: AbortSignal[] = [];

      try {
        resetConfig();
        process.env.ARTIFICIAL_ANALYSIS_API_KEY = 'aa_prefetch_abort_key_1234';
        process.env.PREFETCH_ON_STARTUP = 'true';
        delete process.env.AA_BASE_URL;
        delete process.env.OR_BASE_URL;
        delete process.env.CACHE_PERSIST_PATH;

        globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
          if (init?.signal) {
            capturedSignals.push(init.signal);
          }
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        });

        const server = await createServer();
        await Promise.resolve();
        expect(capturedSignals.length).toBeGreaterThan(0);
        expect(capturedSignals.every((s) => !s.aborted)).toBe(true);

        await server.close();
        expect(capturedSignals.every((s) => s.aborted)).toBe(true);
      } finally {
        process.env = savedEnv;
        resetConfig();
      }
    });
    it('redacts API keys and filesystem paths from thrown errors, formatError, and stderr logs', async () => {
      const aaSecret = 'aa_super_secret_live_key_987654';
      const orSecret = ['sk', 'or', 'v1', 'abcdef1234567890secret'].join('-');
      const stderrLines: string[] = [];
      vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        stderrLines.push(args.map(String).join(' '));
      });

      globalThis.fetch = vi
        .fn()
        .mockRejectedValue(
          new Error(
            `ECONNRESET x-api-key: ${aaSecret} Bearer ${orSecret} at /home/testuser/secret/file.ts`
          )
        );

      const aa = new ArtificialAnalysisClient({
        apiKey: aaSecret,
        baseUrl: 'https://artificialanalysis.ai/api/v2',
        timeout: 5000,
        maxRetries: 0,
        sleep: async () => undefined,
      });

      let caught: unknown;
      try {
        await aa.getModels();
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(APIError);
      const formatted = formatError(caught);
      const combined = JSON.stringify(formatted) + '\n' + stderrLines.join('\n');

      expect(combined).not.toContain(aaSecret);
      expect(combined).not.toContain(orSecret);
      expect(combined).not.toContain('/home/testuser/secret/file.ts');
      expect(redactSecrets(`?api_key=${aaSecret}`)).toContain('[REDACTED]');
      expect(sanitizeExternalErrorMessage('Error in /Users/alice/app.ts')).not.toContain(
        '/Users/alice/app.ts'
      );
    });
  });
});
