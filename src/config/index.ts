import { DEFAULTS } from './defaults.js';

export interface Config {
  artificialAnalysis: {
    apiKey: string;
    baseUrl: string;
  };
  openRouter: {
    apiKey?: string;                    // Optional - /models is public
    baseUrl: string;
  };
  cache: {
    defaultTTL: number;                 // milliseconds
    persistPath?: string;               // Optional file path for persistence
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

/**
 * Load and validate configuration from environment variables
 */
export function loadConfig(): Config {
  // Required: Artificial Analysis API key
  const aaApiKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
  if (!aaApiKey) {
    throw new Error(
      'ARTIFICIAL_ANALYSIS_API_KEY environment variable is required. ' +
      'Get your API key from https://artificialanalysis.ai'
    );
  }

  return {
    artificialAnalysis: {
      apiKey: aaApiKey,
      baseUrl: process.env.AA_BASE_URL || DEFAULTS.apis.artificialAnalysis,
    },
    openRouter: {
      apiKey: process.env.OPENROUTER_API_KEY,
      baseUrl: process.env.OR_BASE_URL || DEFAULTS.apis.openRouter,
    },
    cache: {
      defaultTTL: parseIntEnv('CACHE_TTL_MS', DEFAULTS.cache.ttlMs),
      persistPath: process.env.CACHE_PERSIST_PATH,
    },
    http: {
      timeout: parseIntEnv('HTTP_TIMEOUT_MS', DEFAULTS.http.timeoutMs),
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

function parseIntEnv(key: string, defaultValue: number): number {
  const value = process.env[key];
  if (!value) return defaultValue;
  const parsed = parseInt(value, 10);
  return isNaN(parsed) ? defaultValue : parsed;
}

function parseBoolEnv(key: string, defaultValue: boolean): boolean {
  const value = process.env[key];
  if (!value) return defaultValue;
  return value.toLowerCase() !== 'false';
}

// Lazy-load config to allow tests to set env vars first
let _config: Config | null = null;

export function getConfig(): Config {
  if (!_config) {
    _config = loadConfig();
  }
  return _config;
}

// For testing: reset config
export function resetConfig(): void {
  _config = null;
}

export { DEFAULTS };
