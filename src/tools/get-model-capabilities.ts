import type { CapabilitiesArgs, CapabilitiesResult } from '../types/tool-schemas.js';
import type { ModelService } from '../services/model-service.js';
import type { CacheManager } from '../cache/cache-manager.js';
import { ModelNotFoundError, ValidationError } from '../utils/errors.js';
import { idMapper } from '../utils/id-mapper.js';

export interface CapabilitiesContext {
  modelService: ModelService;
  cache: CacheManager;
}

/**
 * Get capability details for a specific model
 */
export async function getModelCapabilities(
  args: CapabilitiesArgs,
  context: CapabilitiesContext
): Promise<CapabilitiesResult> {
  const { modelService } = context;
  const { model_id } = args;

  // Validate input
  if (!model_id || model_id.trim().length === 0) {
    throw new ValidationError('model_id is required', 'model_id');
  }

  const model = await modelService.getModel(model_id);

  if (!model) {
    // Get suggestions for similar models
    const suggestions = idMapper.fuzzyMatch(model_id);
    throw new ModelNotFoundError(model_id, suggestions);
  }

  // Determine source based on data completeness
  let source: CapabilitiesResult['source'] = 'openrouter';
  if (model.sources.artificial_analysis && model.sources.openrouter) {
    source = 'merged';
  } else if (model.sources.artificial_analysis) {
    source = 'artificial_analysis';
  }

  return {
    model_id: model.id,
    display_name: model.display_name,
    provider: model.provider,
    context_window: {
      max_tokens: model.context_window,
      max_output_tokens: model.max_output_tokens,
    },
    modalities: {
      text_input: true, // All models support text input
      text_output: true, // All models support text output
      image_input: model.capabilities.vision,
      image_output: model.capabilities.image_output,
      audio_input: model.capabilities.audio_input,
      audio_output: model.capabilities.audio_output,
      video_input: false, // Not currently tracked
    },
    features: {
      function_calling: model.capabilities.function_calling,
      json_mode: model.capabilities.json_mode,
      streaming: model.capabilities.streaming,
      system_prompts: model.capabilities.system_prompts,
      logprobs: model.capabilities.logprobs,
    },
    training_cutoff: model.training_cutoff,
    release_date: model.release_date,
    source,
  };
}
