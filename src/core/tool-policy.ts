/**
 * Canonical Layer-0 MCP tool metadata, limits, and dispatch policy table.
 * Zero I/O, zero external dependencies, erasable TypeScript syntax only.
 * Live-exported directly to Lean 4 (formal/lean/ModelIntelTables/Generated.lean).
 */

export const TOOL_NAMES = [
  'consult_model_database',
  'get_model_pricing',
  'get_model_capabilities',
  'get_model_benchmarks',
  'list_models',
  'compare_models',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolPolicy {
  readonly name: ToolName;
  readonly minItems: number;
  readonly maxItems: number;
  readonly defaultLimit: number;
  readonly maxLimit: number;
  readonly maxInputLength: number;
  readonly readOnly: boolean;
}

export const TOOL_POLICY_TABLE: Readonly<Record<ToolName, ToolPolicy>> = {
  consult_model_database: {
    name: 'consult_model_database',
    minItems: 0,
    maxItems: 0,
    defaultLimit: 5,
    maxLimit: 20,
    maxInputLength: 1000,
    readOnly: true,
  },
  get_model_pricing: {
    name: 'get_model_pricing',
    minItems: 1,
    maxItems: 50,
    defaultLimit: 0,
    maxLimit: 0,
    maxInputLength: 200,
    readOnly: true,
  },
  get_model_capabilities: {
    name: 'get_model_capabilities',
    minItems: 0,
    maxItems: 0,
    defaultLimit: 0,
    maxLimit: 0,
    maxInputLength: 200,
    readOnly: true,
  },
  get_model_benchmarks: {
    name: 'get_model_benchmarks',
    minItems: 0,
    maxItems: 6,
    defaultLimit: 0,
    maxLimit: 0,
    maxInputLength: 200,
    readOnly: true,
  },
  list_models: {
    name: 'list_models',
    minItems: 0,
    maxItems: 0,
    defaultLimit: 50,
    maxLimit: 200,
    maxInputLength: 100,
    readOnly: true,
  },
  compare_models: {
    name: 'compare_models',
    minItems: 2,
    maxItems: 5,
    defaultLimit: 0,
    maxLimit: 0,
    maxInputLength: 200,
    readOnly: true,
  },
};

export function isKnownToolName(value: string): value is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(value);
}

/**
 * MCP Tool definitions derived from canonical policy limits.
 */
export const MCP_TOOL_DEFINITIONS = [
  {
    name: 'consult_model_database',
    description: `Query the model database with natural language to get recommendations.
Supports filtering by price, speed, capabilities (coding, math, vision), and provider.

Examples:
- "best coding model under $5/1M tokens"
- "fastest model with vision support"
- "cheapest Claude model"
- "compare gpt-4o vs claude-3.5-sonnet for coding"`,
    annotations: {
      readOnlyHint: TOOL_POLICY_TABLE.consult_model_database.readOnly,
    },
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural language query describing your requirements',
        },
        limit: {
          type: 'number',
          description: `Maximum models to return (default: ${TOOL_POLICY_TABLE.consult_model_database.defaultLimit}, max: ${TOOL_POLICY_TABLE.consult_model_database.maxLimit})`,
          default: TOOL_POLICY_TABLE.consult_model_database.defaultLimit,
        },
        include_reasoning: {
          type: 'boolean',
          description: 'Include explanation for rankings',
          default: true,
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_model_pricing',
    description: 'Get detailed pricing for specific models. Returns input/output costs per 1M tokens.',
    annotations: {
      readOnlyHint: TOOL_POLICY_TABLE.get_model_pricing.readOnly,
    },
    inputSchema: {
      type: 'object',
      properties: {
        model_ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: TOOL_POLICY_TABLE.get_model_pricing.minItems,
          maxItems: TOOL_POLICY_TABLE.get_model_pricing.maxItems,
          description: 'Model IDs (e.g., "anthropic/claude-3.5-sonnet", "openai/gpt-4o")',
        },
        currency: {
          type: 'string',
          enum: ['USD', 'EUR', 'GBP'],
          description: 'Currency for pricing (default: USD)',
          default: 'USD',
        },
      },
      required: ['model_ids'],
    },
  },
  {
    name: 'get_model_capabilities',
    description: 'Get capability details: context window, vision, function calling, modalities.',
    annotations: {
      readOnlyHint: TOOL_POLICY_TABLE.get_model_capabilities.readOnly,
    },
    inputSchema: {
      type: 'object',
      properties: {
        model_id: {
          type: 'string',
          description: 'Model ID to look up',
        },
      },
      required: ['model_id'],
    },
  },
  {
    name: 'get_model_benchmarks',
    description: 'Get benchmark scores: Intelligence Index, Coding Index, Math Index, Arena ELO, speed metrics.',
    annotations: {
      readOnlyHint: TOOL_POLICY_TABLE.get_model_benchmarks.readOnly,
    },
    inputSchema: {
      type: 'object',
      properties: {
        model_id: {
          type: 'string',
          description: 'Model ID to look up',
        },
        benchmarks: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['intelligence', 'coding', 'math', 'arena_elo', 'speed', 'all'],
          },
          description: 'Which benchmarks to include (default: all)',
          default: ['all'],
        },
      },
      required: ['model_id'],
    },
  },
  {
    name: 'list_models',
    description: 'List available models with optional filtering by provider, capability, price, context window.',
    annotations: {
      readOnlyHint: TOOL_POLICY_TABLE.list_models.readOnly,
    },
    inputSchema: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          description: 'Filter by provider (e.g., "openai", "anthropic", "google")',
        },
        capability: {
          type: 'string',
          enum: ['vision', 'function_calling', 'json_mode', 'streaming'],
          description: 'Filter by required capability',
        },
        min_context: {
          type: 'number',
          description: 'Minimum context window size in tokens',
        },
        max_price: {
          type: 'number',
          description: 'Maximum price per 1M output tokens (USD)',
        },
        sort_by: {
          type: 'string',
          enum: ['name', 'price', 'context_window', 'intelligence_index', 'release_date'],
          description: 'Sort field (default: intelligence_index)',
          default: 'intelligence_index',
        },
        limit: {
          type: 'number',
          description: `Maximum models to return (default: ${TOOL_POLICY_TABLE.list_models.defaultLimit})`,
          default: TOOL_POLICY_TABLE.list_models.defaultLimit,
        },
      },
    },
  },
  {
    name: 'compare_models',
    description: 'Side-by-side comparison of 2-5 models across pricing, capabilities, benchmarks, and speed.',
    annotations: {
      readOnlyHint: TOOL_POLICY_TABLE.compare_models.readOnly,
    },
    inputSchema: {
      type: 'object',
      properties: {
        model_ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: TOOL_POLICY_TABLE.compare_models.minItems,
          maxItems: TOOL_POLICY_TABLE.compare_models.maxItems,
          description: 'Models to compare (2-5 model IDs)',
        },
        aspects: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['pricing', 'capabilities', 'benchmarks', 'speed', 'all'],
          },
          description: 'Comparison aspects to include (default: all)',
          default: ['all'],
        },
      },
      required: ['model_ids'],
    },
  },
] as const;
