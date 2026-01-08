# Model Intelligence MCP Server
An MCP server that acts as a dynamic source of truth for AI model capabilities, pricing, and benchmarks.

## Overview
This server aggregates real-time data from ArtificialAnalysis.ai and OpenRouter to provide LLMs and agents with up-to-date information on available models. It functions as both a directory and a recommendation engine, allowing agents to select the best model for a specific task (e.g., "best coding model under $5/1M tokens") without relying on outdated internal knowledge.

## Key Features
- **Smart Model Consultation (Master Tool):** A high-level tool (`consult_model_database`) that accepts natural language queries to recommend models based on specific needs (speed, price, coding capability, vision support).
- **Granular Data Retrieval:** Specific tools to fetch raw data for pricing, context windows, and performance metrics.
- **Benchmark Integration:** Pulls "Intelligence," "Coding," and "Math" indices and ELO ratings from the Artificial Analysis API to rank models objectively.
- **Robust Fallback System:** Uses OpenRouter as a secondary data source to ensure basic metadata (pricing/ID) is available even if a model isn't yet indexed by Artificial Analysis.
- **Smart Caching:** Implements an internal caching layer (configurable TTL, e.g., 4-6 hours) to prevent agents from exhausting the 1,000 requests/day rate limit of the source API.

## Target Users
- AI Coding Agents (Cursor, Windsurf, etc.) needing to select the right model for sub-tasks.
- Developers building composite AI workflows that require dynamic model routing.
- LLMs that need to "know" about models released after their training cutoff.

## Technical Constraints
- **Language:** TypeScript.
- **Primary API:** Artificial Analysis API (Free tier, 1k req/day limit).
- **Secondary API:** OpenRouter (for fallback metadata).
- **Auth:** Must handle API key injection securely.

## Success Criteria
- An agent can successfully query for a brand new model (e.g., "o3-mini") and receive accurate pricing and capability data.
- The server successfully defaults to OpenRouter data if a specific model ID is missing from the primary source.
- Repeated queries within a short timeframe do not trigger new API calls (cache hit).