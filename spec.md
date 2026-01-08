<specification_planning>

## Analysis of Project Requirements

### 1. Core System Architecture and Key Workflows

**Architecture Type:** MCP (Model Context Protocol) Server - NOT a traditional web application

**Key Workflows:**
1. **Model Consultation Flow:**
   - Agent sends natural language query → Parse intent → Query cache → If miss, fetch from Artificial Analysis → Fallback to OpenRouter if needed → Normalize data → Return recommendation

2. **Data Aggregation Flow:**
   - Fetch from primary source (AA) → Enrich with secondary source (OR) → Normalize to unified schema → Cache with TTL

3. **Cache Management Flow:**
   - Check cache validity → Serve if valid → Background refresh if stale → Handle rate limits gracefully

**Critical Considerations:**
- MCP servers are stateless between tool calls but can maintain in-memory state during runtime
- Need to handle the 1k/day rate limit carefully - aggressive caching is essential
- Must normalize two different API response formats into a unified model

### 2. Project Structure and Organization

**MCP Server Structure (TypeScript):**
```
model-intelligence-mcp/
├── src/
│   ├── index.ts                 # MCP server entry point
│   ├── server.ts                # Server configuration and tool registration
│   ├── tools/                   # MCP tool implementations
│   ├── services/                # External API clients
│   ├── cache/                   # Caching layer
│   ├── types/                   # TypeScript interfaces
│   └── utils/                   # Helpers (parsing, normalization)
├── package.json
├── tsconfig.json
└── .env.example
```

**Challenges:**
- MCP SDK has specific patterns for tool registration
- Need to decide between stdio and HTTP transport (likely stdio for local agents)

### 3. Detailed Feature Specifications

**Features to Implement:**

1. **`consult_model_database` (Master Tool)**
   - Accepts natural language queries
   - Returns ranked model recommendations
   - Supports filtering by: price, speed, capability (coding/math/vision), provider

2. **`get_model_pricing`**
   - Returns input/output token costs for specific model(s)
   - Supports batch queries

3. **`get_model_capabilities`**
   - Returns context window, vision support, function calling, etc.

4. **`get_model_benchmarks`**
   - Returns Intelligence Index, Coding Index, Math Index, ELO ratings

5. **`list_models`**
   - Returns all available models with basic metadata
   - Supports filtering by provider

6. **`compare_models`**
   - Side-by-side comparison of 2+ models

**Edge Cases:**
- Model not found in either source
- API rate limit exceeded
- Partial data (model in OR but not AA)
- Stale cache during API outage

### 4. Database Schema Design → Data Models (In-Memory/Cache)

**No traditional database** - using in-memory cache with optional file persistence.

**Core Types:**
- `UnifiedModel` - Normalized model representation
- `PricingData` - Token costs
- `BenchmarkData` - Performance indices
- `CacheEntry<T>` - Generic cache wrapper with TTL

**Challenges:**
- Mapping between AA and OR model IDs (they differ)
- Handling missing fields gracefully

### 5. Server Actions and Integrations

**External APIs:**

1. **Artificial Analysis API**
   - Base URL: `https://artificialanalysis.ai/api/`
   - Endpoints: `/models`, `/providers`, `/benchmarks` (need to verify)
   - Auth: API key in header
   - Rate limit: 1,000 req/day

2. **OpenRouter API**
   - Base URL: `https://openrouter.ai/api/v1/`
   - Endpoints: `/models`
   - Auth: API key in header
   - Rate limit: More generous

**Challenges:**
- AA API documentation isn't public - may need to reverse-engineer or use their public data
- Need to handle API versioning

### 6. Design System and Component Architecture

**N/A** - This is a CLI/MCP server, no UI components.

### 7. Authentication and Authorization

**Not Clerk-based** - Simple API key management:
- Store API keys via environment variables
- Inject securely at runtime
- No user authentication (server-to-server)

### 8. Data Flow and State Management

**Data Flow:**
```
Agent Query → MCP Tool → Cache Check → [Cache Hit] → Return
                                    → [Cache Miss] → AA API → [Success] → Normalize → Cache → Return
                                                   → [Fail/Missing] → OR API → Normalize → Cache → Return
```

**State Management:**
- In-memory Map for cache
- Optional: Write-through to JSON file for persistence across restarts

### 9. Payment Implementation

**N/A** - No payment system required.

### 10. Analytics Implementation

**Minimal logging:**
- Cache hit/miss ratios
- API call counts
- Rate limit proximity warnings

### 11. Testing Strategy

**Unit Tests:**
- Data normalization functions
- Cache TTL logic
- Query parsing

**Integration Tests:**
- Mock API responses
- End-to-end tool execution

**Challenges:**
- Testing MCP tools requires MCP client or mock
- Rate limits make live API testing tricky

---

## Key Decisions

1. **Transport:** stdio (standard for local MCP servers)
2. **Cache:** In-memory Map with configurable TTL (default 4 hours)
3. **Persistence:** Optional JSON file cache for restarts
4. **Model ID Strategy:** Use OpenRouter IDs as canonical, maintain mapping to AA IDs
5. **Query Parsing:** Simple keyword extraction + structured filters (avoid full NLP)

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| AA API undocumented | High | Reverse-engineer from their website, implement graceful degradation |
| Rate limit exhaustion | High | Aggressive caching, request batching, rate limit tracking |
| Model ID mismatch | Medium | Maintain canonical ID mapping, fuzzy matching |
| Cache staleness | Low | Background refresh, manual invalidation tool |

</specification_planning>

---

# Model Intelligence MCP Server - Technical Specification

## 1. System Overview

### 1.1 Core Purpose and Value Proposition

The Model Intelligence MCP Server provides AI agents and LLMs with a dynamic, queryable database of AI model capabilities, pricing, and benchmarks. It solves the "stale knowledge" problem where models lack information about AI systems released after their training cutoff.

**Value Proposition:**
- Single source of truth for model metadata across providers
- Natural language query interface for model recommendations
- Real-time pricing and capability data
- Intelligent fallback ensuring maximum coverage

### 1.2 Key Workflows

#### Primary Workflow: Model Consultation

```
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│ Agent Query │────▶│ Parse Intent │────▶│ Check Cache │
└─────────────┘     └──────────────┘     └──────┬──────┘
                                                 │
                    ┌────────────────────────────┼────────────────────────────┐
                    │ Cache Hit                  │ Cache Miss                 │
                    ▼                            ▼                            │
           ┌────────────────┐          ┌─────────────────┐                   │
           │ Return Cached  │          │ Fetch from AA   │                   │
           │ Recommendation │          │ API             │                   │
           └────────────────┘          └────────┬────────┘                   │
                                                │                            │
                                   ┌────────────┴────────────┐               │
                                   │ Success      │ Fail/404 │               │
                                   ▼              ▼          │               │
                          ┌──────────────┐  ┌──────────────┐ │               │
                          │ Normalize &  │  │ Fallback to  │ │               │
                          │ Cache        │  │ OpenRouter   │ │               │
                          └──────────────┘  └──────────────┘ │               │
                                                             │               │
                                                             ▼               │
                                                    ┌────────────────┐       │
                                                    │ Return Result  │◀──────┘
                                                    └────────────────┘
```

#### Data Aggregation Workflow

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│ Startup / TTL   │────▶│ Fetch AA Models │────▶│ Fetch OR Models │
│ Expiry          │     │ + Benchmarks    │     │ (Enrichment)    │
└─────────────────┘     └─────────────────┘     └────────┬────────┘
                                                         │
                                                         ▼
                        ┌─────────────────┐     ┌─────────────────┐
                        │ Store in Cache  │◀────│ Normalize &     │
                        │ with TTL        │     │ Merge Data      │
                        └─────────────────┘     └─────────────────┘
```

### 1.3 System Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        MCP Server                                │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │                     Tool Layer                             │  │
│  │  ┌─────────────┐ ┌─────────────┐ ┌─────────────────────┐  │  │
│  │  │ consult_    │ │ get_model_  │ │ get_model_          │  │  │
│  │  │ model_db    │ │ pricing     │ │ capabilities        │  │  │
│  │  └─────────────┘ └─────────────┘ └─────────────────────┘  │  │
│  │  ┌─────────────┐ ┌─────────────┐ ┌─────────────────────┐  │  │
│  │  │ get_model_  │ │ list_       │ │ compare_            │  │  │
│  │  │ benchmarks  │ │ models      │ │ models              │  │  │
│  │  └─────────────┘ └─────────────┘ └─────────────────────┘  │  │
│  └───────────────────────────────────────────────────────────┘  │
│                              │                                   │
│  ┌───────────────────────────▼───────────────────────────────┐  │
│  │                   Service Layer                            │  │
│  │  ┌─────────────────┐  ┌─────────────────┐                 │  │
│  │  │ ModelService    │  │ QueryParser     │                 │  │
│  │  │ (aggregation)   │  │ (NL → filters)  │                 │  │
│  │  └─────────────────┘  └─────────────────┘                 │  │
│  └───────────────────────────────────────────────────────────┘  │
│                              │                                   │
│  ┌───────────────────────────▼───────────────────────────────┐  │
│  │                   Cache Layer                              │  │
│  │  ┌─────────────────────────────────────────────────────┐  │  │
│  │  │ CacheManager (in-memory Map + optional persistence) │  │  │
│  │  └─────────────────────────────────────────────────────┘  │  │
│  └───────────────────────────────────────────────────────────┘  │
│                              │                                   │
│  ┌───────────────────────────▼───────────────────────────────┐  │
│  │                   API Client Layer                         │  │
│  │  ┌─────────────────┐  ┌─────────────────┐                 │  │
│  │  │ ArtificialAnaly │  │ OpenRouterClient│                 │  │
│  │  │ sisClient       │  │                 │                 │  │
│  │  └─────────────────┘  └─────────────────┘                 │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                              │
              ┌───────────────┴───────────────┐
              ▼                               ▼
    ┌─────────────────┐             ┌─────────────────┐
    │ Artificial      │             │ OpenRouter      │
    │ Analysis API    │             │ API             │
    └─────────────────┘             └─────────────────┘
```

---

## 2. Project Structure

```
model-intelligence-mcp/
├── src/
│   ├── index.ts                      # Entry point, stdio transport setup
│   ├── server.ts                     # MCP server instance & tool registration
│   │
│   ├── tools/                        # MCP tool implementations
│   │   ├── index.ts                  # Tool exports
│   │   ├── consult-model-database.ts # Master consultation tool
│   │   ├── get-model-pricing.ts      # Pricing retrieval
│   │   ├── get-model-capabilities.ts # Capability retrieval
│   │   ├── get-model-benchmarks.ts   # Benchmark retrieval
│   │   ├── list-models.ts            # Model listing with filters
│   │   └── compare-models.ts         # Side-by-side comparison
│   │
│   ├── services/                     # Business logic layer
│   │   ├── model-service.ts          # Core aggregation & recommendation logic
│   │   ├── query-parser.ts           # Natural language query parsing
│   │   └── ranking-engine.ts         # Model scoring & ranking algorithms
│   │
│   ├── clients/                      # External API clients
│   │   ├── artificial-analysis.ts    # AA API client
│   │   ├── openrouter.ts             # OpenRouter API client
│   │   └── base-client.ts            # Shared HTTP client with retry logic
│   │
│   ├── cache/                        # Caching infrastructure
│   │   ├── cache-manager.ts          # Main cache orchestration
│   │   ├── memory-store.ts           # In-memory Map implementation
│   │   └── file-store.ts             # Optional JSON persistence
│   │
│   ├── types/                        # TypeScript type definitions
│   │   ├── index.ts                  # Re-exports
│   │   ├── unified-model.ts          # Normalized model schema
│   │   ├── api-responses.ts          # External API response types
│   │   ├── tool-schemas.ts           # MCP tool input/output schemas
│   │   └── cache.ts                  # Cache entry types
│   │
│   ├── utils/                        # Utility functions
│   │   ├── normalizers.ts            # Data normalization (AA → Unified, OR → Unified)
│   │   ├── id-mapper.ts              # Model ID mapping between sources
│   │   ├── rate-limiter.ts           # Rate limit tracking
│   │   └── logger.ts                 # Structured logging
│   │
│   └── config/                       # Configuration
│       ├── index.ts                  # Config loader
│       └── defaults.ts               # Default values
│
├── tests/
│   ├── unit/
│   │   ├── services/
│   │   ├── utils/
│   │   └── cache/
│   ├── integration/
│   │   └── tools/
│   └── fixtures/                     # Mock API responses
│       ├── aa-models.json
│       └── or-models.json
│
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── .env.example
├── .gitignore
└── README.md
```

### 2.1 Key File Responsibilities

| File | Responsibility |
|------|----------------|
| `src/index.ts` | Bootstrap MCP server with stdio transport |
| `src/server.ts` | Register all tools, initialize services |
| `src/services/model-service.ts` | Central hub for all model data operations |
| `src/cache/cache-manager.ts` | TTL management, cache invalidation, persistence |
| `src/clients/artificial-analysis.ts` | Handle AA API calls with rate limit awareness |
| `src/utils/normalizers.ts` | Transform disparate API formats to unified schema |

---

## 3. Feature Specification

### 3.1 `consult_model_database` (Master Tool)

**User Story:**  
As an AI agent, I want to query for model recommendations using natural language so that I can select the optimal model for my current task without hardcoding model names.

**Tool Definition:**

```typescript
{
  name: "consult_model_database",
  description: "Query the model database with natural language to get recommendations. Supports filtering by price, speed, capabilities (coding, math, vision), and provider. Returns ranked models matching your criteria.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Natural language query describing your requirements. Examples: 'best coding model under $3/1M tokens', 'fastest model with vision support', 'cheapest Claude model'"
      },
      limit: {
        type: "number",
        description: "Maximum number of models to return (default: 5, max: 20)",
        default: 5
      },
      include_reasoning: {
        type: "boolean",
        description: "Include explanation of why each model was recommended",
        default: true
      }
    },
    required: ["query"]
  }
}
```

**Implementation Steps:**

1. **Parse Query** (`QueryParser.parse(query)`)
   - Extract intent: `recommendation | comparison | lookup`
   - Extract filters:
     - Price constraints: `under $X`, `cheapest`, `budget`
     - Speed constraints: `fastest`, `low latency`, `quick`
     - Capability requirements: `coding`, `math`, `vision`, `function calling`
     - Provider filters: `OpenAI`, `Anthropic`, `Google`, etc.
     - Specific model mentions: `gpt-4`, `claude`, `o3-mini`

2. **Build Filter Object:**
   ```typescript
   interface ParsedQuery {
     intent: 'recommend' | 'compare' | 'lookup';
     filters: {
       maxPricePerMillion?: number;  // USD
       minContextWindow?: number;
       requiredCapabilities?: ('vision' | 'coding' | 'function_calling')[];
       providers?: string[];
       excludeProviders?: string[];
       sortBy?: 'price' | 'speed' | 'intelligence' | 'coding_score';
       sortOrder?: 'asc' | 'desc';
     };
     specificModels?: string[];  // If user mentioned specific models
   }
   ```

3. **Fetch Models** (`ModelService.getModels(filters)`)
   - Check cache for valid data
   - If cache miss, fetch from AA API
   - Merge with OR data for coverage

4. **Rank Models** (`RankingEngine.rank(models, parsedQuery)`)
   - Apply filter criteria
   - Score remaining models based on query intent
   - Sort by computed score

5. **Format Response:**
   ```typescript
   interface ConsultationResult {
     recommendations: {
       rank: number;
       model_id: string;
       display_name: string;
       provider: string;
       pricing: { input: number; output: number };  // per 1M tokens
       scores: {
         intelligence_index?: number;
         coding_index?: number;
         math_index?: number;
       };
       reasoning?: string;
     }[];
     query_interpretation: string;  // "Looking for: coding model, max $5/1M, any provider"
     data_freshness: string;        // "Data from 2 hours ago"
     total_models_evaluated: number;
   }
   ```

**Error Handling:**

| Scenario | Response |
|----------|----------|
| Unparseable query | Return helpful error with query examples |
| No models match filters | Relax filters progressively, explain relaxation |
| API unavailable + cache expired | Return stale cache data with warning |
| Rate limit hit | Return cached data, log warning |

**Edge Cases:**

- **Ambiguous queries** ("best model"): Default to intelligence index ranking
- **Contradictory filters** ("cheapest premium model"): Prioritize explicit constraints
- **Unknown model names**: Fuzzy match against known IDs, suggest corrections
- **Future models**: If model not found, return "not yet indexed" with OpenRouter fallback attempt

---

### 3.2 `get_model_pricing`

**User Story:**  
As a developer, I want to retrieve exact pricing for specific models so that I can calculate costs for my application.

**Tool Definition:**

```typescript
{
  name: "get_model_pricing",
  description: "Get detailed pricing information for one or more models. Returns input/output token costs and any additional fees.",
  inputSchema: {
    type: "object",
    properties: {
      model_ids: {
        type: "array",
        items: { type: "string" },
        description: "Model IDs to look up (OpenRouter format preferred, e.g., 'anthropic/claude-3.5-sonnet')"
      },
      currency: {
        type: "string",
        enum: ["USD", "EUR", "GBP"],
        default: "USD"
      }
    },
    required: ["model_ids"]
  }
}
```

**Implementation:**

```typescript
async function getModelPricing(
  modelIds: string[],
  currency: string = 'USD'
): Promise<PricingResult> {
  const results: ModelPricing[] = [];
  const notFound: string[] = [];

  for (const id of modelIds) {
    // 1. Check cache
    const cached = cache.get(`pricing:${id}`);
    if (cached && !cached.isExpired()) {
      results.push(cached.data);
      continue;
    }

    // 2. Try Artificial Analysis
    let pricing = await aaClient.getModelPricing(id);
    
    // 3. Fallback to OpenRouter
    if (!pricing) {
      pricing = await orClient.getModelPricing(id);
    }

    if (pricing) {
      const converted = convertCurrency(pricing, currency);
      cache.set(`pricing:${id}`, converted, TTL.PRICING);
      results.push(converted);
    } else {
      notFound.push(id);
    }
  }

  return {
    pricing: results,
    not_found: notFound,
    currency,
    data_source: results.map(r => r.source) // 'artificial_analysis' | 'openrouter'
  };
}
```

**Response Schema:**

```typescript
interface PricingResult {
  pricing: {
    model_id: string;
    display_name: string;
    provider: string;
    input_cost_per_million: number;
    output_cost_per_million: number;
    image_cost?: number;        // Per image for vision models
    request_cost?: number;      // Fixed per-request fee if applicable
    source: 'artificial_analysis' | 'openrouter';
    last_updated: string;       // ISO timestamp
  }[];
  not_found: string[];
  currency: string;
}
```

---

### 3.3 `get_model_capabilities`

**Tool Definition:**

```typescript
{
  name: "get_model_capabilities",
  description: "Get capability details for a model including context window, supported features, and modalities.",
  inputSchema: {
    type: "object",
    properties: {
      model_id: {
        type: "string",
        description: "Model ID to look up"
      }
    },
    required: ["model_id"]
  }
}
```

**Response Schema:**

```typescript
interface CapabilitiesResult {
  model_id: string;
  display_name: string;
  provider: string;
  context_window: {
    max_tokens: number;
    max_output_tokens: number;
  };
  modalities: {
    text_input: boolean;
    text_output: boolean;
    image_input: boolean;
    image_output: boolean;
    audio_input: boolean;
    audio_output: boolean;
    video_input: boolean;
  };
  features: {
    function_calling: boolean;
    json_mode: boolean;
    streaming: boolean;
    system_prompts: boolean;
    logprobs: boolean;
  };
  training_cutoff?: string;    // "2024-04" if known
  release_date?: string;
  source: 'artificial_analysis' | 'openrouter' | 'merged';
}
```

---

### 3.4 `get_model_benchmarks`

**Tool Definition:**

```typescript
{
  name: "get_model_benchmarks",
  description: "Get benchmark scores and performance indices for a model. Includes Intelligence Index, Coding Index, Math Index, and arena ELO ratings from Artificial Analysis.",
  inputSchema: {
    type: "object",
    properties: {
      model_id: {
        type: "string",
        description: "Model ID to look up"
      },
      benchmarks: {
        type: "array",
        items: {
          type: "string",
          enum: ["intelligence", "coding", "math", "arena_elo", "speed", "all"]
        },
        description: "Which benchmarks to include (default: all)",
        default: ["all"]
      }
    },
    required: ["model_id"]
  }
}
```

**Response Schema:**

```typescript
interface BenchmarkResult {
  model_id: string;
  display_name: string;
  provider: string;
  indices: {
    intelligence_index?: number;  // 0-100 scale
    coding_index?: number;
    math_index?: number;
  };
  arena_ratings: {
    overall_elo?: number;
    coding_elo?: number;
    hard_prompts_elo?: number;
  };
  speed_metrics: {
    tokens_per_second?: number;
    time_to_first_token_ms?: number;
    latency_p50_ms?: number;
    latency_p95_ms?: number;
  };
  raw_benchmarks?: {
    mmlu?: number;
    humaneval?: number;
    gsm8k?: number;
    math?: number;
    // ... other benchmarks as available
  };
  data_freshness: string;
  source: 'artificial_analysis';  // Benchmarks only from AA
}
```

---

### 3.5 `list_models`

**Tool Definition:**

```typescript
{
  name: "list_models",
  description: "List all available models with optional filtering. Returns basic metadata for each model.",
  inputSchema: {
    type: "object",
    properties: {
      provider: {
        type: "string",
        description: "Filter by provider (e.g., 'openai', 'anthropic', 'google')"
      },
      capability: {
        type: "string",
        enum: ["vision", "function_calling", "json_mode", "streaming"],
        description: "Filter by required capability"
      },
      min_context: {
        type: "number",
        description: "Minimum context window size in tokens"
      },
      max_price: {
        type: "number",
        description: "Maximum price per 1M output tokens in USD"
      },
      sort_by: {
        type: "string",
        enum: ["name", "price", "context_window", "intelligence_index", "release_date"],
        default: "intelligence_index"
      },
      limit: {
        type: "number",
        default: 50,
        description: "Maximum number of models to return"
      }
    }
  }
}
```

**Response Schema:**

```typescript
interface ListModelsResult {
  models: {
    model_id: string;
    display_name: string;
    provider: string;
    context_window: number;
    pricing: {
      input: number;
      output: number;
    };
    intelligence_index?: number;
    capabilities: string[];  // ['vision', 'function_calling', ...]
  }[];
  total_count: number;
  filters_applied: Record<string, any>;
  data_freshness: string;
}
```

---

### 3.6 `compare_models`

**Tool Definition:**

```typescript
{
  name: "compare_models",
  description: "Compare two or more models side-by-side across pricing, capabilities, and benchmarks.",
  inputSchema: {
    type: "object",
    properties: {
      model_ids: {
        type: "array",
        items: { type: "string" },
        minItems: 2,
        maxItems: 5,
        description: "Models to compare"
      },
      aspects: {
        type: "array",
        items: {
          type: "string",
          enum: ["pricing", "capabilities", "benchmarks", "speed", "all"]
        },
        default: ["all"]
      }
    },
    required: ["model_ids"]
  }
}
```

**Response Schema:**

```typescript
interface ComparisonResult {
  models: UnifiedModel[];
  comparison_table: {
    aspect: string;
    values: Record<string, string | number | boolean>;  // model_id -> value
    winner?: string;  // model_id with best value
  }[];
  summary: string;  // "Claude 3.5 Sonnet offers better coding performance at lower cost..."
}
```

---

## 4. Data Schema

### 4.1 Unified Model Schema

This is the normalized representation used internally and returned to clients.

```typescript
/**
 * Canonical model representation merging AA and OR data
 */
interface UnifiedModel {
  // Identifiers
  id: string;                          // Canonical ID (OpenRouter format)
  aa_id?: string;                      // Artificial Analysis ID if different
  slug: string;                        // URL-friendly name
  
  // Basic Info
  display_name: string;
  provider: string;
  provider_display_name: string;
  description?: string;
  
  // Pricing (USD per 1M tokens)
  pricing: {
    input: number;
    output: number;
    image?: number;                    // Per image
    request?: number;                  // Per request
    currency: 'USD';
  };
  
  // Context & Limits
  context_window: number;
  max_output_tokens: number;
  
  // Capabilities
  capabilities: {
    vision: boolean;
    function_calling: boolean;
    json_mode: boolean;
    streaming: boolean;
    system_prompts: boolean;
    logprobs: boolean;
    audio_input: boolean;
    audio_output: boolean;
    image_output: boolean;
  };
  
  // Benchmarks (from AA only)
  benchmarks?: {
    intelligence_index?: number;
    coding_index?: number;
    math_index?: number;
    arena_elo?: number;
    coding_elo?: number;
  };
  
  // Speed Metrics (from AA)
  speed?: {
    tokens_per_second?: number;
    ttft_ms?: number;                  // Time to first token
    latency_p50_ms?: number;
    latency_p95_ms?: number;
  };
  
  // Metadata
  release_date?: string;
  training_cutoff?: string;
  is_deprecated: boolean;
  
  // Data Source Tracking
  sources: {
    artificial_analysis: boolean;
    openrouter: boolean;
  };
  last_updated: string;                // ISO timestamp
}
```

### 4.2 Cache Entry Schema

```typescript
interface CacheEntry<T> {
  data: T;
  created_at: number;         // Unix timestamp ms
  expires_at: number;         // Unix timestamp ms
  source: 'artificial_analysis' | 'openrouter' | 'merged';
  etag?: string;              // For conditional requests
}

interface CacheMetadata {
  last_full_refresh: number;
  aa_requests_today: number;
  aa_requests_reset_at: number;  // Midnight UTC
  total_models: number;
  cache_hits: number;
  cache_misses: number;
}
```

### 4.3 API Response Types

**Artificial Analysis Response (inferred):**

```typescript
interface AAModelResponse {
  id: string;
  name: string;
  provider: {
    id: string;
    name: string;
  };
  pricing: {
    input_tokens: number;      // per 1M
    output_tokens: number;
  };
  context_length: number;
  capabilities: string[];
  benchmarks: {
    intelligence_index: number;
    coding_index: number;
    math_index: number;
  };
  performance: {
    throughput: number;
    latency_p50: number;
    latency_p95: number;
  };
  updated_at: string;
}
```

**OpenRouter Response:**

```typescript
interface ORModelResponse {
  id: string;                          // e.g., "anthropic/claude-3.5-sonnet"
  name: string;
  description: string;
  context_length: number;
  pricing: {
    prompt: string;                    // Price per token as string
    completion: string;
    image: string;
    request: string;
  };
  top_provider: {
    context_length: number;
    max_completion_tokens: number;
    is_moderated: boolean;
  };
  architecture: {
    modality: string;                  // "text->text" | "text+image->text"
    tokenizer: string;
    instruct_type: string;
  };
}
```

### 4.4 Model ID Mapping

```typescript
/**
 * Mapping between different ID formats
 * Key: Canonical ID (OpenRouter format)
 * Value: Alternative IDs
 */
const MODEL_ID_MAP: Record<string, { aa_id?: string; aliases: string[] }> = {
  'anthropic/claude-3.5-sonnet': {
    aa_id: 'claude-3-5-sonnet',
    aliases: ['claude-3.5-sonnet', 'claude-sonnet-3.5']
  },
  'openai/gpt-4o': {
    aa_id: 'gpt-4o',
    aliases: ['gpt4o', 'gpt-4-o']
  },
  // ... etc
};
```

---

## 5. Server Actions

### 5.1 External API Integrations

#### 5.1.1 Artificial Analysis Client

```typescript
// src/clients/artificial-analysis.ts

interface AAClientConfig {
  apiKey: string;
  baseUrl: string;           // https://api.artificialanalysis.ai/v1
  timeout: number;           // 10000ms default
  maxRetries: number;        // 3
}

class ArtificialAnalysisClient {
  private rateLimiter: RateLimiter;
  private config: AAClientConfig;

  constructor(config: AAClientConfig) {
    this.config = config;
    this.rateLimiter = new RateLimiter({
      maxRequests: 1000,
      windowMs: 24 * 60 * 60 * 1000,  // 24 hours
      warningThreshold: 900
    });
  }

  /**
   * Fetch all models with their metadata
   */
  async getModels(): Promise<AAModelResponse[]> {
    await this.rateLimiter.acquire();
    
    const response = await fetch(`${this.config.baseUrl}/models`, {
      headers: {
        'Authorization': `Bearer ${this.config.apiKey}`,
        'Accept': 'application/json'
      }
    });

    if (response.status === 429) {
      throw new RateLimitError('AA daily limit exceeded');
    }

    if (!response.ok) {
      throw new APIError(`AA API error: ${response.status}`);
    }

    return response.json();
  }

  /**
   * Fetch benchmarks for all models
   */
  async getBenchmarks(): Promise<AABenchmarkResponse[]> {
    await this.rateLimiter.acquire();
    // Similar implementation
  }

  /**
   * Get single model by ID
   */
  async getModel(id: string): Promise<AAModelResponse | null> {
    await this.rateLimiter.acquire();
    
    try {
      const response = await fetch(`${this.config.baseUrl}/models/${id}`, {
        headers: {
          'Authorization': `Bearer ${this.config.apiKey}`,
          'Accept': 'application/json'
        }
      });

      if (response.status === 404) {
        return null;
      }

      if (!response.ok) {
        throw new APIError(`AA API error: ${response.status}`);
      }

      return response.json();
    } catch (error) {
      if (error instanceof RateLimitError) throw error;
      return null;
    }
  }

  /**
   * Check remaining quota
   */
  getRemainingQuota(): { remaining: number; resetsAt: Date } {
    return this.rateLimiter.getStatus();
  }
}
```

#### 5.1.2 OpenRouter Client

```typescript
// src/clients/openrouter.ts

interface ORClientConfig {
  apiKey?: string;           // Optional - models endpoint is public
  baseUrl: string;           // https://openrouter.ai/api/v1
  timeout: number;
}

class OpenRouterClient {
  private config: ORClientConfig;
  private modelsCache: ORModelResponse[] | null = null;
  private lastFetch: number = 0;

  constructor(config: ORClientConfig) {
    this.config = config;
  }

  /**
   * Fetch all available models
   * OpenRouter's /models endpoint is public and has generous limits
   */
  async getModels(forceRefresh = false): Promise<ORModelResponse[]> {
    const cacheAge = Date.now() - this.lastFetch;
    const cacheValid = cacheAge < 60 * 60 * 1000; // 1 hour

    if (this.modelsCache && cacheValid && !forceRefresh) {
      return this.modelsCache;
    }

    const response = await fetch(`${this.config.baseUrl}/models`, {
      headers: {
        'Accept': 'application/json',
        ...(this.config.apiKey && { 'Authorization': `Bearer ${this.config.apiKey}` })
      }
    });

    if (!response.ok) {
      throw new APIError(`OpenRouter API error: ${response.status}`);
    }

    const data = await response.json();
    this.modelsCache = data.data;
    this.lastFetch = Date.now();
    
    return this.modelsCache;
  }

  /**
   * Get single model by ID
   */
  async getModel(id: string): Promise<ORModelResponse | null> {
    const models = await this.getModels();
    return models.find(m => m.id === id) || null;
  }
}
```

### 5.2 Data Normalization

```typescript
// src/utils/normalizers.ts

/**
 * Convert Artificial Analysis model to unified format
 */
function normalizeAAModel(aa: AAModelResponse): UnifiedModel {
  return {
    id: mapAAIdToCanonical(aa.id),
    aa_id: aa.id,
    slug: slugify(aa.name),
    display_name: aa.name,
    provider: extractProvider(aa.provider.id),
    provider_display_name: aa.provider.name,
    
    pricing: {
      input: aa.pricing.input_tokens,
      output: aa.pricing.output_tokens,
      currency: 'USD'
    },
    
    context_window: aa.context_length,
    max_output_tokens: inferMaxOutput(aa),
    
    capabilities: {
      vision: aa.capabilities.includes('vision'),
      function_calling: aa.capabilities.includes('function_calling'),
      json_mode: aa.capabilities.includes('json_mode'),
      streaming: true, // Assume true
      system_prompts: true,
      logprobs: aa.capabilities.includes('logprobs'),
      audio_input: aa.capabilities.includes('audio_input'),
      audio_output: aa.capabilities.includes('audio_output'),
      image_output: aa.capabilities.includes('image_output')
    },
    
    benchmarks: {
      intelligence_index: aa.benchmarks?.intelligence_index,
      coding_index: aa.benchmarks?.coding_index,
      math_index: aa.benchmarks?.math_index
    },
    
    speed: {
      tokens_per_second: aa.performance?.throughput,
      latency_p50_ms: aa.performance?.latency_p50,
      latency_p95_ms: aa.performance?.latency_p95
    },
    
    is_deprecated: false,
    sources: { artificial_analysis: true, openrouter: false },
    last_updated: aa.updated_at
  };
}

/**
 * Convert OpenRouter model to unified format
 */
function normalizeORModel(or: ORModelResponse): UnifiedModel {
  const modality = or.architecture?.modality || 'text->text';
  
  return {
    id: or.id,
    slug: slugify(or.name),
    display_name: or.name,
    provider: or.id.split('/')[0],
    provider_display_name: capitalizeProvider(or.id.split('/')[0]),
    description: or.description,
    
    pricing: {
      input: parseORPrice(or.pricing.prompt),
      output: parseORPrice(or.pricing.completion),
      image: parseORPrice(or.pricing.image) || undefined,
      request: parseORPrice(or.pricing.request) || undefined,
      currency: 'USD'
    },
    
    context_window: or.context_length,
    max_output_tokens: or.top_provider?.max_completion_tokens || inferMaxOutput(or),
    
    capabilities: {
      vision: modality.includes('image->'),
      function_calling: inferFunctionCalling(or),
      json_mode: inferJsonMode(or),
      streaming: true,
      system_prompts: true,
      logprobs: false, // Not provided by OR
      audio_input: modality.includes('audio'),
      audio_output: false,
      image_output: modality.includes('->image')
    },
    
    // No benchmarks from OR
    benchmarks: undefined,
    speed: undefined,
    
    is_deprecated: false,
    sources: { artificial_analysis: false, openrouter: true },
    last_updated: new Date().toISOString()
  };
}

/**
 * Merge AA and OR data, preferring AA for benchmarks/speed
 */
function mergeModelData(aa: UnifiedModel | null, or: UnifiedModel | null): UnifiedModel {
  if (!aa && !or) throw new Error('At least one source required');
  if (!aa) return or!;
  if (!or) return aa;

  return {
    ...or,  // OR has more consistent IDs
    ...aa,  // AA has better data quality
    id: or.id,  // Always use OR ID as canonical
    aa_id: aa.aa_id,
    pricing: aa.pricing,  // Prefer AA pricing (more accurate)
    benchmarks: aa.benchmarks,
    speed: aa.speed,
    sources: { artificial_analysis: true, openrouter: true },
    last_updated: new Date().toISOString()
  };
}

/**
 * Parse OpenRouter price string to number per 1M tokens
 */
function parseORPrice(priceStr: string): number {
  const perToken = parseFloat(priceStr);
  return perToken * 1_000_000;
}
```

### 5.3 Model Service

```typescript
// src/services/model-service.ts

class ModelService {
  private aaClient: ArtificialAnalysisClient;
  private orClient: OpenRouterClient;
  private cache: CacheManager;
  private idMapper: IDMapper;

  constructor(deps: {
    aaClient: ArtificialAnalysisClient;
    orClient: OpenRouterClient;
    cache: CacheManager;
  }) {
    this.aaClient = deps.aaClient;
    this.orClient = deps.orClient;
    this.cache = deps.cache;
    this.idMapper = new IDMapper();
  }

  /**
   * Get all models with full data
   */
  async getAllModels(forceRefresh = false): Promise<UnifiedModel[]> {
    const cacheKey = 'all_models';
    
    if (!forceRefresh) {
      const cached = this.cache.get<UnifiedModel[]>(cacheKey);
      if (cached) return cached;
    }

    // Fetch from both sources in parallel
    const [aaModels, orModels] = await Promise.all([
      this.fetchAAModels(),
      this.fetchORModels()
    ]);

    // Build lookup maps
    const aaMap = new Map(aaModels.map(m => [m.id, m]));
    const orMap = new Map(orModels.map(m => [m.id, m]));

    // Merge: Start with OR (better coverage), enrich with AA
    const merged: UnifiedModel[] = [];
    const processedIds = new Set<string>();

    for (const [orId, orModel] of orMap) {
      const aaId = this.idMapper.orToAA(orId);
      const aaModel = aaId ? aaMap.get(aaId) : null;
      
      merged.push(mergeModelData(aaModel || null, orModel));
      processedIds.add(orId);
      if (aaId) processedIds.add(aaId);
    }

    // Add AA-only models
    for (const [aaId, aaModel] of aaMap) {
      const orId = this.idMapper.aaToOR(aaId);
      if (!processedIds.has(aaId) && (!orId || !processedIds.has(orId))) {
        merged.push(aaModel);
      }
    }

    this.cache.set(cacheKey, merged, TTL.MODELS);
    return merged;
  }

  /**
   * Get single model by ID (tries multiple ID formats)
   */
  async getModel(id: string): Promise<UnifiedModel | null> {
    const cacheKey = `model:${id}`;
    
    const cached = this.cache.get<UnifiedModel>(cacheKey);
    if (cached) return cached;

    // Try canonical ID first
    const allModels = await this.getAllModels();
    let model = allModels.find(m => 
      m.id === id || 
      m.aa_id === id || 
      m.slug === id
    );

    // Fuzzy match if exact match fails
    if (!model) {
      model = this.fuzzyMatchModel(id, allModels);
    }

    if (model) {
      this.cache.set(cacheKey, model, TTL.MODEL_SINGLE);
    }

    return model || null;
  }

  /**
   * Query models with filters
   */
  async queryModels(filters: ModelFilters): Promise<UnifiedModel[]> {
    const allModels = await this.getAllModels();
    
    return allModels.filter(model => {
      if (filters.maxPrice && model.pricing.output > filters.maxPrice) return false;
      if (filters.minContext && model.context_window < filters.minContext) return false;
      if (filters.providers?.length && !filters.providers.includes(model.provider)) return false;
      if (filters.requiredCapabilities) {
        for (const cap of filters.requiredCapabilities) {
          if (!model.capabilities[cap]) return false;
        }
      }
      return true;
    });
  }

  /**
   * Recommend models based on parsed query
   */
  async recommend(query: ParsedQuery, limit: number): Promise<RankedModel[]> {
    const filtered = await this.queryModels(query.filters);
    const ranked = this.rankModels(filtered, query);
    return ranked.slice(0, limit);
  }

  private rankModels(models: UnifiedModel[], query: ParsedQuery): RankedModel[] {
    return models
      .map(model => ({
        model,
        score: this.computeScore(model, query)
      }))
      .sort((a, b) => b.score - a.score)
      .map((item, index) => ({
        rank: index + 1,
        ...item.model,
        score: item.score,
        reasoning: this.explainRanking(item.model, query)
      }));
  }

  private computeScore(model: UnifiedModel, query: ParsedQuery): number {
    let score = 0;
    
    // Base score from intelligence index
    score += (model.benchmarks?.intelligence_index || 50) * 0.3;
    
    // Adjust for query intent
    if (query.intent === 'coding') {
      score += (model.benchmarks?.coding_index || 50) * 0.5;
    }
    
    // Price efficiency
    const priceScore = 100 - Math.min(model.pricing.output, 100);
    score += priceScore * 0.2;
    
    return score;
  }

  private fuzzyMatchModel(query: string, models: UnifiedModel[]): UnifiedModel | null {
    const normalized = query.toLowerCase().replace(/[-_\s]/g, '');
    
    for (const model of models) {
      const targets = [
        model.id,
        model.aa_id,
        model.display_name,
        model.slug
      ].filter(Boolean).map(t => t!.toLowerCase().replace(/[-_\s]/g, ''));
      
      if (targets.some(t => t.includes(normalized) || normalized.includes(t))) {
        return model;
      }
    }
    
    return null;
  }

  private async fetchAAModels(): Promise<UnifiedModel[]> {
    try {
      const raw = await this.aaClient.getModels();
      return raw.map(normalizeAAModel);
    } catch (error) {
      if (error instanceof RateLimitError) {
        logger.warn('AA rate limit hit, using cached data');
        return this.cache.get<UnifiedModel[]>('aa_models') || [];
      }
      throw error;
    }
  }

  private async fetchORModels(): Promise<UnifiedModel[]> {
    const raw = await this.orClient.getModels();
    return raw.map(normalizeORModel);
  }
}
```

### 5.4 Query Parser

```typescript
// src/services/query-parser.ts

interface ParsedQuery {
  intent: 'recommend' | 'compare' | 'lookup' | 'list';
  filters: ModelFilters;
  specificModels: string[];
  sortBy: SortField;
  sortOrder: 'asc' | 'desc';
  rawQuery: string;
}

interface ModelFilters {
  maxPrice?: number;
  minPrice?: number;
  minContext?: number;
  maxContext?: number;
  providers?: string[];
  excludeProviders?: string[];
  requiredCapabilities?: CapabilityKey[];
}

type CapabilityKey = 'vision' | 'function_calling' | 'json_mode' | 'audio_input';
type SortField = 'price' | 'intelligence' | 'coding' | 'math' | 'speed' | 'context';

class QueryParser {
  private pricePatterns = [
    /under\s*\$?(\d+(?:\.\d+)?)/i,
    /less\s+than\s*\$?(\d+(?:\.\d+)?)/i,
    /max(?:imum)?\s*\$?(\d+(?:\.\d+)?)/i,
    /budget\s*(?:of\s*)?\$?(\d+(?:\.\d+)?)/i,
    /\$?(\d+(?:\.\d+)?)\s*(?:per|\/)\s*(?:1?m(?:illion)?|1m)/i,
    /cheapest/i,
    /budget/i
  ];

  private capabilityPatterns: Record<CapabilityKey, RegExp[]> = {
    vision: [/vision/i, /image/i, /see/i, /visual/i, /multimodal/i],
    function_calling: [/function\s*call/i, /tool\s*use/i, /tools/i],
    json_mode: [/json/i, /structured\s*output/i],
    audio_input: [/audio/i, /voice/i, /speech/i]
  };

  private providerPatterns: Record<string, RegExp> = {
    openai: /openai|gpt|o1|o3/i,
    anthropic: /anthropic|claude/i,
    google: /google|gemini|bard/i,
    meta: /meta|llama/i,
    mistral: /mistral/i,
    deepseek: /deepseek/i,
    cohere: /cohere|command/i
  };

  private intentPatterns = {
    compare: /compare|vs\.?|versus|difference|between/i,
    lookup: /what\s+is|info\s+(?:on|about)|details?\s+(?:for|on|about)/i,
    list: /list|show\s+(?:me\s+)?all|available/i
  };

  parse(query: string): ParsedQuery {
    const result: ParsedQuery = {
      intent: 'recommend',
      filters: {},
      specificModels: [],
      sortBy: 'intelligence',
      sortOrder: 'desc',
      rawQuery: query
    };

    // Detect intent
    if (this.intentPatterns.compare.test(query)) {
      result.intent = 'compare';
    } else if (this.intentPatterns.lookup.test(query)) {
      result.intent = 'lookup';
    } else if (this.intentPatterns.list.test(query)) {
      result.intent = 'list';
    }

    // Extract price constraints
    result.filters.maxPrice = this.extractMaxPrice(query);
    
    // Extract capabilities
    result.filters.requiredCapabilities = this.extractCapabilities(query);
    
    // Extract providers
    result.filters.providers = this.extractProviders(query);
    
    // Extract specific models mentioned
    result.specificModels = this.extractModelNames(query);
    
    // Determine sort preference
    result.sortBy = this.extractSortPreference(query);
    
    // Handle "cheapest" -> sort by price asc
    if (/cheapest|lowest\s*(?:cost|price)/i.test(query)) {
      result.sortBy = 'price';
      result.sortOrder = 'asc';
    }
    
    // Handle "fastest" -> sort by speed desc
    if (/fastest|quickest|lowest\s*latency/i.test(query)) {
      result.sortBy = 'speed';
      result.sortOrder = 'desc';
    }

    return result;
  }

  private extractMaxPrice(query: string): number | undefined {
    for (const pattern of this.pricePatterns) {
      const match = query.match(pattern);
      if (match && match[1]) {
        return parseFloat(match[1]);
      }
    }
    
    // "cheapest" or "budget" without number -> set low threshold
    if (/cheapest|budget/i.test(query)) {
      return 5; // Default budget threshold: $5/1M tokens
    }
    
    return undefined;
  }

  private extractCapabilities(query: string): CapabilityKey[] {
    const capabilities: CapabilityKey[] = [];
    
    for (const [cap, patterns] of Object.entries(this.capabilityPatterns)) {
      if (patterns.some(p => p.test(query))) {
        capabilities.push(cap as CapabilityKey);
      }
    }
    
    return capabilities.length > 0 ? capabilities : undefined;
  }

  private extractProviders(query: string): string[] | undefined {
    const providers: string[] = [];
    
    for (const [provider, pattern] of Object.entries(this.providerPatterns)) {
      if (pattern.test(query)) {
        providers.push(provider);
      }
    }
    
    return providers.length > 0 ? providers : undefined;
  }

  private extractModelNames(query: string): string[] {
    const modelPatterns = [
      /gpt-?4o?(?:-mini)?/gi,
      /o[13](?:-mini|-pro)?/gi,
      /claude[- ]?3\.?5?[- ]?(?:sonnet|opus|haiku)?/gi,
      /gemini[- ]?(?:pro|ultra|flash)?[- ]?(?:1\.5|2\.0)?/gi,
      /llama[- ]?3\.?[123]?/gi,
      /mistral[- ]?(?:large|medium|small)?/gi,
      /deepseek[- ]?(?:v3|coder|chat)?/gi
    ];
    
    const models: string[] = [];
    for (const pattern of modelPatterns) {
      const matches = query.match(pattern);
      if (matches) {
        models.push(...matches.map(m => m.toLowerCase()));
      }
    }
    
    return [...new Set(models)];
  }

  private extractSortPreference(query: string): SortField {
    if (/coding|code|programming|developer/i.test(query)) return 'coding';
    if (/math|mathematical|reasoning/i.test(query)) return 'math';
    if (/fast|speed|latency|quick/i.test(query)) return 'speed';
    if (/cheap|price|cost|budget/i.test(query)) return 'price';
    if (/context|long|window/i.test(query)) return 'context';
    return 'intelligence';
  }
}
```

---

## 6. Design System

**N/A** - This is a CLI/MCP server with no visual interface.

---

## 7. Component Architecture

### 7.1 MCP Server Setup

```typescript
// src/index.ts

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

async function main() {
  const server = await createServer();
  const transport = new StdioServerTransport();
  
  await server.connect(transport);
  
  console.error('Model Intelligence MCP Server running on stdio');
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
```

```typescript
// src/server.ts

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { tools, toolHandlers } from './tools/index.js';
import { ModelService } from './services/model-service.js';
import { ArtificialAnalysisClient } from './clients/artificial-analysis.js';
import { OpenRouterClient } from './clients/openrouter.js';
import { CacheManager } from './cache/cache-manager.js';
import { config } from './config/index.js';

export async function createServer(): Promise<Server> {
  // Initialize dependencies
  const cache = new CacheManager({
    defaultTTL: config.cache.defaultTTL,
    persistPath: config.cache.persistPath
  });

  const aaClient = new ArtificialAnalysisClient({
    apiKey: config.artificialAnalysis.apiKey,
    baseUrl: config.artificialAnalysis.baseUrl,
    timeout: config.httpTimeout,
    maxRetries: 3
  });

  const orClient = new OpenRouterClient({
    apiKey: config.openRouter.apiKey,
    baseUrl: config.openRouter.baseUrl,
    timeout: config.httpTimeout
  });

  const modelService = new ModelService({
    aaClient,
    orClient,
    cache
  });

  // Create MCP server
  const server = new Server(
    {
      name: 'model-intelligence',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Register tool list handler
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools
  }));

  // Register tool call handler
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    
    const handler = toolHandlers[name];
    if (!handler) {
      throw new Error(`Unknown tool: ${name}`);
    }

    try {
      const result = await handler(args, { modelService, cache });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: error.message,
              suggestion: getSuggestionForError(error)
            })
          }
        ],
        isError: true
      };
    }
  });

  // Prefetch models on startup (optional, improves first query latency)
  if (config.prefetchOnStartup) {
    modelService.getAllModels().catch(err => {
      console.error('Prefetch failed:', err.message);
    });
  }

  return server;
}
```

### 7.2 Tool Registration

```typescript
// src/tools/index.ts

import { Tool } from '@modelcontextprotocol/sdk/types.js';
import { consultModelDatabase } from './consult-model-database.js';
import { getModelPricing } from './get-model-pricing.js';
import { getModelCapabilities } from './get-model-capabilities.js';
import { getModelBenchmarks } from './get-model-benchmarks.js';
import { listModels } from './list-models.js';
import { compareModels } from './compare-models.js';

export const tools: Tool[] = [
  {
    name: 'consult_model_database',
    description: `Query the model database with natural language to get recommendations. 
Supports filtering by price, speed, capabilities (coding, math, vision), and provider.

Examples:
- "best coding model under $5/1M tokens"
- "fastest model with vision support"
- "cheapest Claude model"
- "compare gpt-4o vs claude-3.5-sonnet for coding"`,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural language query describing your requirements'
        },
        limit: {
          type: 'number',
          description: 'Maximum models to return (default: 5, max: 20)',
          default: 5
        },
        include_reasoning: {
          type: 'boolean',
          description: 'Include explanation for rankings',
          default: true
        }
      },
      required: ['query']
    }
  },
  {
    name: 'get_model_pricing',
    description: 'Get detailed pricing for specific models. Returns input/output costs per 1M tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        model_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Model IDs (e.g., "anthropic/claude-3.5-sonnet", "openai/gpt-4o")'
        }
      },
      required: ['model_ids']
    }
  },
  {
    name: 'get_model_capabilities',
    description: 'Get capability details: context window, vision, function calling, etc.',
    inputSchema: {
      type: 'object',
      properties: {
        model_id: {
          type: 'string',
          description: 'Model ID to look up'
        }
      },
      required: ['model_id']
    }
  },
  {
    name: 'get_model_benchmarks',
    description: 'Get benchmark scores: Intelligence Index, Coding Index, Math Index, Arena ELO.',
    inputSchema: {
      type: 'object',
      properties: {
        model_id: {
          type: 'string',
          description: 'Model ID to look up'
        },
        benchmarks: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['intelligence', 'coding', 'math', 'arena_elo', 'speed', 'all']
          },
          default: ['all']
        }
      },
      required: ['model_id']
    }
  },
  {
    name: 'list_models',
    description: 'List available models with optional filtering by provider, capability, price, context.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string' },
        capability: {
          type: 'string',
          enum: ['vision', 'function_calling', 'json_mode', 'streaming']
        },
        min_context: { type: 'number' },
        max_price: { type: 'number', description: 'Max price per 1M output tokens (USD)' },
        sort_by: {
          type: 'string',
          enum: ['name', 'price', 'context_window', 'intelligence_index'],
          default: 'intelligence_index'
        },
        limit: { type: 'number', default: 50 }
      }
    }
  },
  {
    name: 'compare_models',
    description: 'Side-by-side comparison of 2-5 models across pricing, capabilities, benchmarks.',
    inputSchema: {
      type: 'object',
      properties: {
        model_ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 2,
          maxItems: 5
        },
        aspects: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['pricing', 'capabilities', 'benchmarks', 'speed', 'all']
          },
          default: ['all']
        }
      },
      required: ['model_ids']
    }
  }
];

// Tool handler implementations
export const toolHandlers: Record<string, ToolHandler> = {
  consult_model_database: consultModelDatabase,
  get_model_pricing: getModelPricing,
  get_model_capabilities: getModelCapabilities,
  get_model_benchmarks: getModelBenchmarks,
  list_models: listModels,
  compare_models: compareModels
};

type ToolHandler = (
  args: Record<string, unknown>,
  context: { modelService: ModelService; cache: CacheManager }
) => Promise<unknown>;
```

### 7.3 Example Tool Implementation

```typescript
// src/tools/consult-model-database.ts

import { QueryParser, ParsedQuery } from '../services/query-parser.js';
import { ModelService } from '../services/model-service.js';
import { CacheManager } from '../cache/cache-manager.js';

interface ConsultArgs {
  query: string;
  limit?: number;
  include_reasoning?: boolean;
}

interface ConsultResult {
  recommendations: Recommendation[];
  query_interpretation: string;
  data_freshness: string;
  total_models_evaluated: number;
}

interface Recommendation {
  rank: number;
  model_id: string;
  display_name: string;
  provider: string;
  pricing: { input: number; output: number };
  scores: {
    intelligence_index?: number;
    coding_index?: number;
    math_index?: number;
  };
  reasoning?: string;
}

export async function consultModelDatabase(
  args: ConsultArgs,
  context: { modelService: ModelService; cache: CacheManager }
): Promise<ConsultResult> {
  const { modelService, cache } = context;
  const { query, limit = 5, include_reasoning = true } = args;

  // Parse natural language query
  const parser = new QueryParser();
  const parsed = parser.parse(query);

  // Get recommendations
  const ranked = await modelService.recommend(parsed, Math.min(limit, 20));

  // Format response
  const recommendations: Recommendation[] = ranked.map((model, index) => ({
    rank: index + 1,
    model_id: model.id,
    display_name: model.display_name,
    provider: model.provider,
    pricing: {
      input: model.pricing.input,
      output: model.pricing.output
    },
    scores: {
      intelligence_index: model.benchmarks?.intelligence_index,
      coding_index: model.benchmarks?.coding_index,
      math_index: model.benchmarks?.math_index
    },
    reasoning: include_reasoning ? model.reasoning : undefined
  }));

  // Build interpretation string
  const interpretation = buildInterpretation(parsed);
  
  // Get cache status
  const cacheStatus = cache.getMetadata();
  const freshness = formatFreshness(cacheStatus.last_full_refresh);

  return {
    recommendations,
    query_interpretation: interpretation,
    data_freshness: freshness,
    total_models_evaluated: ranked.length
  };
}

function buildInterpretation(parsed: ParsedQuery): string {
  const parts: string[] = [];
  
  parts.push(`Intent: ${parsed.intent}`);
  
  if (parsed.filters.maxPrice) {
    parts.push(`Max price: $${parsed.filters.maxPrice}/1M tokens`);
  }
  
  if (parsed.filters.providers?.length) {
    parts.push(`Providers: ${parsed.filters.providers.join(', ')}`);
  }
  
  if (parsed.filters.requiredCapabilities?.length) {
    parts.push(`Required: ${parsed.filters.requiredCapabilities.join(', ')}`);
  }
  
  parts.push(`Sorted by: ${parsed.sortBy} (${parsed.sortOrder})`);
  
  return parts.join(' | ');
}

function formatFreshness(timestamp: number): string {
  const age = Date.now() - timestamp;
  const hours = Math.floor(age / (1000 * 60 * 60));
  const minutes = Math.floor((age % (1000 * 60 * 60)) / (1000 * 60));
  
  if (hours > 0) {
    return `Data from ${hours}h ${minutes}m ago`;
  }
  return `Data from ${minutes}m ago`;
}
```

---

## 8. Authentication & Authorization

### 8.1 API Key Management

```typescript
// src/config/index.ts

interface Config {
  artificialAnalysis: {
    apiKey: string;
    baseUrl: string;
  };
  openRouter: {
    apiKey?: string;  // Optional - /models is public
    baseUrl: string;
  };
  cache: {
    defaultTTL: number;      // milliseconds
    persistPath?: string;    // Optional file path for persistence
  };
  httpTimeout: number;
  prefetchOnStartup: boolean;
}

export function loadConfig(): Config {
  // Required
  const aaApiKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
  if (!aaApiKey) {
    throw new Error('ARTIFICIAL_ANALYSIS_API_KEY environment variable is required');
  }

  return {
    artificialAnalysis: {
      apiKey: aaApiKey,
      baseUrl: process.env.AA_BASE_URL || 'https://api.artificialanalysis.ai/v1'
    },
    openRouter: {
      apiKey: process.env.OPENROUTER_API_KEY,
      baseUrl: process.env.OR_BASE_URL || 'https://openrouter.ai/api/v1'
    },
    cache: {
      defaultTTL: parseInt(process.env.CACHE_TTL_MS || String(4 * 60 * 60 * 1000)), // 4 hours
      persistPath: process.env.CACHE_PERSIST_PATH
    },
    httpTimeout: parseInt(process.env.HTTP_TIMEOUT_MS || '10000'),
    prefetchOnStartup: process.env.PREFETCH_ON_STARTUP !== 'false'
  };
}

export const config = loadConfig();
```

### 8.2 Environment Configuration

```bash
# .env.example

# Required: Artificial Analysis API key
ARTIFICIAL_ANALYSIS_API_KEY=your_aa_api_key_here

# Optional: OpenRouter API key (for authenticated endpoints)
OPENROUTER_API_KEY=your_or_api_key_here

# Cache configuration
CACHE_TTL_MS=14400000          # 4 hours in milliseconds
CACHE_PERSIST_PATH=./cache.json  # Optional: persist cache to file

# HTTP settings
HTTP_TIMEOUT_MS=10000

# Startup behavior
PREFETCH_ON_STARTUP=true
```

---

## 9. Data Flow

### 9.1 Request Flow Diagram

```
┌──────────────────────────────────────────────────────────────────────┐
│                          MCP Client (Agent)                          │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │ CallToolRequest
                                   ▼
┌──────────────────────────────────────────────────────────────────────┐
│                            MCP Server                                 │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │                     Request Handler                             │  │
│  │  1. Validate input schema                                       │  │
│  │  2. Route to appropriate tool handler                           │  │
│  └──────────────────────────────┬─────────────────────────────────┘  │
│                                 │                                     │
│  ┌──────────────────────────────▼─────────────────────────────────┐  │
│  │                     Tool Handler                                │  │
│  │  (e.g., consultModelDatabase)                                   │  │
│  │  1. Parse query → ParsedQuery                                   │  │
│  │  2. Call ModelService.recommend()                               │  │
│  └──────────────────────────────┬─────────────────────────────────┘  │
│                                 │                                     │
│  ┌──────────────────────────────▼─────────────────────────────────┐  │
│  │                     Model Service                               │  │
│  │  1. Check cache for model data                                  │  │
│  │  2. If miss → fetch from APIs                                   │  │
│  │  3. Normalize and merge data                                    │  │
│  │  4. Apply filters and ranking                                   │  │
│  └──────────────────────────────┬─────────────────────────────────┘  │
│                                 │                                     │
│  ┌──────────────────────────────▼─────────────────────────────────┐  │
│  │                     Cache Manager                               │  │
│  │  ┌─────────────┐                    ┌─────────────────────┐    │  │
│  │  │ Memory Map  │◀──── read/write ──▶│ File Persistence    │    │  │
│  │  │ (primary)   │                    │ (optional backup)   │    │  │
│  │  └─────────────┘                    └─────────────────────┘    │  │
│  └──────────────────────────────┬─────────────────────────────────┘  │
│                                 │ Cache miss                          │
│  ┌──────────────────────────────▼─────────────────────────────────┐  │
│  │                     API Clients                                 │  │
│  │  ┌─────────────────┐        ┌─────────────────┐                │  │
│  │  │ AA Client       │        │ OR Client       │                │  │
│  │  │ (primary)       │───────▶│ (fallback)      │                │  │
│  │  └────────┬────────┘        └────────┬────────┘                │  │
│  └───────────┼──────────────────────────┼─────────────────────────┘  │
└──────────────┼──────────────────────────┼─────────────────────────────┘
               │                          │
               ▼                          ▼
     ┌─────────────────┐        ┌─────────────────┐
     │ Artificial      │        │ OpenRouter      │
     │ Analysis API    │        │ API             │
     └─────────────────┘        └─────────────────┘
```

### 9.2 Cache Strategy

```typescript
// src/cache/cache-manager.ts

interface CacheConfig {
  defaultTTL: number;
  persistPath?: string;
}

interface CacheEntry<T> {
  data: T;
  createdAt: number;
  expiresAt: number;
  source: string;
}

class CacheManager {
  private store: Map<string, CacheEntry<unknown>> = new Map();
  private metadata: CacheMetadata;
  private config: CacheConfig;
  private persistTimer?: NodeJS.Timeout;

  constructor(config: CacheConfig) {
    this.config = config;
    this.metadata = {
      lastFullRefresh: 0,
      aaRequestsToday: 0,
      aaRequestsResetAt: this.getNextMidnightUTC(),
      totalModels: 0,
      cacheHits: 0,
      cacheMisses: 0
    };

    // Load persisted cache if configured
    if (config.persistPath) {
      this.loadFromDisk();
      // Persist every 5 minutes
      this.persistTimer = setInterval(() => this.persistToDisk(), 5 * 60 * 1000);
    }
  }

  get<T>(key: string): T | null {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    
    if (!entry) {
      this.metadata.cacheMisses++;
      return null;
    }

    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.metadata.cacheMisses++;
      return null;
    }

    this.metadata.cacheHits++;
    return entry.data;
  }

  set<T>(key: string, data: T, ttl?: number, source?: string): void {
    const now = Date.now();
    this.store.set(key, {
      data,
      createdAt: now,
      expiresAt: now + (ttl || this.config.defaultTTL),
      source: source || 'unknown'
    });
  }

  invalidate(pattern: string | RegExp): number {
    let count = 0;
    for (const key of this.store.keys()) {
      if (typeof pattern === 'string' ? key.includes(pattern) : pattern.test(key)) {
        this.store.delete(key);
        count++;
      }
    }
    return count;
  }

  getMetadata(): CacheMetadata {
    return { ...this.metadata };
  }

  private loadFromDisk(): void {
    if (!this.config.persistPath) return;
    
    try {
      const data = fs.readFileSync(this.config.persistPath, 'utf-8');
      const parsed = JSON.parse(data);
      
      // Restore entries that haven't expired
      const now = Date.now();
      for (const [key, entry] of Object.entries(parsed.store || {})) {
        const typedEntry = entry as CacheEntry<unknown>;
        if (typedEntry.expiresAt > now) {
          this.store.set(key, typedEntry);
        }
      }
      
      this.metadata = parsed.metadata || this.metadata;
      console.error(`Loaded ${this.store.size} cached entries from disk`);
    } catch (error) {
      console.error('Failed to load cache from disk:', error.message);
    }
  }

  private persistToDisk(): void {
    if (!this.config.persistPath) return;
    
    try {
      const data = JSON.stringify({
        store: Object.fromEntries(this.store),
        metadata: this.metadata,
        persistedAt: Date.now()
      }, null, 2);
      
      fs.writeFileSync(this.config.persistPath, data, 'utf-8');
    } catch (error) {
      console.error('Failed to persist cache:', error.message);
    }
  }

  private getNextMidnightUTC(): number {
    const now = new Date();
    const tomorrow = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1
    ));
    return tomorrow.getTime();
  }
}
```

### 9.3 Rate Limiter

```typescript
// src/utils/rate-limiter.ts

interface RateLimiterConfig {
  maxRequests: number;
  windowMs: number;
  warningThreshold?: number;
}

class RateLimiter {
  private requests: number[] = [];
  private config: RateLimiterConfig;

  constructor(config: RateLimiterConfig) {
    this.config = config;
  }

  async acquire(): Promise<void> {
    const now = Date.now();
    const windowStart = now - this.config.windowMs;
    
    // Remove expired requests
    this.requests = this.requests.filter(t => t > windowStart);
    
    if (this.requests.length >= this.config.maxRequests) {
      const oldestRequest = this.requests[0];
      const waitTime = oldestRequest + this.config.windowMs - now;
      throw new RateLimitError(
        `Rate limit exceeded. Reset in ${Math.ceil(waitTime / 1000)}s`
      );
    }

    // Warn if approaching limit
    const warningThreshold = this.config.warningThreshold || this.config.maxRequests * 0.9;
    if (this.requests.length >= warningThreshold) {
      console.error(
        `Warning: ${this.requests.length}/${this.config.maxRequests} requests used`
      );
    }

    this.requests.push(now);
  }

  getStatus(): { remaining: number; resetsAt: Date } {
    const now = Date.now();
    const windowStart = now - this.config.windowMs;
    this.requests = this.requests.filter(t => t > windowStart);
    
    return {
      remaining: this.config.maxRequests - this.requests.length,
      resetsAt: new Date(this.requests[0] + this.config.windowMs || now)
    };
  }
}

class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitError';
  }
}
```

---

## 10. Error Handling

### 10.1 Error Types

```typescript
// src/utils/errors.ts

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
    public retryAfter?: number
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
```

### 10.2 Error Response Format

```typescript
interface ErrorResponse {
  error: {
    type: string;
    message: string;
    details?: Record<string, unknown>;
  };
  suggestion?: string;
  fallback_data?: unknown;
}

function formatError(error: Error): ErrorResponse {
  if (error instanceof ModelNotFoundError) {
    return {
      error: {
        type: 'model_not_found',
        message: error.message,
        details: { model_id: error.modelId }
      },
      suggestion: error.suggestions?.length
        ? `Did you mean: ${error.suggestions.join(', ')}?`
        : 'Try using list_models to see available models.'
    };
  }

  if (error instanceof RateLimitError) {
    return {
      error: {
        type: 'rate_limit',
        message: error.message,
        details: { retry_after_seconds: error.retryAfter }
      },
      suggestion: 'Results may be from cached data. Try again later for fresh data.'
    };
  }

  if (error instanceof APIError) {
    return {
      error: {
        type: 'api_error',
        message: error.message,
        details: { source: error.source, status_code: error.statusCode }
      },
      suggestion: error.source === 'artificial_analysis'
        ? 'Falling back to OpenRouter data.'
        : 'Please try again later.'
    };
  }

  return {
    error: {
      type: 'internal_error',
      message: error.message
    }
  };
}
```

---

## 11. Testing Strategy

### 11.1 Unit Tests

```typescript
// tests/unit/services/query-parser.test.ts

import { describe, it, expect } from 'vitest';
import { QueryParser } from '../../../src/services/query-parser';

describe('QueryParser', () => {
  const parser = new QueryParser();

  describe('price extraction', () => {
    it('extracts "under $X" pattern', () => {
      const result = parser.parse('best model under $5');
      expect(result.filters.maxPrice).toBe(5);
    });

    it('extracts "less than $X/1M" pattern', () => {
      const result = parser.parse('models less than $3 per 1M tokens');
      expect(result.filters.maxPrice).toBe(3);
    });

    it('sets default threshold for "cheapest"', () => {
      const result = parser.parse('cheapest coding model');
      expect(result.filters.maxPrice).toBe(5);
      expect(result.sortBy).toBe('coding');
    });
  });

  describe('capability extraction', () => {
    it('detects vision requirement', () => {
      const result = parser.parse('model with vision support');
      expect(result.filters.requiredCapabilities).toContain('vision');
    });

    it('detects function calling', () => {
      const result = parser.parse('model that supports tool use');
      expect(result.filters.requiredCapabilities).toContain('function_calling');
    });
  });

  describe('provider extraction', () => {
    it('extracts OpenAI provider', () => {
      const result = parser.parse('best GPT model');
      expect(result.filters.providers).toContain('openai');
    });

    it('extracts Anthropic provider', () => {
      const result = parser.parse('cheapest Claude model');
      expect(result.filters.providers).toContain('anthropic');
    });
  });

  describe('intent detection', () => {
    it('detects comparison intent', () => {
      const result = parser.parse('compare gpt-4o vs claude');
      expect(result.intent).toBe('compare');
    });

    it('detects lookup intent', () => {
      const result = parser.parse('what is o3-mini');
      expect(result.intent).toBe('lookup');
    });
  });
});
```

### 11.2 Integration Tests

```typescript
// tests/integration/tools/consult-model-database.test.ts

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { consultModelDatabase } from '../../../src/tools/consult-model-database';
import { ModelService } from '../../../src/services/model-service';
import { CacheManager } from '../../../src/cache/cache-manager';
import { mockAAModels, mockORModels } from '../../fixtures';

describe('consult_model_database tool', () => {
  let modelService: ModelService;
  let cache: CacheManager;

  beforeAll(() => {
    // Mock API clients
    const aaClient = {
      getModels: vi.fn().mockResolvedValue(mockAAModels)
    };
    const orClient = {
      getModels: vi.fn().mockResolvedValue(mockORModels)
    };

    cache = new CacheManager({ defaultTTL: 3600000 });
    modelService = new ModelService({ aaClient, orClient, cache });
  });

  it('returns ranked recommendations for price query', async () => {
    const result = await consultModelDatabase(
      { query: 'best model under $3', limit: 5 },
      { modelService, cache }
    );

    expect(result.recommendations).toHaveLength(5);
    expect(result.recommendations[0].pricing.output).toBeLessThanOrEqual(3);
    expect(result.query_interpretation).toContain('Max price: $3');
  });

  it('filters by capability', async () => {
    const result = await consultModelDatabase(
      { query: 'vision model', limit: 10 },
      { modelService, cache }
    );

    // All results should have vision capability
    for (const rec of result.recommendations) {
      const model = await modelService.getModel(rec.model_id);
      expect(model?.capabilities.vision).toBe(true);
    }
  });

  it('handles empty results gracefully', async () => {
    const result = await consultModelDatabase(
      { query: 'model under $0.001 with vision', limit: 5 },
      { modelService, cache }
    );

    expect(result.recommendations).toHaveLength(0);
    expect(result.query_interpretation).toBeDefined();
  });
});
```

### 11.3 Test Fixtures

```typescript
// tests/fixtures/index.ts

export const mockAAModels = [
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    provider: { id: 'openai', name: 'OpenAI' },
    pricing: { input_tokens: 2.5, output_tokens: 10 },
    context_length: 128000,
    capabilities: ['vision', 'function_calling', 'json_mode'],
    benchmarks: {
      intelligence_index: 87,
      coding_index: 85,
      math_index: 82
    },
    performance: {
      throughput: 150,
      latency_p50: 200,
      latency_p95: 450
    },
    updated_at: '2024-12-01T00:00:00Z'
  },
  // ... more models
];

export const mockORModels = [
  {
    id: 'openai/gpt-4o',
    name: 'GPT-4o',
    description: 'OpenAI GPT-4o multimodal model',
    context_length: 128000,
    pricing: {
      prompt: '0.0000025',
      completion: '0.00001',
      image: '0.001',
      request: '0'
    },
    top_provider: {
      context_length: 128000,
      max_completion_tokens: 16384,
      is_moderated: true
    },
    architecture: {
      modality: 'text+image->text',
      tokenizer: 'cl100k_base',
      instruct_type: 'chat'
    }
  },
  // ... more models
];
```

---

## 12. Deployment & Configuration

### 12.1 Package Configuration

```json
// package.json
{
  "name": "model-intelligence-mcp",
  "version": "1.0.0",
  "type": "module",
  "main": "dist/index.js",
  "bin": {
    "model-intelligence-mcp": "dist/index.js"
  },
  "scripts": {
    "build": "tsc",
    "start": "node dist/index.js",
    "dev": "tsx watch src/index.ts",
    "test": "vitest run",
    "test:watch": "vitest",
    "lint": "eslint src/",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0"
  },
  "devDependencies": {
    "@types/node": "^20.0.0",
    "typescript": "^5.3.0",
    "tsx": "^4.0.0",
    "vitest": "^1.0.0",
    "eslint": "^8.0.0",
    "@typescript-eslint/eslint-plugin": "^6.0.0",
    "@typescript-eslint/parser": "^6.0.0"
  },
  "engines": {
    "node": ">=18.0.0"
  }
}
```

### 12.2 TypeScript Configuration

```json
// tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Node",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "resolveJsonModule": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

### 12.3 MCP Client Configuration

Example configuration for Claude Desktop:

```json
// claude_desktop_config.json
{
  "mcpServers": {
    "model-intelligence": {
      "command": "npx",
      "args": ["-y", "model-intelligence-mcp"],
      "env": {
        "ARTIFICIAL_ANALYSIS_API_KEY": "your_aa_key_here",
        "OPENROUTER_API_KEY": "your_or_key_here",
        "CACHE_TTL_MS": "14400000"
      }
    }
  }
}
```

---

## 13. Success Metrics & Validation

### 13.1 Acceptance Criteria

| Criterion | Test Method |
|-----------|-------------|
| Query for new model (o3-mini) returns accurate data | Integration test with live API |
| Fallback to OpenRouter when AA missing model | Unit test with mocked 404 |
| Cache hit on repeated queries | Unit test measuring cache.get() calls |
| Rate limit respected (< 1000/day) | Integration test with counter |
| Natural language parsing accuracy > 90% | Test suite with 50+ query examples |

### 13.2 Performance Benchmarks

| Metric | Target | Measurement |
|--------|--------|-------------|
| Cold start (first query) | < 3s | Timer from tool call to response |
| Cache hit query | < 100ms | Timer with warm cache |
| Memory usage | < 50MB | Process memory monitoring |
| Cache size | < 5MB | Serialized cache file size |

---

This specification provides a complete blueprint for implementing the Model Intelligence MCP Server. The architecture prioritizes reliability through the fallback system, efficiency through aggressive caching, and usability through natural language query parsing.