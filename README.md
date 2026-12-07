# Model Intelligence MCP Server

A [Model Context Protocol](https://modelcontextprotocol.io/) server that provides AI agents with real-time model capabilities, pricing, and benchmarks from [Artificial Analysis](https://artificialanalysis.ai/) and [OpenRouter](https://openrouter.ai/).

## Features

- **Natural language queries** - Ask questions like "best coding model under $5/1M tokens"
- **Pricing lookups** - Get exact input/output costs per 1M tokens
- **Capability queries** - Check context windows, vision support, function calling
- **Benchmark data** - Intelligence/Coding/Math indices, Arena ELO ratings
- **Model comparisons** - Side-by-side comparison of 2-5 models
- **Smart caching** - 4-hour TTL with optional file persistence
- **Fallback support** - Uses Artificial Analysis as primary, OpenRouter as fallback

## Installation

```bash
git clone https://github.com/rickoslyder/model-intelligence-mcp.git
cd model-intelligence-mcp
npm install
npm run build
```

## Configuration

Create a `.env` file (or set environment variables):

```bash
cp .env.example .env
```

**Required:**
- `ARTIFICIAL_ANALYSIS_API_KEY` - Get from [Artificial Analysis](https://artificialanalysis.ai/)

**Optional:**
- `OPENROUTER_API_KEY` - For authenticated OpenRouter endpoints
- `AA_BASE_URL` / `OR_BASE_URL` - Custom API base URLs (must be HTTPS without query/fragment; restricted to `artificialanalysis.ai` / `openrouter.ai` unless opted in via `ALLOWED_API_HOSTS` or `ALLOW_CUSTOM_API_HOSTS=true`)
- `ALLOWED_API_HOSTS` - Comma-separated allowlist of additional HTTPS API hostnames
- `ALLOW_CUSTOM_API_HOSTS` - Set to `true` to allow non-default public HTTPS API hosts (private/local/IPv6 hosts remain blocked)
- `CACHE_TTL_MS` - Cache TTL in ms (default: 14400000 = 4 hours)
- `CACHE_PERSIST_PATH` - Path to JSON file for cache persistence
- `HTTP_TIMEOUT_MS` - Request timeout (default: 10000)
- `PREFETCH_ON_STARTUP` - Preload model data on start (default: true)

## Usage with Claude Code

Add to your Claude Code MCP configuration (`~/.claude.json`):

```json
{
  "mcpServers": {
    "model-intelligence": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/model-intelligence-mcp/dist/index.js"],
      "env": {
        "ARTIFICIAL_ANALYSIS_API_KEY": "your-api-key",
        "OPENROUTER_API_KEY": "your-api-key",
        "CACHE_PERSIST_PATH": "/path/to/cache.json"
      }
    }
  }
}
```

## Available Tools

| Tool | Description | Example |
|------|-------------|---------|
| `consult_model_database` | Natural language queries for recommendations | "fastest model with vision under $10" |
| `get_model_pricing` | Get exact token costs | `["anthropic/claude-3.5-sonnet", "openai/gpt-4o"]` |
| `get_model_capabilities` | Check features (context, vision, etc.) | `"anthropic/claude-3.5-sonnet"` |
| `get_model_benchmarks` | Get performance metrics | `"openai/gpt-4o"` |
| `list_models` | List models with filters | Filter by provider, capability, price |
| `compare_models` | Side-by-side comparison | Compare 2-5 models |

## Example Queries

```
"best coding model under $5/1M tokens"
"fastest model with vision support"
"cheapest Claude model"
"compare gpt-4o vs claude-3.5-sonnet for coding"
"models with 128k+ context window"
```

## Development

```bash
# Development with watch mode
npm run dev

# Run tests
npm test
npm run test:watch

# Type checking
npm run typecheck

# Linting
npm run lint

# Formal verification & architecture ratchets (table exporter requires Node >= 22.18; compiled dist/index.js supports Node >= 18)
node scripts/export_state_tables.mjs --check
node scripts/check_architecture_ratchets.mjs
python3 scripts/run_tla.py
```

## Architecture

```
src/
├── index.ts              # Entry point, stdio transport
├── server.ts             # MCP server, tool registration
├── config/               # Environment config
├── types/                # TypeScript interfaces
├── tools/                # MCP tool implementations
├── services/             # Business logic (ModelService, QueryParser, RankingEngine)
├── clients/              # API clients (ArtificialAnalysis, OpenRouter)
├── cache/                # CacheManager with memory + file stores
└── utils/                # Helpers (normalizers, rate-limiter, errors)
```

## Data Sources

- **Artificial Analysis** (primary) - Comprehensive benchmarks, speed metrics, quality scores
- **OpenRouter** (fallback) - Broader model coverage, pricing data

Model IDs use OpenRouter format (`provider/model-name`). The server automatically maps between formats.

## Rate Limits

Artificial Analysis API: 1,000 requests/day. The server uses aggressive caching (4h TTL) to stay well under this limit.

## License

MIT
