import { describe, it, expect, afterEach, vi } from 'vitest';
import { BaseClient } from '../../src/clients/base-client.js';
import { ArtificialAnalysisClient } from '../../src/clients/artificial-analysis.js';
import { OpenRouterClient } from '../../src/clients/openrouter.js';
import { validateOutboundUrl } from '../../src/core/http-policy.js';
import {
  clearRegisteredSecrets,
  redactSecrets,
  sanitizeExternalErrorMessage,
} from '../../src/core/redact.js';
import { APIError, formatError } from '../../src/utils/errors.js';
import { mockAAModels } from '../fixtures/index.js';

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
      'https://[fe80::1]/api',
      'https://[fc00::1]/api',
      'https://2130706433/api',
      'https://0x7f000001/api',
    ];

    it.each(blockedUrls)('blocks unsafe outbound URL: %s', (url) => {
      const check = validateOutboundUrl(url);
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

    it('enforces explicit host allowlist', () => {
      expect(
        validateOutboundUrl('https://evil.example.com/api', ['artificialanalysis.ai']).ok
      ).toBe(false);
      expect(
        validateOutboundUrl('https://artificialanalysis.ai/api/v2', ['artificialanalysis.ai']).ok
      ).toBe(true);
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
  });

  describe('Secret & path redaction under error paths', () => {
    it('redacts API keys and filesystem paths from thrown errors, formatError, and stderr logs', async () => {
      const aaSecret = 'aa_super_secret_live_key_987654';
      const orSecret = 'sk-or-v1-abcdef1234567890secret';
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
