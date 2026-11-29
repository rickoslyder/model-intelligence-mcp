import type {
  ParsedQuery,
  QueryIntent,
  CapabilityKey,
  SortField,
} from '../types/tool-schemas.js';
import { RANKING_SORT_POLICY_TABLE } from '../core/ranking-policy.js';
import { TOOL_POLICY_TABLE } from '../core/tool-policy.js';

interface PricePattern {
  readonly pattern: RegExp;
  readonly extract: (match: RegExpMatchArray) => number;
}

const MAX_QUERY_LEN = TOOL_POLICY_TABLE.consult_model_database.maxInputLength;

/**
 * Deterministic, bounded, ReDoS-safe natural language query parser.
 * Extracts intent, filters, and sort preferences using linear-time non-backtracking patterns.
 */
export class QueryParser {
  // Bounded whitespace & digit quantifiers eliminate catastrophic backtracking
  private readonly pricePatterns: readonly PricePattern[] = [
    {
      pattern: /\bunder\s{0,8}\$?(\d{1,7}(?:\.\d{1,4})?)/i,
      extract: (m) => Number.parseFloat(m[1]),
    },
    {
      pattern: /\bless\s{1,8}than\s{0,8}\$?(\d{1,7}(?:\.\d{1,4})?)/i,
      extract: (m) => Number.parseFloat(m[1]),
    },
    {
      pattern: /\bmax(?:imum)?\s{0,8}(?:price\s{1,8})?\$?(\d{1,7}(?:\.\d{1,4})?)/i,
      extract: (m) => Number.parseFloat(m[1]),
    },
    {
      pattern: /\bbudget\s{0,8}(?:of\s{1,8})?\$?(\d{1,7}(?:\.\d{1,4})?)/i,
      extract: (m) => Number.parseFloat(m[1]),
    },
    {
      pattern: /\$?(\d{1,7}(?:\.\d{1,4})?)\s{0,8}(?:per|\/)\s{0,8}(?:1?m(?:illion)?|1m)\b/i,
      extract: (m) => Number.parseFloat(m[1]),
    },
  ];

  private readonly capabilityPatterns: ReadonlyArray<readonly [CapabilityKey, readonly RegExp[]]> = [
    ['vision', [/\bvision\b/i, /\bimages?\b/i, /\bsee\b/i, /\bvisual\b/i, /\bmultimodal\b/i, /\bpictures?\b/i]],
    ['function_calling', [/\bfunction\s{0,4}call/i, /\btool\s{0,4}use\b/i, /\btools?\b/i, /\bfunction\b/i]],
    ['json_mode', [/\bjson\b/i, /\bstructured\s{1,4}output\b/i]],
    ['audio_input', [/\baudio\b/i, /\bvoice\b/i, /\bspeech\b/i, /\blisten\b/i]],
  ];

  private readonly providerPatterns: ReadonlyArray<readonly [string, RegExp]> = [
    ['openai', /\b(?:openai|gpt|o1|o3|chatgpt)\b|gpt-?4/i],
    ['anthropic', /\b(?:anthropic|claude)\b/i],
    ['google', /\b(?:google|gemini|bard)\b/i],
    ['meta-llama', /\b(?:meta|llama)\b/i],
    ['mistralai', /\b(?:mistral|mixtral)\b/i],
    ['deepseek', /\bdeepseek\b/i],
    ['cohere', /\b(?:cohere|command)\b/i],
    ['perplexity', /\bperplexity\b/i],
  ];

  private readonly intentPatterns: ReadonlyArray<readonly [QueryIntent, RegExp]> = [
    ['compare', /\b(?:compare|vs\.?|versus|difference|between|better)\b/i],
    ['lookup', /\b(?:what\s{1,4}is|info\s{1,4}(?:on|about)|details?\s{1,4}(?:for|on|about)|tell\s{1,4}me\s{1,4}about)\b/i],
    ['list', /\b(?:list|show\s{1,4}(?:me\s{1,4})?all|available|what\s{1,4}models)\b/i],
    ['recommend', /\b(?:best|recommend|suggest|which|top|good|suitable)\b/i],
  ];

  // Patterns executed via fresh RegExp / matchAll (never stateful .test/.exec)
  private readonly modelPatternSources: readonly string[] = [
    'gpt-?4o?(?:-mini)?(?:-\\d{1,8})?',
    '\\bo[13](?:-mini|-pro|-preview)?\\b',
    'claude[- ]?3(?:\\.5)?(?:[- ](?:sonnet|opus|haiku))?(?:-\\d{1,8})?',
    'gemini(?:[- ](?:pro|ultra|flash))?(?:[- ](?:1\\.5|2\\.0))?',
    'llama[- ]?3(?:\\.[123])?(?:-\\d{1,4}b)?',
    'mistral(?:[- ](?:large|medium|small|nemo))?',
    'mixtral(?:[- ](?:8x7b|8x22b))?',
    'deepseek(?:[- ](?:v3|coder|chat))?',
    'command(?:[- ](?:r-plus|r))?',
  ];

  /**
   * Parse a natural language query into structured filters (bounded & deterministic).
   */
  parse(rawInput: string): ParsedQuery {
    const query = rawInput.slice(0, MAX_QUERY_LEN);

    const result: ParsedQuery = {
      intent: this.detectIntent(query),
      filters: {},
      specificModels: [],
      sortBy: 'intelligence',
      sortOrder: RANKING_SORT_POLICY_TABLE.intelligence.defaultOrder,
      rawQuery: query,
    };

    const maxPrice = this.extractMaxPrice(query);
    if (maxPrice !== undefined) {
      result.filters.maxPrice = maxPrice;
    }

    const capabilities = this.extractCapabilities(query);
    if (capabilities.length > 0) {
      result.filters.requiredCapabilities = capabilities;
    }

    const providers = this.extractProviders(query);
    if (providers.length > 0) {
      result.filters.providers = providers;
    }

    result.specificModels = this.extractModelNames(query);

    const { sortBy, sortOrder } = this.extractSortPreference(query);
    result.sortBy = sortBy;
    result.sortOrder = sortOrder;

    if (result.specificModels.length >= 2) {
      result.intent = 'compare';
    }

    return result;
  }

  private detectIntent(query: string): QueryIntent {
    for (const [intent, pattern] of this.intentPatterns) {
      if (pattern.test(query)) {
        return intent;
      }
    }
    return 'recommend';
  }

  private extractMaxPrice(query: string): number | undefined {
    for (const { pattern, extract } of this.pricePatterns) {
      const match = pattern.exec(query);
      if (match) {
        const value = extract(match);
        if (Number.isFinite(value) && value >= 0) {
          return value;
        }
      }
    }

    if (/\b(?:cheapest|budget|cheap|affordable|inexpensive)\b/i.test(query)) {
      return 5;
    }

    return undefined;
  }

  private extractCapabilities(query: string): CapabilityKey[] {
    const capabilities: CapabilityKey[] = [];

    for (const [cap, patterns] of this.capabilityPatterns) {
      if (patterns.some((p) => p.test(query))) {
        capabilities.push(cap);
      }
    }

    return capabilities;
  }

  private extractProviders(query: string): string[] {
    const providers: string[] = [];

    for (const [provider, pattern] of this.providerPatterns) {
      if (pattern.test(query)) {
        providers.push(provider);
      }
    }

    return providers;
  }

  private extractModelNames(query: string): string[] {
    const seen = new Set<string>();
    const models: string[] = [];

    for (const source of this.modelPatternSources) {
      const regex = new RegExp(source, 'gi');
      for (const match of query.matchAll(regex)) {
        const normalized = match[0].toLowerCase().trim();
        if (normalized.length > 0 && !seen.has(normalized)) {
          seen.add(normalized);
          models.push(normalized);
        }
      }
    }

    return models;
  }

  private extractSortPreference(query: string): { sortBy: SortField; sortOrder: 'asc' | 'desc' } {
    let sortBy: SortField = 'intelligence';
    if (/\b(?:cheapest|lowest\s{0,4}(?:cost|price)|affordable)\b/i.test(query)) {
      sortBy = 'price';
    } else if (/\b(?:fastest|quickest|lowest\s{0,4}latency|speed)\b/i.test(query)) {
      sortBy = 'speed';
    } else if (/\b(?:longest|most|large)\s{0,4}context\b/i.test(query)) {
      sortBy = 'context';
    } else if (/\b(?:coding|code|programming|developer|engineer)\b/i.test(query)) {
      sortBy = 'coding';
    } else if (/\b(?:math|mathematical|reasoning|logic)\b/i.test(query)) {
      sortBy = 'math';
    }

    return {
      sortBy,
      sortOrder: RANKING_SORT_POLICY_TABLE[sortBy].defaultOrder,
    };
  }

  /**
   * Build human-readable interpretation of parsed query.
   */
  buildInterpretation(parsed: ParsedQuery): string {
    const parts: string[] = [];

    parts.push(`Intent: ${parsed.intent}`);

    if (parsed.filters.maxPrice !== undefined) {
      parts.push(`Max price: $${parsed.filters.maxPrice}/1M tokens`);
    }

    if (parsed.filters.providers?.length) {
      parts.push(`Providers: ${parsed.filters.providers.join(', ')}`);
    }

    if (parsed.filters.requiredCapabilities?.length) {
      parts.push(`Required: ${parsed.filters.requiredCapabilities.join(', ')}`);
    }

    if (parsed.specificModels.length) {
      parts.push(`Specific models: ${parsed.specificModels.join(', ')}`);
    }

    parts.push(`Sorted by: ${parsed.sortBy} (${parsed.sortOrder})`);

    return parts.join(' | ');
  }
}

export const queryParser = new QueryParser();
