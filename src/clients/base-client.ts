import {
  HTTP_LIMITS,
  HTTP_POLICY_TABLE,
  classifyHttpStatus,
  computeRetryDelayMs,
  parseRetryAfterMs,
  validateOutboundUrl,
  type HttpOutcome,
} from '../core/http-policy.js';
import { redactSecrets, registerSecret } from '../core/redact.js';
import type { ValidationResult } from '../core/validators.js';
import { APIError, RateLimitError, getErrorMessage } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface BaseClientConfig {
  baseUrl: string;
  timeout: number;
  maxRetries: number;
  headers?: Record<string, string>;
  allowedHosts?: readonly string[];
  maxResponseBytes?: number;
  secretsToRedact?: readonly string[];
  sleep?: SleepFn;
  now?: () => number;
}

export interface FetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  timeout?: number;
  signal?: AbortSignal;
  onRetryAttempt?: () => void;
}

const defaultSleep: SleepFn = (ms, signal) => {
  if (signal?.aborted) {
    return Promise.reject(new APIError('Request aborted by caller', undefined, undefined, false));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new APIError('Request aborted by caller', undefined, undefined, false));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
};

/**
 * Hardened base HTTP client — sole production owner of `fetch()`.
 * Enforces HTTPS + SSRF guard + host allowlist, `redirect: 'manual'`,
 * `AbortSignal.timeout` + caller signal propagation, streaming byte caps,
 * canonical retryability/backoff policy, injectable sleeper, and secret redaction.
 */
export class BaseClient {
  protected readonly config: BaseClientConfig;
  private readonly allowedHosts?: readonly string[];
  private readonly maxResponseBytes: number;
  private readonly maxRetries: number;
  private readonly secrets: readonly string[];
  private readonly sleepFn: SleepFn;
  private readonly now: () => number;

  constructor(config: BaseClientConfig) {
    this.config = config;
    this.allowedHosts = config.allowedHosts;
    this.maxResponseBytes = Math.max(
      1024,
      Math.floor(config.maxResponseBytes ?? HTTP_LIMITS.maxResponseBytes)
    );
    this.maxRetries = Math.max(
      0,
      Math.min(HTTP_LIMITS.maxRetriesCap, Math.floor(config.maxRetries))
    );
    this.secrets = config.secretsToRedact ? [...config.secretsToRedact] : [];
    for (const secret of this.secrets) {
      registerSecret(secret);
    }
    this.sleepFn = config.sleep ?? defaultSleep;
    this.now = config.now ?? (() => Date.now());

    // Fail closed if baseUrl violates HTTPS / SSRF / host allowlist / query-free policy
    const validated = validateOutboundUrl(config.baseUrl, this.allowedHosts, {
      disallowQueryOrHash: true,
    });
    if (!validated.ok) {
      throw new APIError(`Invalid base URL: ${validated.reason ?? 'disallowed URL'}`);
    }
  }

  /**
   * Make a hardened HTTP JSON request with canonical retry policy and runtime validation.
   */
  protected async fetchValidated<T>(
    endpoint: string,
    validator: (raw: unknown) => ValidationResult<T>,
    options: FetchOptions = {}
  ): Promise<T> {
    const raw = await this.fetchJsonWithRetry(endpoint, options);
    const validated = validator(raw);
    if (!validated.ok) {
      throw new APIError(
        `Invalid upstream payload (${validated.field}): ${validated.message}`,
        undefined,
        undefined,
        false
      );
    }
    return validated.value;
  }

  /**
   * Make a hardened HTTP JSON request returning parsed `unknown` JSON.
   */
  protected async fetchWithRetry(
    endpoint: string,
    options: FetchOptions = {}
  ): Promise<unknown> {
    return this.fetchJsonWithRetry(endpoint, options);
  }

  private async fetchJsonWithRetry(
    endpoint: string,
    options: FetchOptions = {}
  ): Promise<unknown> {
    const fullUrl = `${this.config.baseUrl}${endpoint}`;
    const urlCheck = validateOutboundUrl(fullUrl, this.allowedHosts);
    if (!urlCheck.ok || !urlCheck.url) {
      throw new APIError(
        `Blocked outbound request: ${urlCheck.reason ?? 'invalid URL'}`,
        undefined,
        undefined,
        false
      );
    }

    const safeUrl = urlCheck.url.toString();
    const sanitizedLogUrl = redactSecrets(
      `${urlCheck.url.origin}${urlCheck.url.pathname}`,
      this.secrets
    );
    const timeout = this.clampTimeout(options.timeout ?? this.config.timeout);

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (options.signal?.aborted) {
        throw new APIError('Request aborted by caller', undefined, undefined, false);
      }

      if (attempt > 0 && options.onRetryAttempt) {
        options.onRetryAttempt();
      }

      try {
        const response = await this.executeSingleFetch(
          safeUrl,
          {
            method: options.method ?? 'GET',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              ...this.config.headers,
              ...options.headers,
            },
            body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          },
          timeout,
          options.signal
        );

        const outcome = classifyHttpStatus(response.status);
        const policy = HTTP_POLICY_TABLE[outcome];

        if (!policy.isSuccess) {
          await this.drainOrCancelBody(response);

          if (policy.isSecurityBlock) {
            throw new APIError(
              `Blocked upstream redirect: HTTP ${response.status}`,
              response.status,
              undefined,
              policy.retryable,
              outcome
            );
          }

          if (policy.retryable && attempt < this.maxRetries) {
            const retryAfterMs = parseRetryAfterMs(
              response.headers.get('retry-after'),
              this.now()
            );
            const delay = computeRetryDelayMs(attempt, policy.backoffKind, retryAfterMs);
            logger.debug('Retrying request', {
              url: sanitizedLogUrl,
              attempt: attempt + 1,
              status: response.status,
              outcome,
              delay,
            });
            await this.sleepWithAbort(delay, options.signal);
            continue;
          }

          throw new APIError(
            this.redact(`API error: ${response.status} ${response.statusText}`),
            response.status,
            undefined,
            policy.retryable,
            outcome
          );
        }

        const text = await this.readResponseTextWithCap(response);
        try {
          const parsed: unknown = JSON.parse(text);
          return parsed;
        } catch {
          throw new APIError(
            'Upstream returned invalid JSON payload',
            response.status,
            undefined,
            false,
            'invalid_payload'
          );
        }
      } catch (error) {
        if (error instanceof RateLimitError) {
          throw error;
        }
        const normalized = this.normalizeCaughtError(error, timeout, options.signal);
        lastError = normalized.error;
        const policy = HTTP_POLICY_TABLE[normalized.outcome];

        if (
          policy.isSecurityBlock ||
          !policy.retryable ||
          attempt >= this.maxRetries ||
          options.signal?.aborted
        ) {
          throw normalized.error;
        }

        const delay = computeRetryDelayMs(attempt, policy.backoffKind);
        logger.debug('Retrying request after error', {
          url: sanitizedLogUrl,
          attempt: attempt + 1,
          outcome: normalized.outcome,
          error: this.redact(getErrorMessage(normalized.error)),
          delay,
        });
        await this.sleepWithAbort(delay, options.signal);
      }
    }

    throw lastError ?? new APIError('Request failed after retries');
  }

  private async executeSingleFetch(
    url: string,
    init: RequestInit,
    timeout: number,
    callerSignal?: AbortSignal
  ): Promise<Response> {
    const timeoutSignal = AbortSignal.timeout(timeout);
    const signal = callerSignal
      ? AbortSignal.any([timeoutSignal, callerSignal])
      : timeoutSignal;

    return fetch(url, {
      ...init,
      redirect: 'manual',
      signal,
    });
  }

  private async sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new APIError('Request aborted by caller', undefined, undefined, false);
    }
    if (!signal) {
      await this.sleepFn(ms);
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        reject(new APIError('Request aborted by caller', undefined, undefined, false));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      this.sleepFn(ms, signal).then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        }
      );
    });
  }

  private async readResponseTextWithCap(response: Response): Promise<string> {
    const oversizedPolicy = HTTP_POLICY_TABLE.response_too_large;
    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
      const declaredLength = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredLength) && declaredLength > this.maxResponseBytes) {
        await this.drainOrCancelBody(response);
        throw new APIError(
          `Upstream response exceeds size limit (${this.maxResponseBytes} bytes)`,
          response.status,
          undefined,
          oversizedPolicy.retryable,
          oversizedPolicy.outcome
        );
      }
    }

    if (!response.body) {
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf-8') > this.maxResponseBytes) {
        throw new APIError(
          `Upstream response exceeds size limit (${this.maxResponseBytes} bytes)`,
          response.status,
          undefined,
          oversizedPolicy.retryable,
          oversizedPolicy.outcome
        );
      }
      return text;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > this.maxResponseBytes) {
            await reader.cancel().catch(() => undefined);
            throw new APIError(
              `Upstream response exceeds size limit (${this.maxResponseBytes} bytes)`,
              response.status,
              undefined,
              oversizedPolicy.retryable,
              oversizedPolicy.outcome
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    return Buffer.concat(chunks, totalBytes).toString('utf-8');
  }

  private async drainOrCancelBody(response: Response): Promise<void> {
    try {
      if (response.body && !response.bodyUsed) {
        await response.body.cancel();
      }
    } catch {
      // Best-effort cancellation
    }
  }

  private normalizeCaughtError(
    error: unknown,
    timeout: number,
    callerSignal?: AbortSignal
  ): { error: APIError; outcome: HttpOutcome } {
    if (error instanceof APIError) {
      if (error.outcome !== undefined) {
        return { error, outcome: error.outcome };
      }
      if (error.retryable === false) {
        const outcome: HttpOutcome =
          error.statusCode !== undefined ? classifyHttpStatus(error.statusCode) : 'invalid_payload';
        return { error, outcome };
      }
      if (error.statusCode !== undefined) {
        return { error, outcome: classifyHttpStatus(error.statusCode) };
      }
      return { error, outcome: 'network_error' };
    }

    if (callerSignal?.aborted) {
      return {
        error: new APIError('Request aborted by caller', undefined, undefined, false),
        outcome: 'client_4xx',
      };
    }

    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      return {
        error: new APIError(`Request timed out after ${timeout}ms`, undefined, undefined, true),
        outcome: 'timeout',
      };
    }

    const msg = this.redact(getErrorMessage(error));
    return {
      error: new APIError(`Network error: ${msg}`, undefined, undefined, true),
      outcome: 'network_error',
    };
  }

  private clampTimeout(timeout: number): number {
    if (!Number.isFinite(timeout)) {
      return 10000;
    }
    return Math.max(
      HTTP_LIMITS.minTimeoutMs,
      Math.min(HTTP_LIMITS.maxTimeoutMs, Math.floor(timeout))
    );
  }

  private redact(text: string): string {
    return redactSecrets(text, this.secrets);
  }
}
