/**
 * Default configuration values
 */

export const DEFAULTS = {
  // Cache settings
  cache: {
    ttlMs: 4 * 60 * 60 * 1000,         // 4 hours
  },

  // HTTP settings
  http: {
    timeoutMs: 10000,                   // 10 seconds
    maxRetries: 3,
  },

  // API base URLs
  apis: {
    artificialAnalysis: 'https://artificialanalysis.ai/api/v2',
    openRouter: 'https://openrouter.ai/api/v1',
  },

  // Rate limits
  rateLimits: {
    aa: {
      maxRequests: 1000,                // per day
      windowMs: 24 * 60 * 60 * 1000,    // 24 hours
      warningThreshold: 900,            // warn at 90%
    },
  },

  // Server behavior
  server: {
    prefetchOnStartup: true,
  },
} as const;
