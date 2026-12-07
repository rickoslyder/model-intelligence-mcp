import { describe, it, expect } from 'vitest';
import { IDMapper } from '../../../src/utils/id-mapper.js';
import {
  normalizeAAModel,
  normalizeORModel,
  mergeModelData,
  parseORPrice,
} from '../../../src/utils/normalizers.js';
import {
  APIError,
  RateLimitError,
  ModelNotFoundError,
  ValidationError,
  formatError,
} from '../../../src/utils/errors.js';
import { mockAAModels, mockORModels } from '../../fixtures/index.js';

describe('Utils Characterization', () => {
  describe('IDMapper', () => {
    const mapper = new IDMapper();

    it('maps between OpenRouter and AA IDs and resolves aliases', () => {
      expect(mapper.orToAA('anthropic/claude-3.5-sonnet')).toBe('claude-3-5-sonnet');
      expect(mapper.aaToOR('claude-3-5-sonnet')).toBe('anthropic/claude-3.5-sonnet');
      expect(mapper.getCanonicalId('gpt4o')).toBe('openai/gpt-4o');
      expect(mapper.getCanonicalId('openai/gpt-4o')).toBe('openai/gpt-4o');
      expect(mapper.getCanonicalId('custom/new-model')).toBe('custom/new-model');
      expect(mapper.fuzzyMatch('sonnet')).toContain('anthropic/claude-3.5-sonnet');
      expect(mapper.extractProvider('openai/gpt-4o')).toBe('openai');
      expect(mapper.extractProvider('claude-3-opus')).toBe('anthropic');
      expect(mapper.extractProvider('unknown-model')).toBe('unknown');
    });
  });

  describe('normalizers', () => {
    it('normalizes AA, OR, and merges both sources', () => {
      const aa = normalizeAAModel(mockAAModels[0]);
      const or = normalizeORModel(mockORModels[0]);
      const merged = mergeModelData(aa, or);

      expect(aa.id).toBe('openai/gpt-4o');
      expect(aa.benchmarks?.intelligence_index).toBe(87);
      expect(aa.speed?.ttft_ms).toBe(180);

      expect(or.pricing.input).toBeCloseTo(2.5, 5);
      expect(or.pricing.output).toBeCloseTo(10, 5);
      expect(or.capabilities.vision).toBe(true);

      expect(merged.sources).toEqual({ artificial_analysis: true, openrouter: true });
      expect(merged.context_window).toBe(128000);
      expect(merged.benchmarks?.intelligence_index).toBe(87);
    });

    it('parses OR prices cleanly', () => {
      expect(parseORPrice('0.0000025')).toBeCloseTo(2.5, 5);
      expect(parseORPrice(undefined)).toBe(0);
      expect(parseORPrice('not-a-number')).toBe(0);
    });
  });

  describe('formatError', () => {
    it('formats structured MCP errors for known error classes', () => {
      expect(formatError(new ModelNotFoundError('foo', ['openai/gpt-4o'])).error.type).toBe(
        'model_not_found'
      );
      expect(formatError(new RateLimitError('too fast', 30)).error.type).toBe('rate_limit');
      expect(formatError(new APIError('upstream 502', 502, 'artificial_analysis')).error.type).toBe(
        'api_error'
      );
      expect(formatError(new ValidationError('bad input', 'query')).error.type).toBe(
        'validation_error'
      );
      expect(formatError(new Error('unexpected')).error.type).toBe('internal_error');
    });
  });
});
