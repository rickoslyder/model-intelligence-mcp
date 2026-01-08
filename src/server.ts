import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { tools, toolHandlers, type ToolContext } from './tools/index.js';
import { ModelService } from './services/model-service.js';
import { ArtificialAnalysisClient } from './clients/artificial-analysis.js';
import { OpenRouterClient } from './clients/openrouter.js';
import { CacheManager } from './cache/cache-manager.js';
import { getConfig } from './config/index.js';
import { formatError } from './utils/errors.js';
import { logger } from './utils/logger.js';

/**
 * Create and configure the MCP server
 */
export async function createServer(): Promise<Server> {
  const config = getConfig();

  // Initialize cache manager
  const cache = new CacheManager({
    defaultTTL: config.cache.defaultTTL,
    persistPath: config.cache.persistPath,
  });

  // Initialize API clients
  const aaClient = new ArtificialAnalysisClient({
    apiKey: config.artificialAnalysis.apiKey,
    baseUrl: config.artificialAnalysis.baseUrl,
    timeout: config.http.timeout,
    maxRetries: config.http.maxRetries,
    rateLimitConfig: {
      maxRequests: config.rateLimit.maxRequests,
      windowMs: config.rateLimit.windowMs,
      warningThreshold: config.rateLimit.warningThreshold,
    },
  });

  const orClient = new OpenRouterClient({
    apiKey: config.openRouter.apiKey,
    baseUrl: config.openRouter.baseUrl,
    timeout: config.http.timeout,
    maxRetries: config.http.maxRetries,
  });

  // Initialize model service
  const modelService = new ModelService({
    aaClient,
    orClient,
    cache,
  });

  // Create tool context
  const toolContext: ToolContext = {
    modelService,
    cache,
  };

  // Create MCP server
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

  // Register tool list handler
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    logger.debug('ListTools request received');
    return { tools };
  });

  // Register tool call handler
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    logger.debug('Tool call received', { tool: name });

    const handler = toolHandlers[name];
    if (!handler) {
      logger.warn('Unknown tool requested', { tool: name });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: {
                type: 'unknown_tool',
                message: `Unknown tool: ${name}`,
              },
              suggestion: `Available tools: ${Object.keys(toolHandlers).join(', ')}`,
            }),
          },
        ],
        isError: true,
      };
    }

    try {
      const result = await handler(args ?? {}, toolContext);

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
        error: (error as Error).message,
      });

      const formatted = formatError(error as Error);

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
  });

  // Prefetch models on startup if configured
  if (config.prefetchOnStartup) {
    logger.info('Prefetching model data...');
    modelService.getAllModels().then(
      (models) => {
        logger.info('Prefetch complete', { modelCount: models.length });
      },
      (error) => {
        logger.warn('Prefetch failed, will fetch on first request', {
          error: (error as Error).message,
        });
      }
    );
  }

  return server;
}

/**
 * Get server info for health checks
 */
export function getServerInfo() {
  return {
    name: 'model-intelligence',
    version: '1.0.0',
    description: 'MCP server for AI model capabilities, pricing, and benchmarks',
    tools: tools.map((t) => t.name),
  };
}
