import type { CompareModelsArgs, ComparisonResult, ComparisonRow } from '../types/tool-schemas.js';
import type { UnifiedModel } from '../types/unified-model.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { ValidationError } from '../utils/errors.js';

export interface CompareModelsContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Compare multiple models side-by-side
 */
export async function compareModels(
  args: CompareModelsArgs,
  context: CompareModelsContext
): Promise<ComparisonResult> {
  const { modelService } = context;
  const { model_ids, aspects = ['all'] } = args;

  // Validate input
  if (!model_ids || model_ids.length < 2) {
    throw new ValidationError('At least 2 model_ids are required', 'model_ids');
  }

  if (model_ids.length > 5) {
    throw new ValidationError('Maximum 5 models for comparison', 'model_ids');
  }

  // Fetch all models
  const models = await modelService.compareModels(model_ids);

  if (models.length < 2) {
    throw new ValidationError('At least 2 valid models required for comparison', 'model_ids');
  }

  // Determine which aspects to include
  const includeAll = aspects.includes('all');
  const includePricing = includeAll || aspects.includes('pricing');
  const includeCapabilities = includeAll || aspects.includes('capabilities');
  const includeBenchmarks = includeAll || aspects.includes('benchmarks');
  const includeSpeed = includeAll || aspects.includes('speed');

  // Build comparison table
  const table: ComparisonRow[] = [];

  // Basic info (always included)
  table.push(buildRow('Provider', models, (m) => m.provider));
  table.push(buildRow('Context Window', models, (m) => formatNumber(m.context_window)));
  table.push(buildRow('Max Output', models, (m) => formatNumber(m.max_output_tokens)));

  // Pricing
  if (includePricing) {
    table.push(
      buildRow('Input Price', models, (m) => `$${m.pricing.input}/1M`, (m) => m.pricing.input, 'lowest')
    );
    table.push(
      buildRow('Output Price', models, (m) => `$${m.pricing.output}/1M`, (m) => m.pricing.output, 'lowest')
    );
  }

  // Capabilities
  if (includeCapabilities) {
    table.push(buildRow('Vision', models, (m) => m.capabilities.vision));
    table.push(buildRow('Function Calling', models, (m) => m.capabilities.function_calling));
    table.push(buildRow('JSON Mode', models, (m) => m.capabilities.json_mode));
    table.push(buildRow('Audio Input', models, (m) => m.capabilities.audio_input));
  }

  // Benchmarks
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

  // Speed
  if (includeSpeed) {
    table.push(
      buildRow(
        'Tokens/sec',
        models,
        (m) => m.speed?.tokens_per_second ?? null,
        (m) => m.speed?.tokens_per_second,
        'highest'
      )
    );
    table.push(
      buildRow(
        'Time to First Token',
        models,
        (m) => (m.speed?.ttft_ms ? `${m.speed.ttft_ms}ms` : null),
        (m) => m.speed?.ttft_ms,
        'lowest'
      )
    );
  }

  // Generate summary
  const summary = generateSummary(models, table);

  return {
    models,
    comparison_table: table,
    summary,
  };
}

/**
 * Build a comparison row
 */
function buildRow(
  aspect: string,
  models: UnifiedModel[],
  valueExtractor: (m: UnifiedModel) => string | number | boolean | null,
  numericExtractor?: (m: UnifiedModel) => number | undefined,
  winCondition?: 'highest' | 'lowest'
): ComparisonRow {
  const values: Record<string, string | number | boolean | null> = {};

  for (const model of models) {
    values[model.id] = valueExtractor(model);
  }

  let winner: string | undefined;

  if (numericExtractor && winCondition) {
    const candidates = models
      .map((m) => ({ id: m.id, value: numericExtractor(m) }))
      .filter((c) => c.value !== undefined);

    if (candidates.length > 0) {
      const sorted =
        winCondition === 'highest'
          ? candidates.sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
          : candidates.sort((a, b) => (a.value ?? 0) - (b.value ?? 0));

      winner = sorted[0].id;
    }
  }

  return { aspect, values, winner };
}

/**
 * Format large numbers for display
 */
function formatNumber(n: number): string {
  if (n >= 1000000) {
    return `${(n / 1000000).toFixed(1)}M`;
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(0)}K`;
  }
  return n.toString();
}

/**
 * Generate a natural language summary of the comparison
 */
function generateSummary(models: UnifiedModel[], table: ComparisonRow[]): string {
  const parts: string[] = [];

  // Find overall winners in key categories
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
      parts.push(`${getName(priceWinner)} is most cost-effective at $${model.pricing.output}/1M output tokens`);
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
