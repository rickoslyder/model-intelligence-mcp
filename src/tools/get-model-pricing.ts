import type { PricingArgs, PricingResult, ModelPricingResult } from '../types/tool-schemas.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { ValidationError } from '../utils/errors.js';

export interface PricingContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Get pricing information for one or more models
 */
export async function getModelPricing(
  args: PricingArgs,
  context: PricingContext
): Promise<PricingResult> {
  const { modelService } = context;
  const { model_ids, currency = 'USD' } = args;

  // Validate input
  if (!model_ids || model_ids.length === 0) {
    throw new ValidationError('At least one model_id is required', 'model_ids');
  }

  if (model_ids.length > 50) {
    throw new ValidationError('Maximum 50 models per request', 'model_ids');
  }

  const results: ModelPricingResult[] = [];
  const notFound: string[] = [];

  for (const id of model_ids) {
    const model = await modelService.getModel(id);

    if (model) {
      const converted = convertCurrency(model.pricing, currency);

      results.push({
        model_id: model.id,
        display_name: model.display_name,
        provider: model.provider,
        input_cost_per_million: converted.input,
        output_cost_per_million: converted.output,
        image_cost: converted.image,
        request_cost: converted.request,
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

interface Pricing {
  input: number;
  output: number;
  image?: number;
  request?: number;
}

/**
 * Convert pricing to requested currency
 * Note: Currently only USD is supported, but structure allows for future expansion
 */
function convertCurrency(pricing: Pricing, currency: string): Pricing {
  // Exchange rates (would need real rates in production)
  const rates: Record<string, number> = {
    USD: 1,
    EUR: 0.92,
    GBP: 0.79,
  };

  const rate = rates[currency] ?? 1;

  return {
    input: Math.round(pricing.input * rate * 100) / 100,
    output: Math.round(pricing.output * rate * 100) / 100,
    image: pricing.image ? Math.round(pricing.image * rate * 100) / 100 : undefined,
    request: pricing.request ? Math.round(pricing.request * rate * 100) / 100 : undefined,
  };
}
