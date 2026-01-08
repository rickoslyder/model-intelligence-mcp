/**
 * Cache entry wrapper with TTL tracking
 */
export interface CacheEntry<T> {
  data: T;
  created_at: number;                  // Unix timestamp ms
  expires_at: number;                  // Unix timestamp ms
  source: 'artificial_analysis' | 'openrouter' | 'merged';
  etag?: string;                       // For conditional requests
}

/**
 * Cache system metadata for monitoring
 */
export interface CacheMetadata {
  last_full_refresh: number;           // Unix timestamp ms
  aa_requests_today: number;
  aa_requests_reset_at: number;        // Unix timestamp ms (midnight UTC)
  total_models: number;
  cache_hits: number;
  cache_misses: number;
}

/**
 * Configuration for cache manager
 */
export interface CacheConfig {
  defaultTTL: number;                  // milliseconds
  persistPath?: string;                // Optional file path for persistence
}

/**
 * TTL presets for different data types
 */
export const TTL = {
  MODELS: 4 * 60 * 60 * 1000,          // 4 hours
  MODEL_SINGLE: 1 * 60 * 60 * 1000,    // 1 hour
  PRICING: 2 * 60 * 60 * 1000,         // 2 hours
  BENCHMARKS: 6 * 60 * 60 * 1000,      // 6 hours (changes less frequently)
} as const;
