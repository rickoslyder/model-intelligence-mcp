/**
 * Artificial Analysis API response types
 * Based on actual API response from /data/llms/models endpoint
 */

export interface AAModelResponse {
  id: string;                          // UUID
  name: string;                        // Display name e.g., "GPT-5 (high)"
  slug: string;                        // URL-friendly e.g., "gpt-5"
  release_date?: string;               // ISO date string
  model_creator: {
    id: string;
    name: string;                      // e.g., "OpenAI"
    slug: string;                      // e.g., "openai"
  };
  evaluations: {
    artificial_analysis_intelligence_index?: number | null;
    artificial_analysis_coding_index?: number | null;
    artificial_analysis_math_index?: number | null;
    mmlu_pro?: number | null;
    gpqa?: number | null;
    hle?: number | null;
    livecodebench?: number | null;
    scicode?: number | null;
    math_500?: number | null;
    aime?: number | null;
    aime_25?: number | null;
    ifbench?: number | null;
    lcr?: number | null;
    terminalbench_hard?: number | null;
    tau2?: number | null;
  };
  pricing: {
    price_1m_blended_3_to_1?: number;
    price_1m_input_tokens: number;
    price_1m_output_tokens: number;
  };
  median_output_tokens_per_second?: number;
  median_time_to_first_token_seconds?: number;
  median_time_to_first_answer_token?: number;
}

/**
 * OpenRouter API response types
 */

export interface ORModelResponse {
  id: string;                          // e.g., "anthropic/claude-3.5-sonnet"
  name: string;
  description?: string;
  context_length: number;
  pricing: {
    prompt: string;                    // Price per token as string
    completion: string;
    image?: string;
    request?: string;
  };
  top_provider?: {
    context_length?: number;
    max_completion_tokens?: number;
    is_moderated?: boolean;
  };
  architecture?: {
    modality?: string;                 // "text->text" | "text+image->text"
    tokenizer?: string;
    instruct_type?: string;
  };
  per_request_limits?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

export interface ORModelsListResponse {
  data: ORModelResponse[];
}
