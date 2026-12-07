import type { PricingArgs, PricingResult, ModelPricingResult } from '../types/tool-schemas.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { convertUsdAmount } from '../core/ranking-policy.js';
import { validatePricingArgs } from '../core/validators.js';
import { unwrapValidation } from '../utils/errors.js';

export interface PricingContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Get pricing information for one or more models.
 */
export async function getModelPricing(
  args: PricingArgs,
  context: PricingContext
): Promise<PricingResult> {
  const validated = unwrapValidation(validatePricingArgs(args));
  const { modelService } = context;
  const { model_ids } = validated;
  const currency = validated.currency ?? 'USD';

  const results: ModelPricingResult[] = [];
  const notFound: string[] = [];

  for (const id of model_ids) {
    const model = await modelService.getModel(id);

    if (model) {
      results.push({
        model_id: model.id,
        display_name: model.display_name,
        provider: model.provider,
        input_cost_per_million: convertUsdAmount(model.pricing.input, currency),
        output_cost_per_million: convertUsdAmount(model.pricing.output, currency),
        image_cost:
          model.pricing.image !== undefined
            ? convertUsdAmount(model.pricing.image, currency)
            : undefined,
        request_cost:
          model.pricing.request !== undefined
            ? convertUsdAmount(model.pricing.request, currency)
            : undefined,
        source: model.sources.artificial_analysis ? 'artificial_analysis' : 'openrouter',
        last_updated: model.last_updated,
      });
    } else {
      notFound.push(id);
    }
  }

  return {
    pricing: results,
    not_found: notFound,
    currency,
  };
}
