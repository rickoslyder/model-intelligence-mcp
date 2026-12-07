#!/usr/bin/env node
/**
 * Live-export canonical Layer-0 production tables from src/core/*.ts into
 * formal/lean/ModelIntelTables/Generated.lean.
 *
 * Requires Node >= 22.18 (native TypeScript type stripping) when run directly via
 * `node scripts/export_state_tables.mjs` (compiled server `dist/index.js` supports Node >= 18).
 * Imports LIVE production code directly (never a shadow copy).
 *
 * Usage:
 *   node scripts/export_state_tables.mjs          # write Generated.lean
 *   node scripts/export_state_tables.mjs --check  # fail if Generated.lean has drifted
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map((n) => Number.parseInt(n, 10));
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(
    `ERROR: scripts/export_state_tables.mjs requires Node >= 22.18 for native TypeScript type stripping (detected Node ${process.versions.node}).\n` +
      'The compiled MCP server (dist/index.js) supports Node >= 18; use Node 22.18+ (or `npx tsx scripts/export_state_tables.mjs`) to run this table exporter.'
  );
  process.exit(1);
}

const {
  CACHE_STATES,
  CACHE_READ_ACTIONS,
  CACHE_EVENTS,
  CACHE_DEFAULTS,
  CACHE_READ_DECISION_TABLE,
  CACHE_TRANSITION_TABLE,
} = await import('../src/core/cache-state.ts');

const {
  HTTP_OUTCOMES,
  RETRY_BACKOFF_KINDS,
  HTTP_POLICY_TABLE,
  HTTP_LIMITS,
} = await import('../src/core/http-policy.ts');

const {
  SORT_FIELDS,
  CURRENCIES,
  RANKING_SORT_POLICY_TABLE,
  RANKING_CONSTANTS,
  CURRENCY_RATE_BPS,
} = await import('../src/core/ranking-policy.ts');

const {
  TOOL_NAMES,
  TOOL_POLICY_TABLE,
} = await import('../src/core/tool-policy.ts');

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');
const TARGET_PATH = resolve(REPO_ROOT, 'formal/lean/ModelIntelTables/Generated.lean');

function leanBool(val) {
  return val ? 'true' : 'false';
}

function renderInductive(typeName, constructors) {
  const lines = [`inductive ${typeName} where`];
  for (const ctor of constructors) {
    lines.push(`  | ${ctor}`);
  }
  lines.push('  deriving DecidableEq, Repr');
  return lines.join('\n');
}

function renderAllList(listName, typeName, constructors) {
  const items = constructors.map((c) => `.${c}`).join(', ');
  return `def ${listName} : List ${typeName} := [${items}]`;
}

function generateLeanSource() {
  const out = [];

  out.push('/-!');
  out.push('  AUTO-GENERATED FILE — DO NOT EDIT BY HAND.');
  out.push('  Generated from live Layer-0 TypeScript tables in src/core/*.ts');
  out.push('  by scripts/export_state_tables.mjs.');
  out.push('-/');
  out.push('');
  out.push('namespace ModelIntelTables');
  out.push('');

  // 1. Cache State Machine
  out.push('-- ============================================================================');
  out.push('-- 1. Canonical Cache & Single-Flight State Machine (src/core/cache-state.ts)');
  out.push('-- ============================================================================');
  out.push('');
  out.push(renderInductive('CacheState', CACHE_STATES));
  out.push('');
  out.push(renderAllList('allCacheStates', 'CacheState', CACHE_STATES));
  out.push('');
  out.push(renderInductive('CacheReadAction', CACHE_READ_ACTIONS));
  out.push('');
  out.push(renderAllList('allCacheReadActions', 'CacheReadAction', CACHE_READ_ACTIONS));
  out.push('');
  out.push(renderInductive('CacheEvent', CACHE_EVENTS));
  out.push('');
  out.push(renderAllList('allCacheEvents', 'CacheEvent', CACHE_EVENTS));
  out.push('');
  out.push('structure CacheReadDecision where');
  out.push('  action : CacheReadAction');
  out.push('  startsUpstreamFetch : Bool');
  out.push('  deriving DecidableEq, Repr');
  out.push('');
  out.push('def cacheReadDecision (state : CacheState) (hasInFlight : Bool) (forceRefresh : Bool) : CacheReadDecision :=');
  out.push('  match state, hasInFlight, forceRefresh with');
  for (const row of CACHE_READ_DECISION_TABLE) {
    out.push(
      `  | .${row.state}, ${leanBool(row.hasInFlight)}, ${leanBool(row.forceRefresh)} => { action := .${row.action}, startsUpstreamFetch := ${leanBool(row.startsUpstreamFetch)} }`
    );
  }
  out.push('');
  out.push('structure CacheTransition where');
  out.push('  nextState : CacheState');
  out.push('  writeCache : Bool');
  out.push('  serveStale : Bool');
  out.push('  clearInFlight : Bool');
  out.push('  bumpEpoch : Bool');
  out.push('  deriving DecidableEq, Repr');
  out.push('');
  out.push('def cacheTransition (fromState : CacheState) (event : CacheEvent) : CacheTransition :=');
  out.push('  match fromState, event with');
  for (const row of CACHE_TRANSITION_TABLE) {
    out.push(
      `  | .${row.fromState}, .${row.event} => { nextState := .${row.nextState}, writeCache := ${leanBool(row.writeCache)}, serveStale := ${leanBool(row.serveStale)}, clearInFlight := ${leanBool(row.clearInFlight)}, bumpEpoch := ${leanBool(row.bumpEpoch)} }`
    );
  }
  out.push('');
  out.push(`def cacheMaxEntries : Nat := ${CACHE_DEFAULTS.maxEntries}`);
  out.push(`def cacheMaxFileSizeBytes : Nat := ${CACHE_DEFAULTS.maxFileSizeBytes}`);
  out.push(`def cacheMaxQuarantineFiles : Nat := ${CACHE_DEFAULTS.maxQuarantineFiles}`);
  out.push(`def cacheMaxKeyEpochs : Nat := ${CACHE_DEFAULTS.maxKeyEpochs}`);
  out.push('');

  // 2. HTTP Policy
  out.push('-- ============================================================================');
  out.push('-- 2. Canonical HTTP Classification & Retry Policy (src/core/http-policy.ts)');
  out.push('-- ============================================================================');
  out.push('');
  out.push(renderInductive('HttpOutcome', HTTP_OUTCOMES));
  out.push('');
  out.push(renderAllList('allHttpOutcomes', 'HttpOutcome', HTTP_OUTCOMES));
  out.push('');
  out.push(renderInductive('RetryBackoffKind', RETRY_BACKOFF_KINDS));
  out.push('');
  out.push(renderAllList('allRetryBackoffKinds', 'RetryBackoffKind', RETRY_BACKOFF_KINDS));
  out.push('');
  out.push('structure HttpPolicy where');
  out.push('  retryable : Bool');
  out.push('  backoffKind : RetryBackoffKind');
  out.push('  isSecurityBlock : Bool');
  out.push('  isSuccess : Bool');
  out.push('  deriving DecidableEq, Repr');
  out.push('');
  out.push('def httpPolicy (outcome : HttpOutcome) : HttpPolicy :=');
  out.push('  match outcome with');
  for (const outcome of HTTP_OUTCOMES) {
    const p = HTTP_POLICY_TABLE[outcome];
    out.push(
      `  | .${outcome} => { retryable := ${leanBool(p.retryable)}, backoffKind := .${p.backoffKind}, isSecurityBlock := ${leanBool(p.isSecurityBlock)}, isSuccess := ${leanBool(p.isSuccess)} }`
    );
  }
  out.push('');
  out.push(`def httpMaxResponseBytes : Nat := ${HTTP_LIMITS.maxResponseBytes}`);
  out.push(`def httpMaxRetriesCap : Nat := ${HTTP_LIMITS.maxRetriesCap}`);
  out.push(`def httpStandardBaseDelayMs : Nat := ${HTTP_LIMITS.standardBaseDelayMs}`);
  out.push(`def httpStandardMaxDelayMs : Nat := ${HTTP_LIMITS.standardMaxDelayMs}`);
  out.push(`def httpRateLimitBaseDelayMs : Nat := ${HTTP_LIMITS.rateLimitBaseDelayMs}`);
  out.push(`def httpRateLimitMaxDelayMs : Nat := ${HTTP_LIMITS.rateLimitMaxDelayMs}`);
  out.push('');

  // 3. Ranking & Currency Policy
  out.push('-- ============================================================================');
  out.push('-- 3. Canonical Ranking Weights & Currency Rates (src/core/ranking-policy.ts)');
  out.push('-- ============================================================================');
  out.push('');
  out.push(renderInductive('SortField', SORT_FIELDS));
  out.push('');
  out.push(renderAllList('allSortFields', 'SortField', SORT_FIELDS));
  out.push('');
  out.push(renderInductive('SortOrder', ['asc', 'desc']));
  out.push('');
  out.push(renderAllList('allSortOrders', 'SortOrder', ['asc', 'desc']));
  out.push('');
  out.push(renderInductive('Currency', CURRENCIES));
  out.push('');
  out.push(renderAllList('allCurrencies', 'Currency', CURRENCIES));
  out.push('');
  out.push('structure SortModePolicy where');
  out.push('  baseIntelligenceBps : Nat');
  out.push('  primaryDimensionBps : Nat');
  out.push('  defaultOrder : SortOrder');
  out.push('  usesDirectPriceOrder : Bool');
  out.push('  deriving DecidableEq, Repr');
  out.push('');
  out.push('def sortModePolicy (field : SortField) : SortModePolicy :=');
  out.push('  match field with');
  for (const field of SORT_FIELDS) {
    const p = RANKING_SORT_POLICY_TABLE[field];
    out.push(
      `  | .${field} => { baseIntelligenceBps := ${p.baseIntelligenceBps}, primaryDimensionBps := ${p.primaryDimensionBps}, defaultOrder := .${p.defaultOrder}, usesDirectPriceOrder := ${leanBool(p.usesDirectPriceOrder)} }`
    );
  }
  out.push('');
  out.push('def currencyRateBps (currency : Currency) : Nat :=');
  out.push('  match currency with');
  for (const c of CURRENCIES) {
    out.push(`  | .${c} => ${CURRENCY_RATE_BPS[c]}`);
  }
  out.push('');
  out.push(`def rankingBpsDenominator : Nat := ${RANKING_CONSTANTS.bpsDenominator}`);
  out.push(`def rankingMaxNormalizedScore : Nat := ${RANKING_CONSTANTS.maxNormalizedScore}`);
  out.push(`def rankingDefaultMissingScore : Nat := ${RANKING_CONSTANTS.defaultMissingScore}`);
  out.push(`def rankingContextMinTokens : Nat := ${RANKING_CONSTANTS.contextMinTokens}`);
  out.push(`def rankingContextMaxTokens : Nat := ${RANKING_CONSTANTS.contextMaxTokens}`);
  out.push('');

  // 4. MCP Tool Policy
  out.push('-- ============================================================================');
  out.push('-- 4. Canonical MCP Tool Policy Table (src/core/tool-policy.ts)');
  out.push('-- ============================================================================');
  out.push('');
  out.push(renderInductive('ToolName', TOOL_NAMES));
  out.push('');
  out.push(renderAllList('allToolNames', 'ToolName', TOOL_NAMES));
  out.push('');
  out.push('structure ToolPolicy where');
  out.push('  minItems : Nat');
  out.push('  maxItems : Nat');
  out.push('  defaultLimit : Nat');
  out.push('  maxLimit : Nat');
  out.push('  maxInputLength : Nat');
  out.push('  readOnly : Bool');
  out.push('  deriving DecidableEq, Repr');
  out.push('');
  out.push('def toolPolicy (tool : ToolName) : ToolPolicy :=');
  out.push('  match tool with');
  for (const tool of TOOL_NAMES) {
    const p = TOOL_POLICY_TABLE[tool];
    out.push(
      `  | .${tool} => { minItems := ${p.minItems}, maxItems := ${p.maxItems}, defaultLimit := ${p.defaultLimit}, maxLimit := ${p.maxLimit}, maxInputLength := ${p.maxInputLength}, readOnly := ${leanBool(p.readOnly)} }`
    );
  }
  out.push('');
  out.push('end ModelIntelTables');
  out.push('');

  return out.join('\n');
}

const checkMode = process.argv.includes('--check');
const generated = generateLeanSource();

if (checkMode) {
  if (!existsSync(TARGET_PATH)) {
    console.error(`ERROR: ${TARGET_PATH} does not exist. Run: node scripts/export_state_tables.mjs`);
    process.exit(1);
  }
  const existing = readFileSync(TARGET_PATH, 'utf-8');
  if (existing !== generated) {
    console.error(
      `ERROR: ${TARGET_PATH} is out of date with live src/core/*.ts tables.\n` +
        'Run: node scripts/export_state_tables.mjs'
    );
    process.exit(1);
  }
  console.log('OK: formal/lean/ModelIntelTables/Generated.lean matches live src/core/*.ts tables.');
  process.exit(0);
}

mkdirSync(dirname(TARGET_PATH), { recursive: true });
writeFileSync(TARGET_PATH, generated, 'utf-8');
console.log(`Wrote ${TARGET_PATH} (${generated.split('\n').length} lines).`);
