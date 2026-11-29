import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { getToolHandler, tools, type ToolContext } from './tools/index.js';
import { TOOL_NAMES } from './core/tool-policy.js';
import { isPlainObject } from './core/validators.js';
import { ModelService } from './services/model-service.js';
import { ArtificialAnalysisClient } from './clients/artificial-analysis.js';
import { OpenRouterClient } from './clients/openrouter.js';
import { CacheManager } from './cache/cache-manager.js';
import { getConfig } from './config/index.js';
import { ValidationError, formatError, getErrorMessage } from './utils/errors.js';
import { logger } from './utils/logger.js';

export interface McpToolResponse {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

/**
 * Canonical MCP tool dispatch with strict runtime validation and redacted error envelopes.
 */
export async function dispatchToolCall(
  name: string,
  rawArgs: unknown,
  toolContext: ToolContext
): Promise<McpToolResponse> {
  logger.debug('Tool call received', { tool: name });

  const handler = getToolHandler(name);
  if (!handler) {
    logger.warn('Unknown tool requested', { tool: name });
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: {
              type: 'unknown_tool',
              message: `Unknown tool: ${name.slice(0, 100)}`,
            },
            suggestion: `Available tools: ${TOOL_NAMES.join(', ')}`,
          }),
        },
      ],
      isError: true,
    };
  }

  try {
    const normalizedArgs = rawArgs === undefined ? {} : rawArgs;
    if (!isPlainObject(normalizedArgs)) {
      throw new ValidationError('Tool arguments must be a JSON object', 'arguments');
    }

    const result = await handler(normalizedArgs, toolContext);
    logger.debug('Tool call successful', { tool: name });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  } catch (error) {
    logger.error('Tool call failed', {
      tool: name,
      error: getErrorMessage(error),
    });

    const formatted = formatError(error);

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(formatted, null, 2),
        },
      ],
      isError: true,
    };
  }
}

/**
 * Create and configure the MCP server.
 */
export async function createServer(): Promise<Server> {
  const config = getConfig();

  const cache = new CacheManager({
    defaultTTL: config.cache.defaultTTL,
    persistPath: config.cache.persistPath,
  });

  const aaClient = new ArtificialAnalysisClient({
    apiKey: config.artificialAnalysis.apiKey,
    baseUrl: config.artificialAnalysis.baseUrl,
    allowedHosts: config.artificialAnalysis.allowedHosts,
    timeout: config.http.timeout,
    maxRetries: config.http.maxRetries,
    rateLimitConfig: {
      maxRequests: config.rateLimit.maxRequests,
      windowMs: config.rateLimit.windowMs,
      warningThreshold: config.rateLimit.warningThreshold,
      initialUsedCount: cache.getMetadata().aa_requests_today,
    },
  });

  const orClient = new OpenRouterClient({
    apiKey: config.openRouter.apiKey,
    baseUrl: config.openRouter.baseUrl,
    allowedHosts: config.openRouter.allowedHosts,
    timeout: config.http.timeout,
    maxRetries: config.http.maxRetries,
  });

  const modelService = new ModelService({
    aaClient,
    orClient,
    cache,
  });

  const toolContext: ToolContext = {
    modelService,
    cache,
  };

  const server = new Server(
    {
      name: 'model-intelligence',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Ensure startup prefetch is aborted, cache timers cleared, and snapshot flushed on server close
  const startupPrefetchAbort = new AbortController();
  const originalClose = server.close.bind(server);
  server.close = async () => {
    startupPrefetchAbort.abort();
    cache.shutdown();
    await originalClose();
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    logger.debug('ListTools request received');
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const response = await dispatchToolCall(name, args, toolContext);
    return {
      content: response.content,
      isError: response.isError,
    };
  });

  if (config.prefetchOnStartup) {
    logger.info('Prefetching model data...');
    modelService.getAllModels(false, startupPrefetchAbort.signal).then(
      (models) => {
        logger.info('Prefetch complete', { modelCount: models.length });
      },
      (error) => {
        if (startupPrefetchAbort.signal.aborted) {
          logger.debug('Startup prefetch aborted during server close');
          return;
        }
        logger.warn('Prefetch failed, will fetch on first request', {
          error: getErrorMessage(error),
        });
      }
    );
  }

  return server;
}

/**
 * Get server info for health checks.
 */
export function getServerInfo() {
  return {
    name: 'model-intelligence',
    version: '1.0.0',
    description: 'MCP server for AI model capabilities, pricing, and benchmarks',
    tools: tools.map((t) => t.name),
  };
}
