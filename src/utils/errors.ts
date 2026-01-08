/**
 * Custom error types for the Model Intelligence MCP Server
 */

export class APIError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
    public source?: 'artificial_analysis' | 'openrouter'
  ) {
    super(message);
    this.name = 'APIError';
  }
}

export class RateLimitError extends Error {
  constructor(
    message: string,
    public retryAfter?: number           // seconds until reset
  ) {
    super(message);
    this.name = 'RateLimitError';
  }
}

export class ModelNotFoundError extends Error {
  constructor(
    public modelId: string,
    public suggestions?: string[]
  ) {
    super(`Model not found: ${modelId}`);
    this.name = 'ModelNotFoundError';
  }
}

export class ValidationError extends Error {
  constructor(
    message: string,
    public field?: string
  ) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

/**
 * Error response format for MCP tool responses
 */
export interface ErrorResponse {
  error: {
    type: string;
    message: string;
    details?: Record<string, unknown>;
  };
  suggestion?: string;
  fallback_data?: unknown;
}

/**
 * Format an error into a structured response for MCP clients
 */
export function formatError(error: Error): ErrorResponse {
  if (error instanceof ModelNotFoundError) {
    return {
      error: {
        type: 'model_not_found',
        message: error.message,
        details: { model_id: error.modelId },
      },
      suggestion: error.suggestions?.length
        ? `Did you mean: ${error.suggestions.join(', ')}?`
        : 'Try using list_models to see available models.',
    };
  }

  if (error instanceof RateLimitError) {
    return {
      error: {
        type: 'rate_limit',
        message: error.message,
        details: { retry_after_seconds: error.retryAfter },
      },
      suggestion: 'Results may be from cached data. Try again later for fresh data.',
    };
  }

  if (error instanceof APIError) {
    return {
      error: {
        type: 'api_error',
        message: error.message,
        details: { source: error.source, status_code: error.statusCode },
      },
      suggestion:
        error.source === 'artificial_analysis'
          ? 'Falling back to OpenRouter data.'
          : 'Please try again later.',
    };
  }

  if (error instanceof ValidationError) {
    return {
      error: {
        type: 'validation_error',
        message: error.message,
        details: error.field ? { field: error.field } : undefined,
      },
    };
  }

  return {
    error: {
      type: 'internal_error',
      message: error.message,
    },
  };
}
