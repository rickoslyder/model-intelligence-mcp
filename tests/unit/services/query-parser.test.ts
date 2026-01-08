import { describe, it, expect } from 'vitest';
import { QueryParser } from '../../../src/services/query-parser.js';

describe('QueryParser', () => {
  const parser = new QueryParser();

  describe('price extraction', () => {
    it('extracts "under $X" pattern', () => {
      const result = parser.parse('best model under $5');
      expect(result.filters.maxPrice).toBe(5);
    });

    it('extracts "less than $X" pattern', () => {
      const result = parser.parse('models less than $3 per 1M tokens');
      expect(result.filters.maxPrice).toBe(3);
    });

    it('extracts "max $X" pattern', () => {
      const result = parser.parse('max price $10');
      expect(result.filters.maxPrice).toBe(10);
    });

    it('extracts "$X/1M" pattern', () => {
      const result = parser.parse('model at $2.5/1M tokens');
      expect(result.filters.maxPrice).toBe(2.5);
    });

    it('sets default threshold for "cheapest"', () => {
      const result = parser.parse('cheapest coding model');
      expect(result.filters.maxPrice).toBe(5);
    });

    it('sets default threshold for "budget"', () => {
      const result = parser.parse('budget model for testing');
      expect(result.filters.maxPrice).toBe(5);
    });

    it('returns undefined when no price mentioned', () => {
      const result = parser.parse('best model for coding');
      expect(result.filters.maxPrice).toBeUndefined();
    });
  });

  describe('capability extraction', () => {
    it('detects vision requirement', () => {
      const result = parser.parse('model with vision support');
      expect(result.filters.requiredCapabilities).toContain('vision');
    });

    it('detects image requirement as vision', () => {
      const result = parser.parse('model that can see images');
      expect(result.filters.requiredCapabilities).toContain('vision');
    });

    it('detects function calling', () => {
      const result = parser.parse('model that supports tool use');
      expect(result.filters.requiredCapabilities).toContain('function_calling');
    });

    it('detects json mode', () => {
      const result = parser.parse('model with structured output');
      expect(result.filters.requiredCapabilities).toContain('json_mode');
    });

    it('detects audio input', () => {
      const result = parser.parse('model that can process speech');
      expect(result.filters.requiredCapabilities).toContain('audio_input');
    });

    it('detects multiple capabilities', () => {
      const result = parser.parse('model with vision and function calling');
      expect(result.filters.requiredCapabilities).toContain('vision');
      expect(result.filters.requiredCapabilities).toContain('function_calling');
    });
  });

  describe('provider extraction', () => {
    it('extracts OpenAI provider from "GPT"', () => {
      const result = parser.parse('best GPT model');
      expect(result.filters.providers).toContain('openai');
    });

    it('extracts Anthropic provider from "Claude"', () => {
      const result = parser.parse('cheapest Claude model');
      expect(result.filters.providers).toContain('anthropic');
    });

    it('extracts Google provider from "Gemini"', () => {
      const result = parser.parse('fastest Gemini model');
      expect(result.filters.providers).toContain('google');
    });

    it('extracts Meta provider from "Llama"', () => {
      const result = parser.parse('Llama model with large context');
      expect(result.filters.providers).toContain('meta-llama');
    });

    it('extracts DeepSeek provider', () => {
      const result = parser.parse('DeepSeek coding model');
      expect(result.filters.providers).toContain('deepseek');
    });

    it('extracts multiple providers', () => {
      const result = parser.parse('compare GPT and Claude');
      expect(result.filters.providers).toContain('openai');
      expect(result.filters.providers).toContain('anthropic');
    });
  });

  describe('intent detection', () => {
    it('detects comparison intent from "compare"', () => {
      const result = parser.parse('compare gpt-4o vs claude');
      expect(result.intent).toBe('compare');
    });

    it('detects comparison intent from "vs"', () => {
      const result = parser.parse('gpt-4o vs claude-3.5-sonnet');
      expect(result.intent).toBe('compare');
    });

    it('detects lookup intent from "what is"', () => {
      const result = parser.parse('what is o3-mini');
      expect(result.intent).toBe('lookup');
    });

    it('detects lookup intent from "info about"', () => {
      const result = parser.parse('info about claude-3.5-sonnet');
      expect(result.intent).toBe('lookup');
    });

    it('detects list intent from "list"', () => {
      const result = parser.parse('list all OpenAI models');
      expect(result.intent).toBe('list');
    });

    it('detects recommend intent from "best"', () => {
      const result = parser.parse('best model for coding');
      expect(result.intent).toBe('recommend');
    });

    it('defaults to recommend for ambiguous queries', () => {
      const result = parser.parse('coding model');
      expect(result.intent).toBe('recommend');
    });
  });

  describe('sort preference extraction', () => {
    it('sorts by price for "cheapest"', () => {
      const result = parser.parse('cheapest model');
      expect(result.sortBy).toBe('price');
      expect(result.sortOrder).toBe('asc');
    });

    it('sorts by speed for "fastest"', () => {
      const result = parser.parse('fastest model');
      expect(result.sortBy).toBe('speed');
      expect(result.sortOrder).toBe('desc');
    });

    it('sorts by context for "longest context"', () => {
      const result = parser.parse('model with longest context');
      expect(result.sortBy).toBe('context');
      expect(result.sortOrder).toBe('desc');
    });

    it('sorts by coding for coding-related queries', () => {
      const result = parser.parse('best model for programming');
      expect(result.sortBy).toBe('coding');
    });

    it('sorts by math for math-related queries', () => {
      const result = parser.parse('best model for mathematical reasoning');
      expect(result.sortBy).toBe('math');
    });

    it('defaults to intelligence', () => {
      const result = parser.parse('best model');
      expect(result.sortBy).toBe('intelligence');
    });
  });

  describe('model name extraction', () => {
    it('extracts gpt-4o', () => {
      const result = parser.parse('tell me about gpt-4o');
      expect(result.specificModels).toContain('gpt-4o');
    });

    it('extracts gpt-4o-mini', () => {
      const result = parser.parse('compare gpt-4o-mini to others');
      expect(result.specificModels).toContain('gpt-4o-mini');
    });

    it('extracts claude-3.5-sonnet', () => {
      const result = parser.parse('info on claude-3.5-sonnet');
      expect(result.specificModels.some((m) => m.includes('claude'))).toBe(true);
    });

    it('extracts multiple models', () => {
      const result = parser.parse('compare gpt-4o and claude-3.5-sonnet');
      expect(result.specificModels.length).toBeGreaterThanOrEqual(2);
    });

    it('sets compare intent for multiple models', () => {
      const result = parser.parse('gpt-4o and claude-3.5-sonnet');
      expect(result.intent).toBe('compare');
    });
  });

  describe('interpretation building', () => {
    it('builds interpretation string', () => {
      const parsed = parser.parse('best coding model under $5 from OpenAI');
      const interpretation = parser.buildInterpretation(parsed);

      expect(interpretation).toContain('Intent: recommend');
      expect(interpretation).toContain('Max price: $5');
      expect(interpretation).toContain('openai');
      expect(interpretation).toContain('coding');
    });
  });
});
