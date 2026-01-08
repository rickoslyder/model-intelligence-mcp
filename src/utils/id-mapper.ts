/**
 * Model ID mapping between Artificial Analysis and OpenRouter formats
 *
 * OpenRouter uses: provider/model-name (e.g., "anthropic/claude-3.5-sonnet")
 * Artificial Analysis uses: model-name (e.g., "claude-3-5-sonnet")
 */

interface ModelIdEntry {
  aa_id?: string;
  aliases: string[];
}

/**
 * Known model ID mappings
 * Key: Canonical ID (OpenRouter format)
 * Value: AA ID and aliases
 */
const MODEL_ID_MAP: Record<string, ModelIdEntry> = {
  // Anthropic
  'anthropic/claude-3.5-sonnet': {
    aa_id: 'claude-3-5-sonnet',
    aliases: ['claude-3.5-sonnet', 'claude-sonnet-3.5', 'claude-3-5-sonnet'],
  },
  'anthropic/claude-3.5-sonnet-20241022': {
    aa_id: 'claude-3-5-sonnet-20241022',
    aliases: ['claude-3.5-sonnet-20241022'],
  },
  'anthropic/claude-3-opus': {
    aa_id: 'claude-3-opus',
    aliases: ['claude-3-opus', 'claude-opus-3'],
  },
  'anthropic/claude-3-sonnet': {
    aa_id: 'claude-3-sonnet',
    aliases: ['claude-3-sonnet'],
  },
  'anthropic/claude-3-haiku': {
    aa_id: 'claude-3-haiku',
    aliases: ['claude-3-haiku', 'claude-haiku-3'],
  },

  // OpenAI
  'openai/gpt-4o': {
    aa_id: 'gpt-4o',
    aliases: ['gpt4o', 'gpt-4-o'],
  },
  'openai/gpt-4o-mini': {
    aa_id: 'gpt-4o-mini',
    aliases: ['gpt4o-mini', 'gpt-4-o-mini'],
  },
  'openai/gpt-4-turbo': {
    aa_id: 'gpt-4-turbo',
    aliases: ['gpt4-turbo'],
  },
  'openai/gpt-4': {
    aa_id: 'gpt-4',
    aliases: ['gpt4'],
  },
  'openai/o1-preview': {
    aa_id: 'o1-preview',
    aliases: ['o1-preview'],
  },
  'openai/o1-mini': {
    aa_id: 'o1-mini',
    aliases: ['o1-mini'],
  },
  'openai/o3-mini': {
    aa_id: 'o3-mini',
    aliases: ['o3-mini'],
  },

  // Google
  'google/gemini-pro-1.5': {
    aa_id: 'gemini-1-5-pro',
    aliases: ['gemini-1.5-pro', 'gemini-pro-1.5'],
  },
  'google/gemini-flash-1.5': {
    aa_id: 'gemini-1-5-flash',
    aliases: ['gemini-1.5-flash', 'gemini-flash-1.5'],
  },
  'google/gemini-2.0-flash-exp': {
    aa_id: 'gemini-2-0-flash',
    aliases: ['gemini-2.0-flash', 'gemini-2-flash'],
  },

  // Meta
  'meta-llama/llama-3.1-405b-instruct': {
    aa_id: 'llama-3-1-405b',
    aliases: ['llama-3.1-405b', 'llama-405b'],
  },
  'meta-llama/llama-3.1-70b-instruct': {
    aa_id: 'llama-3-1-70b',
    aliases: ['llama-3.1-70b', 'llama-70b'],
  },
  'meta-llama/llama-3.1-8b-instruct': {
    aa_id: 'llama-3-1-8b',
    aliases: ['llama-3.1-8b', 'llama-8b'],
  },

  // Mistral
  'mistralai/mistral-large': {
    aa_id: 'mistral-large',
    aliases: ['mistral-large'],
  },
  'mistralai/mistral-medium': {
    aa_id: 'mistral-medium',
    aliases: ['mistral-medium'],
  },
  'mistralai/mixtral-8x7b-instruct': {
    aa_id: 'mixtral-8x7b',
    aliases: ['mixtral-8x7b', 'mixtral'],
  },

  // DeepSeek
  'deepseek/deepseek-chat': {
    aa_id: 'deepseek-v3',
    aliases: ['deepseek-v3', 'deepseek-chat'],
  },
  'deepseek/deepseek-coder': {
    aa_id: 'deepseek-coder',
    aliases: ['deepseek-coder'],
  },
};

// Build reverse maps
const AA_TO_OR_MAP = new Map<string, string>();
const ALIAS_TO_OR_MAP = new Map<string, string>();

for (const [orId, entry] of Object.entries(MODEL_ID_MAP)) {
  if (entry.aa_id) {
    AA_TO_OR_MAP.set(entry.aa_id.toLowerCase(), orId);
  }
  for (const alias of entry.aliases) {
    ALIAS_TO_OR_MAP.set(alias.toLowerCase(), orId);
  }
}

export class IDMapper {
  /**
   * Convert OpenRouter ID to Artificial Analysis ID
   */
  orToAA(orId: string): string | undefined {
    const entry = MODEL_ID_MAP[orId];
    return entry?.aa_id;
  }

  /**
   * Convert Artificial Analysis ID to OpenRouter ID
   */
  aaToOR(aaId: string): string | undefined {
    return AA_TO_OR_MAP.get(aaId.toLowerCase());
  }

  /**
   * Resolve any ID format to canonical OpenRouter ID
   */
  getCanonicalId(id: string): string {
    const lower = id.toLowerCase();

    // Already canonical?
    if (MODEL_ID_MAP[id]) {
      return id;
    }

    // Try AA ID
    const fromAA = AA_TO_OR_MAP.get(lower);
    if (fromAA) return fromAA;

    // Try alias
    const fromAlias = ALIAS_TO_OR_MAP.get(lower);
    if (fromAlias) return fromAlias;

    // Return as-is (might be a new model not in our map)
    return id;
  }

  /**
   * Find models matching a fuzzy query
   */
  fuzzyMatch(query: string): string[] {
    const normalized = query.toLowerCase().replace(/[-_\s]/g, '');
    const matches: string[] = [];

    for (const [orId, entry] of Object.entries(MODEL_ID_MAP)) {
      const targets = [orId, entry.aa_id, ...entry.aliases]
        .filter(Boolean)
        .map((t) => t!.toLowerCase().replace(/[-_\s]/g, ''));

      if (targets.some((t) => t.includes(normalized) || normalized.includes(t))) {
        matches.push(orId);
      }
    }

    return matches;
  }

  /**
   * Extract provider from OpenRouter-style ID
   */
  extractProvider(id: string): string {
    if (id.includes('/')) {
      return id.split('/')[0];
    }
    // Infer provider from ID prefix
    if (id.startsWith('claude') || id.startsWith('anthropic')) return 'anthropic';
    if (id.startsWith('gpt') || id.startsWith('o1') || id.startsWith('o3')) return 'openai';
    if (id.startsWith('gemini')) return 'google';
    if (id.startsWith('llama')) return 'meta-llama';
    if (id.startsWith('mistral') || id.startsWith('mixtral')) return 'mistralai';
    if (id.startsWith('deepseek')) return 'deepseek';
    return 'unknown';
  }
}

// Singleton instance
export const idMapper = new IDMapper();
