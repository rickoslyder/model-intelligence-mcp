#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';
import { getErrorMessage } from './utils/errors.js';
import { logger } from './utils/logger.js';

/**
 * Main entry point for the Model Intelligence MCP Server.
 */
async function main(): Promise<void> {
  logger.info('Starting Model Intelligence MCP Server...');

  try {
    const server = await createServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);

    logger.info('Model Intelligence MCP Server running on stdio');

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`Received ${signal}, shutting down...`);

      try {
        await server.close();
        logger.info('Server closed successfully');
        process.exit(0);
      } catch (error) {
        logger.error('Error during shutdown', { error: getErrorMessage(error) });
        process.exit(1);
      }
    };

    process.on('SIGINT', () => {
      void shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
      void shutdown('SIGTERM');
    });

    process.on('uncaughtException', (error) => {
      logger.error('Uncaught exception', { error: getErrorMessage(error) });
      process.exit(1);
    });

    process.on('unhandledRejection', (reason) => {
      logger.error('Unhandled rejection', { reason: getErrorMessage(reason) });
      process.exit(1);
    });
  } catch (error) {
    logger.error('Failed to start server', { error: getErrorMessage(error) });
    process.exit(1);
  }
}

void main();
