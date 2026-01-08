<brainstorming>
Let me analyze this project carefully:

**Project Type**: This is an MCP (Model Context Protocol) server, NOT a traditional web application. No frontend, no database, no React components.

**Key Technical Decisions**:
1. TypeScript with ES modules
2. stdio transport for MCP communication
3. In-memory caching with optional file persistence
4. Two external APIs: Artificial Analysis (primary) + OpenRouter (fallback)
5. Rate limiting (1k/day for AA API)
6. Natural language query parsing (regex-based, not NLP)

**Core Components to Build**:
1. Project infrastructure (package.json, tsconfig, etc.)
2. Type definitions (unified model schema, API responses, cache types)
3. Utility functions (rate limiter, logger, error types, normalizers, ID mapper)
4. Cache layer (memory store, cache manager)
5. API clients (base client, AA client, OR client)
6. Services (query parser, ranking engine, model service)
7. MCP tools (6 tools with handlers)
8. Server entry point and tool registration
9. Tests (unit + integration)

**Implementation Order Reasoning**:
- Start with project setup and types (foundation)
- Build utilities that have no dependencies
- Build cache layer (needed by services)
- Build API clients (needed by model service)
- Build services (query parser → ranking → model service)
- Build MCP tools (depend on services)
- Wire everything together in server
- Add tests last

**Complexity Considerations**:
- Query parser is complex (many regex patterns) - should be its own step
- Model service is the hub - depends on cache + both API clients
- Each tool can be implemented independently once services exist
- Testing should mirror the structure

Let me create an atomic, sequential plan where each step modifies ≤20 files and builds logically on previous steps.
</brainstorming>

# Implementation Plan

## Phase 1: Project Setup & Configuration

- [ ] Step 1: Initialize project structure and configuration files
  - **Task**: Create the base project structure with package.json, tsconfig.json, and essential configuration files. Set up the TypeScript build configuration for ES modules and MCP SDK integration.
  - **Files**:
    - `package.json`: Define project metadata, scripts (build, start, dev, test), dependencies (@modelcontextprotocol/sdk), and devDependencies (typescript, tsx, vitest, eslint)
    - `tsconfig.json`: Configure TypeScript for ES2022 target, ESNext modules, strict mode, output to dist/
    - `.env.example`: Document required environment variables (ARTIFICIAL_ANALYSIS_API_KEY, OPENROUTER_API_KEY, CACHE_TTL_MS, etc.)
    - `.gitignore`: Ignore node_modules, dist, .env, cache.json
    - `vitest.config.ts`: Configure vitest for TypeScript tests
  - **Step Dependencies**: None
  - **User Instructions**: Run `npm install` after this step to install all dependencies.

- [ ] Step 2: Create TypeScript type definitions
  - **Task**: Define all TypeScript interfaces and types for the unified model schema, API responses from both Artificial Analysis and OpenRouter, cache entries, and tool schemas. These types form the contract for all data flowing through the system.
  - **Files**:
    - `src/types/index.ts`: Re-export all types
    - `src/types/unified-model.ts`: Define UnifiedModel interface with all fields (id, pricing, capabilities, benchmarks, speed, sources, etc.)
    - `src/types/api-responses.ts`: Define AAModelResponse, AABenchmarkResponse, ORModelResponse interfaces matching external API shapes
    - `src/types/cache.ts`: Define CacheEntry<T> generic interface and CacheMetadata interface
    - `src/types/tool-schemas.ts`: Define ParsedQuery, ModelFilters, ConsultResult, PricingResult, CapabilitiesResult, BenchmarkResult, ListModelsResult, ComparisonResult interfaces
  - **Step Dependencies**: Step 1
  - **User Instructions**: None

- [ ] Step 3: Implement configuration loader
  - **Task**: Create the configuration module that loads and validates environment variables. Provide sensible defaults for optional settings and throw clear errors for missing required values.
  - **Files**:
    - `src/config/index.ts`: Implement loadConfig() function that reads env vars, validates required keys, applies defaults, and exports frozen config object
    - `src/config/defaults.ts`: Define default values (TTL: 4 hours, timeout: 10s, base URLs for APIs)
  - **Step Dependencies**: Step 2
  - **User Instructions**: None

## Phase 2: Utility Functions

- [ ] Step 4: Implement error types and logger
  - **Task**: Create custom error classes for different failure modes (APIError, RateLimitError, ModelNotFoundError, ValidationError) and a structured logger that writes to stderr (required for MCP stdio transport).
  - **Files**:
    - `src/utils/errors.ts`: Define custom error classes with relevant properties (statusCode, source, retryAfter, suggestions, etc.)
    - `src/utils/logger.ts`: Implement structured logger with levels (debug, info, warn, error), timestamps, and stderr output
  - **Step Dependencies**: Step 2
  - **User Instructions**: None

- [ ] Step 5: Implement rate limiter utility
  - **Task**: Create a sliding window rate limiter that tracks requests within a time window, enforces limits, and provides status information. This is critical for respecting the AA API's 1k/day limit.
  - **Files**:
    - `src/utils/rate-limiter.ts`: Implement RateLimiter class with acquire(), getStatus(), configurable maxRequests/windowMs, warning threshold logging
  - **Step Dependencies**: Step 4
  - **User Instructions**: None

- [ ] Step 6: Implement ID mapper utility
  - **Task**: Create the model ID mapping utility that translates between Artificial Analysis IDs and OpenRouter IDs. Include known mappings and fuzzy matching for aliases.
  - **Files**:
    - `src/utils/id-mapper.ts`: Implement IDMapper class with orToAA(), aaToOR(), getCanonicalId() methods, hardcoded mapping table for major models, and alias resolution
  - **Step Dependencies**: Step 2
  - **User Instructions**: None

- [ ] Step 7: Implement data normalizers
  - **Task**: Create functions to normalize API responses from both sources into the unified model schema. Handle price string parsing from OpenRouter, capability inference, and data merging logic.
  - **Files**:
    - `src/utils/normalizers.ts`: Implement normalizeAAModel(), normalizeORModel(), mergeModelData(), parseORPrice(), inferCapabilities() functions with proper null handling
  - **Step Dependencies**: Steps 2, 6
  - **User Instructions**: None

## Phase 3: Cache Layer

- [ ] Step 8: Implement in-memory cache store
  - **Task**: Create the memory store implementation using a Map with TTL tracking. Implement get, set, delete, clear operations with expiration checking.
  - **Files**:
    - `src/cache/memory-store.ts`: Implement MemoryStore class with get<T>(), set<T>(), delete(), clear(), has(), keys(), size() methods
  - **Step Dependencies**: Step 2
  - **User Instructions**: None

- [ ] Step 9: Implement file-based cache persistence
  - **Task**: Create optional file persistence layer that can save and load cache to/from a JSON file. Handle file I/O errors gracefully and filter expired entries on load.
  - **Files**:
    - `src/cache/file-store.ts`: Implement FileStore class with loadFromDisk(), persistToDisk() methods, atomic write with temp file, error handling
  - **Step Dependencies**: Step 8
  - **User Instructions**: None

- [ ] Step 10: Implement cache manager
  - **Task**: Create the main cache orchestration layer that combines memory store with optional file persistence, tracks metadata (hit/miss ratios, request counts), and handles TTL management.
  - **Files**:
    - `src/cache/cache-manager.ts`: Implement CacheManager class with get<T>(), set<T>(), invalidate(), getMetadata(), automatic persistence timer
    - `src/cache/index.ts`: Re-export CacheManager
  - **Step Dependencies**: Steps 8, 9
  - **User Instructions**: None

## Phase 4: API Clients

- [ ] Step 11: Implement base HTTP client
  - **Task**: Create a shared base client with fetch wrapper, retry logic with exponential backoff, timeout handling, and common error parsing.
  - **Files**:
    - `src/clients/base-client.ts`: Implement BaseClient class with fetchWithRetry(), configurable timeout/maxRetries, error wrapping
  - **Step Dependencies**: Step 4
  - **User Instructions**: None

- [ ] Step 12: Implement Artificial Analysis API client
  - **Task**: Create the primary API client for Artificial Analysis. Implement methods for fetching models and benchmarks with rate limit awareness.
  - **Files**:
    - `src/clients/artificial-analysis.ts`: Implement ArtificialAnalysisClient class with getModels(), getBenchmarks(), getModel() methods, rate limiter integration, proper auth headers
  - **Step Dependencies**: Steps 5, 11
  - **User Instructions**: None

- [ ] Step 13: Implement OpenRouter API client
  - **Task**: Create the fallback API client for OpenRouter. Implement model fetching with internal caching since their /models endpoint is public and has generous limits.
  - **Files**:
    - `src/clients/openrouter.ts`: Implement OpenRouterClient class with getModels(), getModel() methods, internal short-term cache
    - `src/clients/index.ts`: Re-export both clients
  - **Step Dependencies**: Step 11
  - **User Instructions**: None

## Phase 5: Business Logic Services

- [ ] Step 14: Implement query parser service
  - **Task**: Create the natural language query parser that extracts intent, filters, and specific model mentions from user queries using regex patterns. Handle price extraction, capability detection, provider filtering, and sort preferences.
  - **Files**:
    - `src/services/query-parser.ts`: Implement QueryParser class with parse() method, price patterns, capability patterns, provider patterns, intent detection, model name extraction
  - **Step Dependencies**: Step 2
  - **User Instructions**: None

- [ ] Step 15: Implement ranking engine service
  - **Task**: Create the model scoring and ranking algorithm that computes relevance scores based on parsed query intent and filters. Generate human-readable reasoning for recommendations.
  - **Files**:
    - `src/services/ranking-engine.ts`: Implement RankingEngine class with rank(), computeScore(), explainRanking() methods, weighted scoring based on intent
  - **Step Dependencies**: Steps 2, 14
  - **User Instructions**: None

- [ ] Step 16: Implement model service
  - **Task**: Create the central model service that orchestrates data fetching, caching, normalization, and querying. Implement the fallback logic (AA → OR) and model merging.
  - **Files**:
    - `src/services/model-service.ts`: Implement ModelService class with getAllModels(), getModel(), queryModels(), recommend() methods, parallel fetching, fuzzy matching
    - `src/services/index.ts`: Re-export all services
  - **Step Dependencies**: Steps 7, 10, 12, 13, 15
  - **User Instructions**: None

## Phase 6: MCP Tools Implementation

- [ ] Step 17: Implement consult_model_database tool
  - **Task**: Create the master consultation tool that accepts natural language queries and returns ranked model recommendations with reasoning.
  - **Files**:
    - `src/tools/consult-model-database.ts`: Implement consultModelDatabase handler with query parsing, recommendation fetching, response formatting, interpretation building
  - **Step Dependencies**: Steps 14, 16
  - **User Instructions**: None

- [ ] Step 18: Implement get_model_pricing tool
  - **Task**: Create the pricing retrieval tool that fetches exact costs for one or more models with currency support.
  - **Files**:
    - `src/tools/get-model-pricing.ts`: Implement getModelPricing handler with batch lookup, source tracking, not-found handling
  - **Step Dependencies**: Step 16
  - **User Instructions**: None

- [ ] Step 19: Implement get_model_capabilities tool
  - **Task**: Create the capabilities retrieval tool that returns detailed capability information for a specific model.
  - **Files**:
    - `src/tools/get-model-capabilities.ts`: Implement getModelCapabilities handler with full capability extraction, modality detection
  - **Step Dependencies**: Step 16
  - **User Instructions**: None

- [ ] Step 20: Implement get_model_benchmarks tool
  - **Task**: Create the benchmarks retrieval tool that returns performance indices and ELO ratings for a model.
  - **Files**:
    - `src/tools/get-model-benchmarks.ts`: Implement getModelBenchmarks handler with selective benchmark inclusion, AA-only data handling
  - **Step Dependencies**: Step 16
  - **User Instructions**: None

- [ ] Step 21: Implement list_models tool
  - **Task**: Create the model listing tool with filtering and sorting capabilities.
  - **Files**:
    - `src/tools/list-models.ts`: Implement listModels handler with provider/capability/price/context filters, configurable sorting
  - **Step Dependencies**: Step 16
  - **User Instructions**: None

- [ ] Step 22: Implement compare_models tool
  - **Task**: Create the model comparison tool that generates side-by-side comparisons across multiple aspects.
  - **Files**:
    - `src/tools/compare-models.ts`: Implement compareModels handler with aspect selection, comparison table generation, winner detection, summary generation
  - **Step Dependencies**: Step 16
  - **User Instructions**: None

- [ ] Step 23: Create tool registry and exports
  - **Task**: Create the central tool registry that exports tool definitions and maps tool names to handlers.
  - **Files**:
    - `src/tools/index.ts`: Export tools array with full MCP schema definitions, toolHandlers map, ToolHandler type
  - **Step Dependencies**: Steps 17-22
  - **User Instructions**: None

## Phase 7: Server Assembly

- [ ] Step 24: Implement MCP server setup
  - **Task**: Create the server configuration that initializes all dependencies, registers tool handlers, and sets up request routing.
  - **Files**:
    - `src/server.ts`: Implement createServer() function with dependency injection, ListToolsRequestSchema handler, CallToolRequestSchema handler, error formatting, optional prefetch
  - **Step Dependencies**: Steps 3, 10, 12, 13, 16, 23
  - **User Instructions**: None

- [ ] Step 25: Implement entry point
  - **Task**: Create the main entry point that bootstraps the MCP server with stdio transport and handles graceful shutdown.
  - **Files**:
    - `src/index.ts`: Implement main() async function with server creation, stdio transport connection, error handling, process signal handling
  - **Step Dependencies**: Step 24
  - **User Instructions**: After building, test the server by running `npm run build && npm start`. The server expects MCP protocol messages on stdin.

## Phase 8: Testing

- [ ] Step 26: Create test fixtures
  - **Task**: Create mock API responses for both Artificial Analysis and OpenRouter that cover various model types and edge cases.
  - **Files**:
    - `tests/fixtures/index.ts`: Export mock data
    - `tests/fixtures/aa-models.json`: Mock AA API response with 5-10 diverse models
    - `tests/fixtures/or-models.json`: Mock OR API response with matching and additional models
  - **Step Dependencies**: Step 2
  - **User Instructions**: None

- [ ] Step 27: Write unit tests for utilities
  - **Task**: Create comprehensive unit tests for rate limiter, ID mapper, normalizers, and query parser.
  - **Files**:
    - `tests/unit/utils/rate-limiter.test.ts`: Test acquire(), getStatus(), limit enforcement, window sliding
    - `tests/unit/utils/id-mapper.test.ts`: Test ID translations, alias resolution, unknown IDs
    - `tests/unit/utils/normalizers.test.ts`: Test AA normalization, OR normalization, price parsing, merging
  - **Step Dependencies**: Steps 5, 6, 7, 26
  - **User Instructions**: None

- [ ] Step 28: Write unit tests for query parser
  - **Task**: Create extensive tests for natural language query parsing covering all patterns and edge cases.
  - **Files**:
    - `tests/unit/services/query-parser.test.ts`: Test price extraction, capability detection, provider extraction, intent detection, model name extraction, complex queries
  - **Step Dependencies**: Steps 14, 26
  - **User Instructions**: None

- [ ] Step 29: Write unit tests for cache manager
  - **Task**: Create tests for cache operations including TTL behavior, invalidation, and metadata tracking.
  - **Files**:
    - `tests/unit/cache/cache-manager.test.ts`: Test get/set, TTL expiration, invalidation patterns, metadata updates, persistence (mocked)
  - **Step Dependencies**: Steps 10, 26
  - **User Instructions**: None

- [ ] Step 30: Write integration tests for tools
  - **Task**: Create integration tests for MCP tools using mocked API clients to verify end-to-end behavior.
  - **Files**:
    - `tests/integration/tools/consult-model-database.test.ts`: Test recommendations for various queries, empty results, error handling
    - `tests/integration/tools/get-model-pricing.test.ts`: Test single/batch lookups, not-found handling
    - `tests/integration/tools/compare-models.test.ts`: Test 2-model and multi-model comparisons
  - **Step Dependencies**: Steps 17-22, 26
  - **User Instructions**: Run `npm test` to execute all tests. Ensure all tests pass before deployment.

## Phase 9: Documentation & Finalization

- [ ] Step 31: Create README and usage documentation
  - **Task**: Write comprehensive documentation covering installation, configuration, usage examples, and MCP client setup for Claude Desktop and other agents.
  - **Files**:
    - `README.md`: Project overview, installation instructions, environment setup, MCP client configuration examples (Claude Desktop JSON), tool documentation with examples, troubleshooting guide
  - **Step Dependencies**: Step 25
  - **User Instructions**: Review the README and update any placeholders with actual API key acquisition instructions for Artificial Analysis and OpenRouter.

---

## Summary

This implementation plan breaks down the Model Intelligence MCP Server into 31 atomic steps organized across 9 phases:

1. **Project Setup (Steps 1-3)**: Foundation with TypeScript config, type definitions, and environment handling
2. **Utilities (Steps 4-7)**: Error handling, rate limiting, ID mapping, and data normalization
3. **Cache Layer (Steps 8-10)**: In-memory storage with optional file persistence
4. **API Clients (Steps 11-13)**: HTTP base client and specialized clients for both data sources
5. **Business Logic (Steps 14-16)**: Query parsing, ranking algorithms, and the central model service
6. **MCP Tools (Steps 17-23)**: All 6 tools plus the registry
7. **Server Assembly (Steps 24-25)**: MCP server creation and entry point
8. **Testing (Steps 26-30)**: Fixtures and comprehensive test coverage
9. **Documentation (Step 31)**: README and usage guide

**Key Implementation Considerations**:

- **Dependency Order**: Each step builds on previous ones, with services depending on utilities and clients, tools depending on services, and the server depending on everything
- **Error Resilience**: The fallback pattern (AA → OR) is implemented in the model service, making all tools automatically benefit from it
- **Rate Limit Protection**: The rate limiter is injected into the AA client and shared across all requests
- **Cache Strategy**: 4-hour TTL by default with aggressive caching to stay well under 1k daily requests
- **Testing Approach**: Mocked API clients allow integration testing without hitting real APIs
- **MCP Compliance**: Using stdio transport and the official SDK ensures compatibility with Claude Desktop and other MCP clients