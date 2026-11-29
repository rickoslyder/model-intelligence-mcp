import type { HttpOutcome } from '../core/http-policy.js';
import { sanitizeExternalErrorMessage } from '../core/redact.js';
import type { ValidationResult } from '../core/validators.js';

/**
 * Custom error types for the Model Intelligence MCP Server
 */

export class APIError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
    public source?: 'artificial_analysis' | 'openrouter',
    public retryable?: boolean,
    public outcome?: HttpOutcome
  ) {
    super(sanitizeExternalErrorMessage(message));
    this.name = 'APIError';
  }
}

export class RateLimitError extends Error {
  constructor(
    message: string,
    public retryAfter?: number // seconds until reset
  ) {
    super(sanitizeExternalErrorMessage(message));
    this.name = 'RateLimitError';
  }
}

export class ModelNotFoundError extends Error {
  constructor(
    public modelId: string,
    public suggestions?: string[]
  ) {
    super(`Model not found: ${sanitizeExternalErrorMessage(modelId)}`);
    this.name = 'ModelNotFoundError';
  }
}

export class ValidationError extends Error {
  constructor(
    message: string,
    public field?: string
  ) {
    super(sanitizeExternalErrorMessage(message));
    this.name = 'ValidationError';
  }
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(sanitizeExternalErrorMessage(message));
    this.name = 'ConfigurationError';
  }
}

/**
 * Unwrap a Layer-0 ValidationResult or throw a typed ValidationError.
 */
export function unwrapValidation<T>(result: ValidationResult<T>): T {
  if (!result.ok) {
    throw new ValidationError(result.message, result.field);
  }
  return result.value;
}

/**
 * Extract a redacted message from an unknown thrown value.
 */
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return sanitizeExternalErrorMessage(error.message);
  }
  return sanitizeExternalErrorMessage(String(error));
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
 * Format an error into a structured, redacted response for MCP clients.
 * Internal errors never leak raw stack traces, secrets, or host file paths.
 */
export function formatError(error: unknown): ErrorResponse {
  if (error instanceof ModelNotFoundError) {
    return {
      error: {
        type: 'model_not_found',
        message: sanitizeExternalErrorMessage(error.message),
        details: { model_id: sanitizeExternalErrorMessage(error.modelId) },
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
        message: sanitizeExternalErrorMessage(error.message),
        details: { retry_after_seconds: error.retryAfter },
      },
      suggestion: 'Results may be from cached data. Try again later for fresh data.',
    };
  }

  if (error instanceof APIError) {
    return {
      error: {
        type: 'api_error',
        message: sanitizeExternalErrorMessage(error.message),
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
        message: sanitizeExternalErrorMessage(error.message),
        details: error.field ? { field: error.field } : undefined,
      },
    };
  }

  return {
    error: {
      type: 'internal_error',
      message: 'An internal error occurred while processing the request.',
    },
  };
}
