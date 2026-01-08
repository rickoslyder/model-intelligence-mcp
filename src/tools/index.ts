import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { consultModelDatabase } from './consult-model-database.js';
import { getModelPricing } from './get-model-pricing.js';
import { getModelCapabilities } from './get-model-capabilities.js';
import { getModelBenchmarks } from './get-model-benchmarks.js';
import { listModels } from './list-models.js';
import { compareModels } from './compare-models.js';

/**
 * Tool context passed to all handlers
 */
export interface ToolContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Tool handler function type
 */
export type ToolHandler = (
  args: Record<string, unknown>,
  context: ToolContext
) => Promise<unknown>;

/**
 * MCP Tool definitions for registration
 */
export const tools = [
  {
    name: 'consult_model_database',
    description: `Query the model database with natural language to get recommendations.
Supports filtering by price, speed, capabilities (coding, math, vision), and provider.

Examples:
- "best coding model under $5/1M tokens"
- "fastest model with vision support"
- "cheapest Claude model"
- "compare gpt-4o vs claude-3.5-sonnet for coding"`,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural language query describing your requirements',
        },
        limit: {
          type: 'number',
          description: 'Maximum models to return (default: 5, max: 20)',
          default: 5,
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
    inputSchema: {
      type: 'object',
      properties: {
        model_ids: {
          type: 'array',
          items: { type: 'string' },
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
          description: 'Maximum models to return (default: 50)',
          default: 50,
        },
      },
    },
  },
  {
    name: 'compare_models',
    description: 'Side-by-side comparison of 2-5 models across pricing, capabilities, benchmarks, and speed.',
    inputSchema: {
      type: 'object',
      properties: {
        model_ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 2,
          maxItems: 5,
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

/**
 * Tool handler map for routing tool calls
 */
export const toolHandlers: Record<string, ToolHandler> = {
  consult_model_database: consultModelDatabase as unknown as ToolHandler,
  get_model_pricing: getModelPricing as unknown as ToolHandler,
  get_model_capabilities: getModelCapabilities as unknown as ToolHandler,
  get_model_benchmarks: getModelBenchmarks as unknown as ToolHandler,
  list_models: listModels as unknown as ToolHandler,
  compare_models: compareModels as unknown as ToolHandler,
};

// Re-export individual handlers for direct imports
export { consultModelDatabase } from './consult-model-database.js';
export { getModelPricing } from './get-model-pricing.js';
export { getModelCapabilities } from './get-model-capabilities.js';
export { getModelBenchmarks } from './get-model-benchmarks.js';
export { listModels } from './list-models.js';
export { compareModels } from './compare-models.js';
