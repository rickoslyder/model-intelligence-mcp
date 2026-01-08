import type { UnifiedModel, RankedModel } from '../types/unified-model.js';
import type { ParsedQuery, SortField } from '../types/tool-schemas.js';

/**
 * Model scoring and ranking engine
 * Computes relevance scores based on parsed query intent
 */
export class RankingEngine {
  // Weight factors for different scoring dimensions
  private readonly weights = {
    intelligence: 0.3,
    coding: 0.25,
    math: 0.15,
    price: 0.15,
    speed: 0.1,
    context: 0.05,
  };

  /**
   * Rank models based on parsed query
   */
  rank(models: UnifiedModel[], query: ParsedQuery): RankedModel[] {
    // Score each model
    const scored = models.map((model) => ({
      model,
      score: this.computeScore(model, query),
    }));

    // Sort by score (descending) or primary sort field
    scored.sort((a, b) => {
      if (query.sortBy === 'price') {
        const priceA = a.model.pricing.output;
        const priceB = b.model.pricing.output;
        return query.sortOrder === 'asc' ? priceA - priceB : priceB - priceA;
      }
      return b.score - a.score;
    });

    // Convert to RankedModel
    return scored.map((item, index) => ({
      ...item.model,
      rank: index + 1,
      score: item.score,
      reasoning: this.explainRanking(item.model, query, item.score),
    }));
  }

  /**
   * Compute relevance score for a model
   */
  computeScore(model: UnifiedModel, query: ParsedQuery): number {
    let score = 0;

    // Base score from intelligence index
    const intelligenceScore = this.normalizeIndex(model.benchmarks?.intelligence_index);
    score += intelligenceScore * this.weights.intelligence;

    // Adjust for query intent/sort preference
    switch (query.sortBy) {
      case 'coding':
        score += this.normalizeIndex(model.benchmarks?.coding_index) * 0.5;
        break;
      case 'math':
        score += this.normalizeIndex(model.benchmarks?.math_index) * 0.5;
        break;
      case 'speed':
        score += this.normalizeSpeed(model.speed?.tokens_per_second) * 0.5;
        break;
      case 'context':
        score += this.normalizeContext(model.context_window) * 0.5;
        break;
      case 'price':
        // For price sorting, lower is better
        score += this.normalizePriceInverse(model.pricing.output) * 0.5;
        break;
      default:
        // Intelligence is already weighted above
        break;
    }

    // Bonus for matching capabilities
    if (query.filters.requiredCapabilities?.length) {
      let capabilityMatches = 0;
      for (const cap of query.filters.requiredCapabilities) {
        if (model.capabilities[cap]) {
          capabilityMatches++;
        }
      }
      const capabilityRatio = capabilityMatches / query.filters.requiredCapabilities.length;
      score += capabilityRatio * 10;
    }

    // Bonus for merged data (more complete information)
    if (model.sources.artificial_analysis && model.sources.openrouter) {
      score += 2;
    }

    // Slight penalty for deprecated models
    if (model.is_deprecated) {
      score -= 20;
    }

    return Math.round(score * 100) / 100;
  }

  /**
   * Generate human-readable explanation for ranking
   */
  explainRanking(model: UnifiedModel, query: ParsedQuery, score: number): string {
    const reasons: string[] = [];

    // Intelligence/capability reason
    if (model.benchmarks?.intelligence_index) {
      reasons.push(`Intelligence Index: ${model.benchmarks.intelligence_index}`);
    }

    // Sort-specific reason
    switch (query.sortBy) {
      case 'coding':
        if (model.benchmarks?.coding_index) {
          reasons.push(`Coding Index: ${model.benchmarks.coding_index}`);
        }
        break;
      case 'math':
        if (model.benchmarks?.math_index) {
          reasons.push(`Math Index: ${model.benchmarks.math_index}`);
        }
        break;
      case 'speed':
        if (model.speed?.tokens_per_second) {
          reasons.push(`Speed: ${model.speed.tokens_per_second} tokens/sec`);
        }
        break;
      case 'context':
        reasons.push(`Context: ${formatContextWindow(model.context_window)}`);
        break;
      case 'price':
        reasons.push(`Price: $${model.pricing.output}/1M tokens`);
        break;
    }

    // Price info (always useful)
    if (query.sortBy !== 'price') {
      reasons.push(`Output price: $${model.pricing.output}/1M tokens`);
    }

    // Capability matches
    if (query.filters.requiredCapabilities?.length) {
      const matched = query.filters.requiredCapabilities.filter(
        (cap) => model.capabilities[cap]
      );
      if (matched.length > 0) {
        reasons.push(`Has: ${matched.join(', ')}`);
      }
    }

    return reasons.join('. ');
  }

  /**
   * Normalize index value (0-100) to score contribution
   */
  private normalizeIndex(value: number | undefined): number {
    if (value === undefined) return 50; // Default for missing data
    return Math.min(100, Math.max(0, value));
  }

  /**
   * Normalize speed (tokens/sec) to score contribution
   */
  private normalizeSpeed(tokensPerSec: number | undefined): number {
    if (tokensPerSec === undefined) return 50;
    // Assume 500 tokens/sec is excellent
    return Math.min(100, (tokensPerSec / 500) * 100);
  }

  /**
   * Normalize context window to score contribution
   */
  private normalizeContext(contextWindow: number): number {
    // Logarithmic scale: 4K = 0, 200K = 100
    const minContext = 4000;
    const maxContext = 200000;
    const clamped = Math.max(minContext, Math.min(maxContext, contextWindow));
    const logMin = Math.log(minContext);
    const logMax = Math.log(maxContext);
    const logValue = Math.log(clamped);
    return ((logValue - logMin) / (logMax - logMin)) * 100;
  }

  /**
   * Normalize price inversely (lower is better)
   */
  private normalizePriceInverse(pricePerMillion: number): number {
    // $0 = 100, $100+ = 0
    if (pricePerMillion <= 0) return 100;
    if (pricePerMillion >= 100) return 0;
    return Math.max(0, 100 - pricePerMillion);
  }
}

function formatContextWindow(tokens: number): string {
  if (tokens >= 1000000) {
    return `${(tokens / 1000000).toFixed(1)}M`;
  }
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(0)}K`;
  }
  return tokens.toString();
}

// Singleton instance
export const rankingEngine = new RankingEngine();
