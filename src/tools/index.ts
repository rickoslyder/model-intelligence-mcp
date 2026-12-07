import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import {
  MCP_TOOL_DEFINITIONS,
  isKnownToolName,
  type ToolName,
} from '../core/tool-policy.js';
import {
  validateBenchmarkArgs,
  validateCapabilitiesArgs,
  validateCompareModelsArgs,
  validateConsultArgs,
  validateListModelsArgs,
  validatePricingArgs,
} from '../core/validators.js';
import { unwrapValidation } from '../utils/errors.js';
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
 * Strictly-validated tool handler function type (zero unchecked casts).
 */
export type ToolHandler = (
  args: Record<string, unknown>,
  context: ToolContext
) => Promise<unknown>;

/**
 * MCP Tool definitions derived from canonical Layer-0 policy table.
 */
export const tools = MCP_TOOL_DEFINITIONS;

/**
 * Typed, runtime-validated dispatch map for all 6 MCP tools.
 */
const toolHandlerMap = new Map<ToolName, ToolHandler>([
  [
    'consult_model_database',
    (args, context) => consultModelDatabase(unwrapValidation(validateConsultArgs(args)), context),
  ],
  [
    'get_model_pricing',
    (args, context) => getModelPricing(unwrapValidation(validatePricingArgs(args)), context),
  ],
  [
    'get_model_capabilities',
    (args, context) =>
      getModelCapabilities(unwrapValidation(validateCapabilitiesArgs(args)), context),
  ],
  [
    'get_model_benchmarks',
    (args, context) => getModelBenchmarks(unwrapValidation(validateBenchmarkArgs(args)), context),
  ],
  [
    'list_models',
    (args, context) => listModels(unwrapValidation(validateListModelsArgs(args)), context),
  ],
  [
    'compare_models',
    (args, context) => compareModels(unwrapValidation(validateCompareModelsArgs(args)), context),
  ],
]);

/**
 * Safe prototype-free tool handler lookup.
 */
export function getToolHandler(name: string): ToolHandler | undefined {
  if (!isKnownToolName(name)) {
    return undefined;
  }
  return toolHandlerMap.get(name);
}

/**
 * Record view of validated tool handlers (null-prototype to avoid prototype collisions).
 */
export const toolHandlers: Readonly<Record<string, ToolHandler>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, ToolHandler>, Object.fromEntries(toolHandlerMap))
);

export { consultModelDatabase } from './consult-model-database.js';
export { getModelPricing } from './get-model-pricing.js';
export { getModelCapabilities } from './get-model-capabilities.js';
export { getModelBenchmarks } from './get-model-benchmarks.js';
export { listModels } from './list-models.js';
export { compareModels } from './compare-models.js';
