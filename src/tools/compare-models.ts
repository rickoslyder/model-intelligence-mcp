import type { CompareModelsArgs, ComparisonResult, ComparisonRow } from '../types/tool-schemas.js';
import type { UnifiedModel } from '../types/unified-model.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { compareStringsDeterministic, nonNegativeFinite } from '../core/ranking-policy.js';
import { isForbiddenKey, validateCompareModelsArgs } from '../core/validators.js';
import { ValidationError, unwrapValidation } from '../utils/errors.js';

export interface CompareModelsContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Compare multiple models side-by-side with deterministic winner tie-breaking.
 */
export async function compareModels(
  args: CompareModelsArgs,
  context: CompareModelsContext
): Promise<ComparisonResult> {
  const validated = unwrapValidation(validateCompareModelsArgs(args));
  const { modelService } = context;
  const { model_ids } = validated;
  const aspects = validated.aspects ?? ['all'];

  const models = await modelService.compareModels(model_ids);

  if (models.length < 2) {
    throw new ValidationError('At least 2 valid models required for comparison', 'model_ids');
  }

  const includeAll = aspects.includes('all');
  const includePricing = includeAll || aspects.includes('pricing');
  const includeCapabilities = includeAll || aspects.includes('capabilities');
  const includeBenchmarks = includeAll || aspects.includes('benchmarks');
  const includeSpeed = includeAll || aspects.includes('speed');

  const table: ComparisonRow[] = [];

  table.push(buildRow('Provider', models, (m) => m.provider));
  table.push(buildRow('Context Window', models, (m) => formatNumber(m.context_window)));
  table.push(buildRow('Max Output', models, (m) => formatNumber(m.max_output_tokens)));

  if (includePricing) {
    table.push(
      buildRow(
        'Input Price',
        models,
        (m) => `$${nonNegativeFinite(m.pricing.input, 0)}/1M`,
        (m) =>
          typeof m.pricing.input === 'number' &&
          Number.isFinite(m.pricing.input) &&
          m.pricing.input >= 0
            ? m.pricing.input
            : undefined,
        'lowest'
      )
    );
    table.push(
      buildRow(
        'Output Price',
        models,
        (m) => `$${nonNegativeFinite(m.pricing.output, 0)}/1M`,
        (m) =>
          typeof m.pricing.output === 'number' &&
          Number.isFinite(m.pricing.output) &&
          m.pricing.output >= 0
            ? m.pricing.output
            : undefined,
        'lowest'
      )
    );
  }

  if (includeCapabilities) {
    table.push(buildRow('Vision', models, (m) => m.capabilities.vision));
    table.push(buildRow('Function Calling', models, (m) => m.capabilities.function_calling));
    table.push(buildRow('JSON Mode', models, (m) => m.capabilities.json_mode));
    table.push(buildRow('Audio Input', models, (m) => m.capabilities.audio_input));
  }

  if (includeBenchmarks) {
    table.push(
      buildRow(
        'Intelligence Index',
        models,
        (m) => m.benchmarks?.intelligence_index ?? null,
        (m) => m.benchmarks?.intelligence_index,
        'highest'
      )
    );
    table.push(
      buildRow(
        'Coding Index',
        models,
        (m) => m.benchmarks?.coding_index ?? null,
        (m) => m.benchmarks?.coding_index,
        'highest'
      )
    );
    table.push(
      buildRow(
        'Math Index',
        models,
        (m) => m.benchmarks?.math_index ?? null,
        (m) => m.benchmarks?.math_index,
        'highest'
      )
    );
    table.push(
      buildRow(
        'Arena ELO',
        models,
        (m) => m.benchmarks?.arena_elo ?? null,
        (m) => m.benchmarks?.arena_elo,
        'highest'
      )
    );
  }

  if (includeSpeed) {
    table.push(
      buildRow(
        'Tokens/sec',
        models,
        (m) => m.speed?.tokens_per_second ?? null,
        (m) =>
          typeof m.speed?.tokens_per_second === 'number' &&
          Number.isFinite(m.speed.tokens_per_second) &&
          m.speed.tokens_per_second >= 0
            ? m.speed.tokens_per_second
            : undefined,
        'highest'
      )
    );
    table.push(
      buildRow(
        'Time to First Token',
        models,
        (m) => (m.speed?.ttft_ms !== undefined ? `${m.speed.ttft_ms}ms` : null),
        (m) =>
          typeof m.speed?.ttft_ms === 'number' &&
          Number.isFinite(m.speed.ttft_ms) &&
          m.speed.ttft_ms >= 0
            ? m.speed.ttft_ms
            : undefined,
        'lowest'
      )
    );
  }

  const summary = generateSummary(models, table);

  return {
    models,
    comparison_table: table,
    summary,
  };
}

function buildRow(
  aspect: string,
  models: readonly UnifiedModel[],
  valueExtractor: (m: UnifiedModel) => string | number | boolean | null,
  numericExtractor?: (m: UnifiedModel) => number | undefined,
  winCondition?: 'highest' | 'lowest'
): ComparisonRow {
  const values: Record<string, string | number | boolean | null> = {};

  for (const model of models) {
    if (!isForbiddenKey(model.id)) {
      values[model.id] = valueExtractor(model);
    }
  }

  let winner: string | undefined;

  if (numericExtractor && winCondition) {
    const candidates: { id: string; value: number }[] = [];
    for (const model of models) {
      const value = numericExtractor(model);
      if (typeof value === 'number' && Number.isFinite(value)) {
        candidates.push({ id: model.id, value });
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        const diff = winCondition === 'highest' ? b.value - a.value : a.value - b.value;
        if (diff !== 0) {
          return diff;
        }
        return compareStringsDeterministic(a.id, b.id);
      });

      winner = candidates[0].id;
    }
  }

  return { aspect, values, winner };
}

function formatNumber(n: number): string {
  const safe = nonNegativeFinite(n, 0);
  if (safe >= 1000000) {
    return `${(safe / 1000000).toFixed(1)}M`;
  }
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(0)}K`;
  }
  return safe.toString();
}

function generateSummary(models: readonly UnifiedModel[], table: readonly ComparisonRow[]): string {
  const parts: string[] = [];

  const priceWinner = table.find((r) => r.aspect === 'Output Price')?.winner;
  const intelligenceWinner = table.find((r) => r.aspect === 'Intelligence Index')?.winner;
  const codingWinner = table.find((r) => r.aspect === 'Coding Index')?.winner;
  const speedWinner = table.find((r) => r.aspect === 'Tokens/sec')?.winner;

  const getName = (id: string | undefined) =>
    models.find((m) => m.id === id)?.display_name ?? id;

  if (intelligenceWinner) {
    parts.push(`${getName(intelligenceWinner)} has the highest intelligence index`);
  }

  if (codingWinner && codingWinner !== intelligenceWinner) {
    parts.push(`${getName(codingWinner)} leads in coding benchmarks`);
  }

  if (priceWinner) {
    const model = models.find((m) => m.id === priceWinner);
    if (model) {
      parts.push(
        `${getName(priceWinner)} is most cost-effective at $${nonNegativeFinite(model.pricing.output, 0)}/1M output tokens`
      );
    }
  }

  if (speedWinner) {
    parts.push(`${getName(speedWinner)} offers the fastest inference`);
  }

  if (parts.length === 0) {
    return `Comparison of ${models.map((m) => m.display_name).join(', ')}.`;
  }

  return parts.join('. ') + '.';
}
