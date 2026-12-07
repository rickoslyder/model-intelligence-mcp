/**
 * Model ID mapping between Artificial Analysis and OpenRouter formats.
 * Uses Map-backed lookups exclusively to eliminate Object.prototype key collisions.
 */

interface ModelIdEntry {
  readonly aa_id?: string;
  readonly aliases: readonly string[];
}

const MODEL_ID_ENTRIES: ReadonlyArray<readonly [string, ModelIdEntry]> = [
  // Anthropic
  [
    'anthropic/claude-3.5-sonnet',
    {
      aa_id: 'claude-3-5-sonnet',
      aliases: ['claude-3.5-sonnet', 'claude-sonnet-3.5', 'claude-3-5-sonnet'],
    },
  ],
  [
    'anthropic/claude-3.5-sonnet-20241022',
    {
      aa_id: 'claude-3-5-sonnet-20241022',
      aliases: ['claude-3.5-sonnet-20241022'],
    },
  ],
  [
    'anthropic/claude-3-opus',
    {
      aa_id: 'claude-3-opus',
      aliases: ['claude-3-opus', 'claude-opus-3'],
    },
  ],
  [
    'anthropic/claude-3-sonnet',
    {
      aa_id: 'claude-3-sonnet',
      aliases: ['claude-3-sonnet'],
    },
  ],
  [
    'anthropic/claude-3-haiku',
    {
      aa_id: 'claude-3-haiku',
      aliases: ['claude-3-haiku', 'claude-haiku-3'],
    },
  ],

  // OpenAI
  [
    'openai/gpt-4o',
    {
      aa_id: 'gpt-4o',
      aliases: ['gpt4o', 'gpt-4-o'],
    },
  ],
  [
    'openai/gpt-4o-mini',
    {
      aa_id: 'gpt-4o-mini',
      aliases: ['gpt4o-mini', 'gpt-4-o-mini'],
    },
  ],
  [
    'openai/gpt-4-turbo',
    {
      aa_id: 'gpt-4-turbo',
      aliases: ['gpt4-turbo'],
    },
  ],
  [
    'openai/gpt-4',
    {
      aa_id: 'gpt-4',
      aliases: ['gpt4'],
    },
  ],
  [
    'openai/o1-preview',
    {
      aa_id: 'o1-preview',
      aliases: ['o1-preview'],
    },
  ],
  [
    'openai/o1-mini',
    {
      aa_id: 'o1-mini',
      aliases: ['o1-mini'],
    },
  ],
  [
    'openai/o3-mini',
    {
      aa_id: 'o3-mini',
      aliases: ['o3-mini'],
    },
  ],

  // Google
  [
    'google/gemini-pro-1.5',
    {
      aa_id: 'gemini-1-5-pro',
      aliases: ['gemini-1.5-pro', 'gemini-pro-1.5'],
    },
  ],
  [
    'google/gemini-flash-1.5',
    {
      aa_id: 'gemini-1-5-flash',
      aliases: ['gemini-1.5-flash', 'gemini-flash-1.5'],
    },
  ],
  [
    'google/gemini-2.0-flash-exp',
    {
      aa_id: 'gemini-2-0-flash',
      aliases: ['gemini-2.0-flash', 'gemini-2-flash'],
    },
  ],

  // Meta
  [
    'meta-llama/llama-3.1-405b-instruct',
    {
      aa_id: 'llama-3-1-405b',
      aliases: ['llama-3.1-405b', 'llama-405b'],
    },
  ],
  [
    'meta-llama/llama-3.1-70b-instruct',
    {
      aa_id: 'llama-3-1-70b',
      aliases: ['llama-3.1-70b', 'llama-70b'],
    },
  ],
  [
    'meta-llama/llama-3.1-8b-instruct',
    {
      aa_id: 'llama-3-1-8b',
      aliases: ['llama-3.1-8b', 'llama-8b'],
    },
  ],

  // Mistral
  [
    'mistralai/mistral-large',
    {
      aa_id: 'mistral-large',
      aliases: ['mistral-large'],
    },
  ],
  [
    'mistralai/mistral-medium',
    {
      aa_id: 'mistral-medium',
      aliases: ['mistral-medium'],
    },
  ],
  [
    'mistralai/mixtral-8x7b-instruct',
    {
      aa_id: 'mixtral-8x7b',
      aliases: ['mixtral-8x7b', 'mixtral'],
    },
  ],

  // DeepSeek
  [
    'deepseek/deepseek-chat',
    {
      aa_id: 'deepseek-v3',
      aliases: ['deepseek-v3', 'deepseek-chat'],
    },
  ],
  [
    'deepseek/deepseek-coder',
    {
      aa_id: 'deepseek-coder',
      aliases: ['deepseek-coder'],
    },
  ],
];

const CANONICAL_MAP = new Map<string, ModelIdEntry>(MODEL_ID_ENTRIES);
const CANONICAL_LOWER_MAP = new Map<string, string>();
const AA_TO_OR_MAP = new Map<string, string>();
const ALIAS_TO_OR_MAP = new Map<string, string>();

for (const [orId, entry] of MODEL_ID_ENTRIES) {
  CANONICAL_LOWER_MAP.set(orId.toLowerCase(), orId);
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
    const entry = CANONICAL_MAP.get(orId);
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
    const trimmed = id.trim();
    if (!trimmed) return id;
    const lower = trimmed.toLowerCase();

    const exact = CANONICAL_LOWER_MAP.get(lower);
    if (exact) return exact;

    const fromAA = AA_TO_OR_MAP.get(lower);
    if (fromAA) return fromAA;

    const fromAlias = ALIAS_TO_OR_MAP.get(lower);
    if (fromAlias) return fromAlias;

    return trimmed;
  }

  /**
   * Find models matching a fuzzy query (returns exact normalized matches first).
   */
  fuzzyMatch(query: string): string[] {
    const normalized = query.slice(0, 200).toLowerCase().replace(/[-_\s]/g, '');
    if (normalized.length === 0) {
      return [];
    }

    const exactMatches: string[] = [];
    const partialMatches: string[] = [];

    for (const [orId, entry] of MODEL_ID_ENTRIES) {
      const targets: string[] = [orId];
      if (entry.aa_id) targets.push(entry.aa_id);
      targets.push(...entry.aliases);

      const normalizedTargets = targets.map((t) => t.toLowerCase().replace(/[-_\s]/g, ''));
      if (normalizedTargets.some((t) => t === normalized)) {
        exactMatches.push(orId);
      } else if (
        normalizedTargets.some((t) => t.includes(normalized) || normalized.includes(t))
      ) {
        partialMatches.push(orId);
      }
    }

    return [...exactMatches, ...partialMatches];
  }

  /**
   * Extract provider from OpenRouter-style ID
   */
  extractProvider(id: string): string {
    if (id.includes('/')) {
      return id.split('/')[0];
    }
    const lower = id.toLowerCase();
    if (lower.startsWith('claude') || lower.startsWith('anthropic')) return 'anthropic';
    if (lower.startsWith('gpt') || lower.startsWith('o1') || lower.startsWith('o3')) return 'openai';
    if (lower.startsWith('gemini')) return 'google';
    if (lower.startsWith('llama')) return 'meta-llama';
    if (lower.startsWith('mistral') || lower.startsWith('mixtral')) return 'mistralai';
    if (lower.startsWith('deepseek')) return 'deepseek';
    return 'unknown';
  }
}

export const idMapper = new IDMapper();
