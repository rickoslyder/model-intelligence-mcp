import type {
  ParsedQuery,
  ModelFilters,
  QueryIntent,
  CapabilityKey,
  SortField,
} from '../types/tool-schemas.js';

/**
 * Natural language query parser
 * Extracts intent, filters, and preferences from user queries using regex patterns
 */
export class QueryParser {
  // Price patterns: "under $X", "less than $X", "$X/1M", "budget", "cheapest"
  private pricePatterns = [
    { pattern: /under\s*\$?(\d+(?:\.\d+)?)/i, extractor: (m: RegExpMatchArray) => parseFloat(m[1]) },
    { pattern: /less\s+than\s*\$?(\d+(?:\.\d+)?)/i, extractor: (m: RegExpMatchArray) => parseFloat(m[1]) },
    { pattern: /max(?:imum)?\s*(?:price\s*)?\$?(\d+(?:\.\d+)?)/i, extractor: (m: RegExpMatchArray) => parseFloat(m[1]) },
    { pattern: /budget\s*(?:of\s*)?\$?(\d+(?:\.\d+)?)/i, extractor: (m: RegExpMatchArray) => parseFloat(m[1]) },
    { pattern: /\$?(\d+(?:\.\d+)?)\s*(?:per|\/)\s*(?:1?m(?:illion)?|1m)/i, extractor: (m: RegExpMatchArray) => parseFloat(m[1]) },
  ];

  // Capability patterns
  private capabilityPatterns: Record<CapabilityKey, RegExp[]> = {
    vision: [/vision/i, /image/i, /see/i, /visual/i, /multimodal/i, /picture/i],
    function_calling: [/function\s*call/i, /tool\s*use/i, /tools?/i, /function/i],
    json_mode: [/json/i, /structured\s*output/i],
    audio_input: [/audio/i, /voice/i, /speech/i, /listen/i],
  };

  // Provider patterns
  private providerPatterns: Record<string, RegExp> = {
    openai: /openai|gpt|o1|o3|chatgpt/i,
    anthropic: /anthropic|claude/i,
    google: /google|gemini|bard/i,
    'meta-llama': /meta|llama/i,
    mistralai: /mistral|mixtral/i,
    deepseek: /deepseek/i,
    cohere: /cohere|command/i,
    perplexity: /perplexity/i,
  };

  // Intent patterns
  private intentPatterns: Record<QueryIntent, RegExp> = {
    compare: /compare|vs\.?|versus|difference|between|better/i,
    lookup: /what\s+is|info\s+(?:on|about)|details?\s+(?:for|on|about)|tell\s+me\s+about/i,
    list: /list|show\s+(?:me\s+)?all|available|what\s+models/i,
    recommend: /best|recommend|suggest|which|top|good|suitable/i,
  };

  // Model name patterns
  private modelPatterns = [
    /gpt-?4o?(?:-mini)?(?:-\d+)?/gi,
    /o[13](?:-mini|-pro|-preview)?/gi,
    /claude[- ]?3\.?5?[- ]?(?:sonnet|opus|haiku)?(?:-\d+)?/gi,
    /gemini[- ]?(?:pro|ultra|flash)?[- ]?(?:1\.?5|2\.?0)?/gi,
    /llama[- ]?3\.?[123]?(?:-\d+b)?/gi,
    /mistral[- ]?(?:large|medium|small|nemo)?/gi,
    /mixtral[- ]?(?:8x7b|8x22b)?/gi,
    /deepseek[- ]?(?:v3|coder|chat)?/gi,
    /command[- ]?(?:r|r-plus)?/gi,
  ];

  /**
   * Parse a natural language query into structured filters
   */
  parse(query: string): ParsedQuery {
    const result: ParsedQuery = {
      intent: this.detectIntent(query),
      filters: {},
      specificModels: [],
      sortBy: 'intelligence',
      sortOrder: 'desc',
      rawQuery: query,
    };

    // Extract price constraints
    result.filters.maxPrice = this.extractMaxPrice(query);

    // Extract capabilities
    const capabilities = this.extractCapabilities(query);
    if (capabilities.length > 0) {
      result.filters.requiredCapabilities = capabilities;
    }

    // Extract providers
    const providers = this.extractProviders(query);
    if (providers.length > 0) {
      result.filters.providers = providers;
    }

    // Extract specific models mentioned
    result.specificModels = this.extractModelNames(query);

    // Determine sort preference based on query content
    const { sortBy, sortOrder } = this.extractSortPreference(query);
    result.sortBy = sortBy;
    result.sortOrder = sortOrder;

    // Override intent for comparison if multiple models mentioned
    if (result.specificModels.length >= 2) {
      result.intent = 'compare';
    }

    return result;
  }

  /**
   * Detect the primary intent of the query
   */
  private detectIntent(query: string): QueryIntent {
    // Check explicit intent patterns
    for (const [intent, pattern] of Object.entries(this.intentPatterns) as [QueryIntent, RegExp][]) {
      if (pattern.test(query)) {
        return intent;
      }
    }
    // Default to recommend
    return 'recommend';
  }

  /**
   * Extract maximum price constraint
   */
  private extractMaxPrice(query: string): number | undefined {
    for (const { pattern, extractor } of this.pricePatterns) {
      const match = query.match(pattern);
      if (match) {
        return extractor(match);
      }
    }

    // Handle "cheapest" or "budget" without explicit number
    if (/cheapest|budget|cheap|affordable|inexpensive/i.test(query)) {
      return 5; // Default budget threshold: $5/1M tokens
    }

    return undefined;
  }

  /**
   * Extract required capabilities
   */
  private extractCapabilities(query: string): CapabilityKey[] {
    const capabilities: CapabilityKey[] = [];

    for (const [cap, patterns] of Object.entries(this.capabilityPatterns) as [CapabilityKey, RegExp[]][]) {
      if (patterns.some((p) => p.test(query))) {
        capabilities.push(cap);
      }
    }

    return capabilities;
  }

  /**
   * Extract provider filters
   */
  private extractProviders(query: string): string[] {
    const providers: string[] = [];

    for (const [provider, pattern] of Object.entries(this.providerPatterns)) {
      if (pattern.test(query)) {
        providers.push(provider);
      }
    }

    return providers;
  }

  /**
   * Extract specific model names mentioned
   */
  private extractModelNames(query: string): string[] {
    const models: string[] = [];

    for (const pattern of this.modelPatterns) {
      const matches = query.match(pattern);
      if (matches) {
        models.push(...matches.map((m) => m.toLowerCase().trim()));
      }
    }

    // Deduplicate
    return [...new Set(models)];
  }

  /**
   * Determine sort preference from query content
   */
  private extractSortPreference(query: string): { sortBy: SortField; sortOrder: 'asc' | 'desc' } {
    // Check for explicit sort keywords
    if (/cheapest|lowest\s*(?:cost|price)|affordable/i.test(query)) {
      return { sortBy: 'price', sortOrder: 'asc' };
    }
    if (/fastest|quickest|lowest\s*latency|speed/i.test(query)) {
      return { sortBy: 'speed', sortOrder: 'desc' };
    }
    if (/longest\s*context|most\s*context|large\s*context/i.test(query)) {
      return { sortBy: 'context', sortOrder: 'desc' };
    }

    // Check for capability-based sorting
    if (/coding|code|programming|developer|engineer/i.test(query)) {
      return { sortBy: 'coding', sortOrder: 'desc' };
    }
    if (/math|mathematical|reasoning|logic/i.test(query)) {
      return { sortBy: 'math', sortOrder: 'desc' };
    }

    // Default to intelligence index
    return { sortBy: 'intelligence', sortOrder: 'desc' };
  }

  /**
   * Build human-readable interpretation of parsed query
   */
  buildInterpretation(parsed: ParsedQuery): string {
    const parts: string[] = [];

    parts.push(`Intent: ${parsed.intent}`);

    if (parsed.filters.maxPrice) {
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

// Singleton instance
export const queryParser = new QueryParser();
