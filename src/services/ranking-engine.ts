import type { UnifiedModel, RankedModel } from '../types/unified-model.js';
import type { ParsedQuery } from '../types/tool-schemas.js';
import {
  RANKING_CONSTANTS,
  RANKING_SORT_POLICY_TABLE,
  compareStringsDeterministic,
  nonNegativeFinite,
  normalizeContextScore,
  normalizeIndexScore,
  normalizePriceInverseScore,
  normalizeSpeedScore,
} from '../core/ranking-policy.js';

/**
 * Deterministic model scoring and ranking engine.
 * Driven solely by canonical Layer-0 ranking weights & finite normalizers with total-order tie-breaking.
 */
export class RankingEngine {
  /**
   * Rank models deterministically based on parsed query.
   */
  rank(models: readonly UnifiedModel[], query: ParsedQuery): RankedModel[] {
    const policy = RANKING_SORT_POLICY_TABLE[query.sortBy];
    const scored = models.map((model) => ({
      model,
      score: this.computeScore(model, query),
    }));

    scored.sort((a, b) => {
      if (policy.usesDirectPriceOrder) {
        const priceA = nonNegativeFinite(a.model.pricing.output, Number.MAX_SAFE_INTEGER);
        const priceB = nonNegativeFinite(b.model.pricing.output, Number.MAX_SAFE_INTEGER);
        const priceDiff = query.sortOrder === 'asc' ? priceA - priceB : priceB - priceA;
        if (priceDiff !== 0) {
          return priceDiff;
        }
        const scoreTie = b.score - a.score;
        if (scoreTie !== 0) {
          return scoreTie;
        }
        return compareStringsDeterministic(a.model.id, b.model.id);
      }

      const scoreDiff = query.sortOrder === 'asc' ? a.score - b.score : b.score - a.score;
      if (scoreDiff !== 0) {
        return scoreDiff;
      }

      return compareStringsDeterministic(a.model.id, b.model.id);
    });

    return scored.map((item, index) => ({
      ...item.model,
      rank: index + 1,
      score: item.score,
      reasoning: this.explainRanking(item.model, query),
    }));
  }

  /**
   * Compute finite relevance score for a model using canonical basis-point weights.
   */
  computeScore(model: UnifiedModel, query: ParsedQuery): number {
    const policy = RANKING_SORT_POLICY_TABLE[query.sortBy];
    const denom = RANKING_CONSTANTS.bpsDenominator;
    const baseWeight = policy.baseIntelligenceBps / denom;
    const primaryWeight = policy.primaryDimensionBps / denom;

    const intelligenceScore = normalizeIndexScore(model.benchmarks?.intelligence_index);
    let score = intelligenceScore * baseWeight;

    let primaryMetric: number;
    switch (query.sortBy) {
      case 'coding':
        primaryMetric = normalizeIndexScore(model.benchmarks?.coding_index);
        break;
      case 'math':
        primaryMetric = normalizeIndexScore(model.benchmarks?.math_index);
        break;
      case 'speed':
        primaryMetric = normalizeSpeedScore(model.speed?.tokens_per_second);
        break;
      case 'context':
        primaryMetric = normalizeContextScore(model.context_window);
        break;
      case 'price':
        primaryMetric = normalizePriceInverseScore(model.pricing.output);
        break;
      case 'intelligence':
      default:
        primaryMetric = intelligenceScore;
        break;
    }

    score += primaryMetric * primaryWeight;

    if (query.filters.requiredCapabilities && query.filters.requiredCapabilities.length > 0) {
      let capabilityMatches = 0;
      for (const cap of query.filters.requiredCapabilities) {
        if (model.capabilities[cap] === true) {
          capabilityMatches++;
        }
      }
      const capabilityRatio = capabilityMatches / query.filters.requiredCapabilities.length;
      score += capabilityRatio * RANKING_CONSTANTS.capabilityBonusMax;
    }

    if (model.sources.artificial_analysis && model.sources.openrouter) {
      score += RANKING_CONSTANTS.mergedSourceBonus;
    }

    if (model.is_deprecated) {
      score -= RANKING_CONSTANTS.deprecatedPenalty;
    }

    const rounded = Math.round(score * 100) / 100;
    return Number.isFinite(rounded) ? rounded : 0;
  }

  /**
   * Generate human-readable explanation for ranking.
   */
  explainRanking(model: UnifiedModel, query: ParsedQuery): string {
    const reasons: string[] = [];

    if (model.benchmarks?.intelligence_index !== undefined) {
      reasons.push(`Intelligence Index: ${model.benchmarks.intelligence_index}`);
    }

    switch (query.sortBy) {
      case 'coding':
        if (model.benchmarks?.coding_index !== undefined) {
          reasons.push(`Coding Index: ${model.benchmarks.coding_index}`);
        }
        break;
      case 'math':
        if (model.benchmarks?.math_index !== undefined) {
          reasons.push(`Math Index: ${model.benchmarks.math_index}`);
        }
        break;
      case 'speed':
        if (model.speed?.tokens_per_second !== undefined) {
          reasons.push(`Speed: ${model.speed.tokens_per_second} tokens/sec`);
        }
        break;
      case 'context':
        reasons.push(`Context: ${formatContextWindow(model.context_window)}`);
        break;
      case 'price':
        reasons.push(`Price: $${nonNegativeFinite(model.pricing.output, 0)}/1M tokens`);
        break;
      default:
        break;
    }

    if (query.sortBy !== 'price') {
      reasons.push(`Output price: $${nonNegativeFinite(model.pricing.output, 0)}/1M tokens`);
    }

    if (query.filters.requiredCapabilities?.length) {
      const matched = query.filters.requiredCapabilities.filter(
        (cap) => model.capabilities[cap] === true
      );
      if (matched.length > 0) {
        reasons.push(`Has: ${matched.join(', ')}`);
      }
    }

    return reasons.join('. ');
  }
}

function formatContextWindow(tokens: number): string {
  const safe = nonNegativeFinite(tokens, 0);
  if (safe >= 1000000) {
    return `${(safe / 1000000).toFixed(1)}M`;
  }
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(0)}K`;
  }
  return safe.toString();
}

export const rankingEngine = new RankingEngine();
