# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Important: Model Selection

**Always use the `model-intelligence` MCP server when deciding what model to use for any task or service.** This server provides real-time benchmark data, pricing, and capabilities from Artificial Analysis and OpenRouter. Use `consult_model_database` for recommendations or `compare_models` for side-by-side comparisons.

## Project Overview

This is a **Model Intelligence MCP Server** - a Model Context Protocol server that provides AI agents with real-time model capabilities, pricing, and benchmarks from Artificial Analysis (primary) and OpenRouter (fallback).

**Key characteristics:**
- TypeScript MCP server using stdio transport
- No frontend/UI - purely a CLI tool for AI agents
- In-memory caching with optional JSON file persistence
- Rate limit aware (AA API: 1,000 requests/day)

## Build and Development Commands

```bash
# Install dependencies
npm install

# Build TypeScript
npm run build

# Run the server (expects MCP protocol on stdin)
npm start

# Development with watch mode
npm run dev

# Run tests
npm test
npm run test:watch

# Type checking
npm run typecheck

# Linting
npm run lint
```

## Architecture

```
src/
├── index.ts              # Entry point, stdio transport setup
├── server.ts             # MCP server instance, tool registration
├── config/               # Environment config loader
├── types/                # TypeScript interfaces (UnifiedModel, API responses, etc.)
├── tools/                # MCP tool implementations (6 tools)
├── services/             # Business logic (ModelService, QueryParser, RankingEngine)
├── clients/              # API clients (ArtificialAnalysis, OpenRouter)
├── cache/                # CacheManager with memory + file stores
└── utils/                # Helpers (normalizers, id-mapper, rate-limiter, errors)
```

### Data Flow

1. Agent sends tool call → MCP server routes to handler
2. Handler parses query → checks cache → if miss, fetches from AA API
3. On AA failure/404 → falls back to OpenRouter
4. Normalize both sources to `UnifiedModel` schema → merge → cache → return

### Key Design Patterns

- **Fallback pattern**: Artificial Analysis (benchmarks/performance) → OpenRouter (broader coverage)
- **Canonical IDs**: Use OpenRouter format (`provider/model-name`), map to/from AA IDs
- **Aggressive caching**: 4-hour TTL to stay under 1k daily AA requests
- **Query parsing**: Regex-based extraction of intent, price, capabilities, providers (not NLP)

## MCP Tools

| Tool | Purpose |
|------|---------|
| `consult_model_database` | Natural language queries → ranked recommendations |
| `get_model_pricing` | Exact token costs for specific models |
| `get_model_capabilities` | Context window, vision, function calling, etc. |
| `get_model_benchmarks` | Intelligence/Coding/Math indices, ELO ratings |
| `list_models` | Filtered model listing |
| `compare_models` | Side-by-side comparison (2-5 models) |

## Environment Variables

Required:
- `ARTIFICIAL_ANALYSIS_API_KEY` - Primary data source API key

Optional:
- `OPENROUTER_API_KEY` - For authenticated OR endpoints (public /models works without)
- `CACHE_TTL_MS` - Cache TTL in milliseconds (default: 14400000 = 4 hours)
- `CACHE_PERSIST_PATH` - Path to JSON file for cache persistence
- `HTTP_TIMEOUT_MS` - Request timeout (default: 10000)
- `PREFETCH_ON_STARTUP` - Whether to preload model data (default: true)

## Testing

Tests use Vitest with mocked API clients. Integration tests verify end-to-end tool behavior without hitting real APIs.

```bash
# Run specific test file
npx vitest run tests/unit/services/query-parser.test.ts

# Run with coverage
npx vitest run --coverage
```

## Important Implementation Notes

- **MCP stdio transport**: All logging must go to stderr, stdout is reserved for MCP protocol
- **Rate limiter**: Shared across all AA client calls, tracks requests per 24h window
- **Price normalization**: OpenRouter returns price-per-token as strings, convert to USD per 1M tokens
- **Model ID mapping**: AA uses `gpt-4o`, OR uses `openai/gpt-4o` - the IDMapper handles translation
