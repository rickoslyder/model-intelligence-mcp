import { DEFAULTS } from './defaults.js';
import { HTTP_LIMITS, validateOutboundUrl } from '../core/http-policy.js';
import { registerSecret } from '../core/redact.js';
import { ConfigurationError } from '../utils/errors.js';

export interface Config {
  artificialAnalysis: {
    apiKey: string;
    baseUrl: string;
    allowedHosts?: readonly string[];
  };
  openRouter: {
    apiKey?: string; // Optional - /models is public
    baseUrl: string;
    allowedHosts?: readonly string[];
  };
  cache: {
    defaultTTL: number; // milliseconds
    persistPath?: string; // Optional file path for persistence
  };
  http: {
    timeout: number;
    maxRetries: number;
  };
  rateLimit: {
    maxRequests: number;
    windowMs: number;
    warningThreshold: number;
  };
  prefetchOnStartup: boolean;
}

const MIN_CACHE_TTL_MS = 1000;
const MAX_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function parseBoundedIntEnv(
  key: string,
  defaultValue: number,
  min: number,
  max: number
): number {
  const value = process.env[key];
  if (!value) return defaultValue;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.max(min, Math.min(max, parsed));
}

function parseBoolEnv(key: string, defaultValue: boolean): boolean {
  const value = process.env[key];
  if (!value) return defaultValue;
  return value.toLowerCase() !== 'false';
}

function resolveValidatedBaseUrl(
  envKey: string,
  defaultUrl: string
): { baseUrl: string; allowedHosts: readonly string[] } {
  const raw = (process.env[envKey] ?? '').trim() || defaultUrl;
  const check = validateOutboundUrl(raw);
  if (!check.ok || !check.url) {
    throw new ConfigurationError(
      `Invalid ${envKey}: ${check.reason ?? 'disallowed outbound URL'}`
    );
  }
  return {
    baseUrl: raw.replace(/\/+$/, ''),
    allowedHosts: [check.url.hostname.toLowerCase()],
  };
}

/**
 * Load and validate configuration from environment variables.
 */
export function loadConfig(): Config {
  const aaApiKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY?.trim();
  if (!aaApiKey) {
    throw new ConfigurationError(
      'ARTIFICIAL_ANALYSIS_API_KEY environment variable is required. ' +
        'Get your API key from https://artificialanalysis.ai'
    );
  }
  registerSecret(aaApiKey);

  const orApiKey = process.env.OPENROUTER_API_KEY?.trim() || undefined;
  if (orApiKey) {
    registerSecret(orApiKey);
  }

  const aaEndpoint = resolveValidatedBaseUrl('AA_BASE_URL', DEFAULTS.apis.artificialAnalysis);
  const orEndpoint = resolveValidatedBaseUrl('OR_BASE_URL', DEFAULTS.apis.openRouter);

  const persistPathRaw = process.env.CACHE_PERSIST_PATH?.trim() || undefined;
  if (persistPathRaw && persistPathRaw.includes('\0')) {
    throw new ConfigurationError('CACHE_PERSIST_PATH must not contain NUL bytes');
  }

  return {
    artificialAnalysis: {
      apiKey: aaApiKey,
      baseUrl: aaEndpoint.baseUrl,
      allowedHosts: aaEndpoint.allowedHosts,
    },
    openRouter: {
      apiKey: orApiKey,
      baseUrl: orEndpoint.baseUrl,
      allowedHosts: orEndpoint.allowedHosts,
    },
    cache: {
      defaultTTL: parseBoundedIntEnv(
        'CACHE_TTL_MS',
        DEFAULTS.cache.ttlMs,
        MIN_CACHE_TTL_MS,
        MAX_CACHE_TTL_MS
      ),
      persistPath: persistPathRaw,
    },
    http: {
      timeout: parseBoundedIntEnv(
        'HTTP_TIMEOUT_MS',
        DEFAULTS.http.timeoutMs,
        HTTP_LIMITS.minTimeoutMs,
        HTTP_LIMITS.maxTimeoutMs
      ),
      maxRetries: DEFAULTS.http.maxRetries,
    },
    rateLimit: {
      maxRequests: DEFAULTS.rateLimits.aa.maxRequests,
      windowMs: DEFAULTS.rateLimits.aa.windowMs,
      warningThreshold: DEFAULTS.rateLimits.aa.warningThreshold,
    },
    prefetchOnStartup: parseBoolEnv('PREFETCH_ON_STARTUP', DEFAULTS.server.prefetchOnStartup),
  };
}

// Lazy-load config to allow tests to set env vars first
let _config: Config | null = null;

export function getConfig(): Config {
  if (!_config) {
    _config = loadConfig();
  }
  return _config;
}

export function resetConfig(): void {
  _config = null;
}

export { DEFAULTS };
