#!/usr/bin/env node
/**
 * AST & Lexical Architecture Ratchets for model-intelligence-mcp.
 *
 * Uses the TypeScript Compiler API AST + a full Lean 4 comment/string/raw-string/
 * char/interpolation-aware lexical scanner.
 *
 * Excludes build/cache directories (node_modules, dist, .lake, __pycache__, states,
 * .git, coverage) so repeated runs are strictly idempotent.
 */

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import ts from 'typescript';
import { scanLeanCodeTokens } from './lean_lexer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  '.lake',
  '__pycache__',
  'states',
  '.git',
  'coverage',
]);

const EXPECTED_TLA_SHA256 =
  '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';

const IO_MODULES = new Set([
  'fs',
  'node:fs',
  'fs/promises',
  'node:fs/promises',
  'http',
  'node:http',
  'https',
  'node:https',
  'net',
  'node:net',
  'dgram',
  'node:dgram',
  'tls',
  'node:tls',
  'child_process',
  'node:child_process',
  'os',
  'node:os',
  'path',
  'node:path',
  'crypto',
  'node:crypto',
  'process',
  'node:process',
]);

const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
const FORBIDDEN_PROCESS_MODULES = new Set(['child_process', 'node:child_process']);
const FORBIDDEN_LEAN_TOKENS = new Set([
  'sorry',
  'axiom',
  'native_decide',
  'sorryAx',
  'ofReduceBool',
  'trustCompiler',
]);

const violations = [];

function recordViolation(rule, file, line, detail) {
  const loc = line ? `${file}:${line}` : file;
  violations.push(`[${rule}] ${loc} — ${detail}`);
}

function toPosixRel(absPath) {
  return relative(REPO_ROOT, absPath).split(sep).join('/');
}

function walkFiles(dir, predicate) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      out.push(full);
    }
  }
  return out.sort();
}

function getLine(sourceFile, pos) {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

/* ============================================================================
 * 1. TypeScript AST Ratchets over src/ and tests/
 * ========================================================================== */

function checkSourceAst(absPath) {
  const rel = toPosixRel(absPath);
  const content = readFileSync(absPath, 'utf-8');
  const sf = ts.createSourceFile(absPath, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

  const isCore = rel.startsWith('src/core/');
  const isBaseClient = rel === 'src/clients/base-client.ts';
  const isFileStore = rel === 'src/cache/file-store.ts';

  function visit(node) {
    // Ratchet 1: Zero explicit `any` in src/
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      recordViolation('no-explicit-any', rel, getLine(sf, node.getStart(sf)), 'Explicit `any` is forbidden in src/');
    }

    // Ratchet 2: Zero unsafe double casts (`as unknown as ...`) in src/
    if (ts.isAsExpression(node) && ts.isAsExpression(node.expression)) {
      if (node.expression.type.kind === ts.SyntaxKind.UnknownKeyword) {
        recordViolation(
          'no-double-cast',
          rel,
          getLine(sf, node.getStart(sf)),
          'Unsafe double cast `as unknown as T` is forbidden in src/'
        );
      }
    }

    // Import declarations
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const mod = node.moduleSpecifier.text;
      if (FS_MODULES.has(mod) && !isFileStore) {
        recordViolation(
          'fs-sole-owner',
          rel,
          getLine(sf, node.getStart(sf)),
          `fs import '${mod}' is only allowed in src/cache/file-store.ts`
        );
      }
      if (FORBIDDEN_PROCESS_MODULES.has(mod)) {
        recordViolation(
          'no-child-process',
          rel,
          getLine(sf, node.getStart(sf)),
          `Forbidden module import '${mod}'`
        );
      }
      if (isCore && IO_MODULES.has(mod)) {
        recordViolation(
          'pure-core-no-io',
          rel,
          getLine(sf, node.getStart(sf)),
          `Layer-0 src/core/ must not import I/O module '${mod}'`
        );
      }
    }

    // Call expressions: fetch(), eval(), require(), dynamic import('fs'|'child_process')
    if (ts.isCallExpression(node)) {
      const expr = node.expression;

      // fetch(...) or globalThis.fetch(...)
      const isFetchCall =
        (ts.isIdentifier(expr) && expr.text === 'fetch') ||
        (ts.isPropertyAccessExpression(expr) &&
          expr.name.text === 'fetch' &&
          ts.isIdentifier(expr.expression) &&
          (expr.expression.text === 'globalThis' || expr.expression.text === 'global'));

      if (isFetchCall) {
        if (isCore) {
          recordViolation('pure-core-no-io', rel, getLine(sf, node.getStart(sf)), 'fetch() forbidden in src/core/');
        } else if (!isBaseClient) {
          recordViolation(
            'fetch-sole-owner',
            rel,
            getLine(sf, node.getStart(sf)),
            'fetch() is only allowed in src/clients/base-client.ts'
          );
        }
      }

      // eval(...)
      if (ts.isIdentifier(expr) && expr.text === 'eval') {
        recordViolation('no-eval', rel, getLine(sf, node.getStart(sf)), 'eval() is forbidden');
      }

      // Function(...) without new
      if (ts.isIdentifier(expr) && expr.text === 'Function') {
        recordViolation('no-new-function', rel, getLine(sf, node.getStart(sf)), 'Function() constructor is forbidden');
      }

      // CommonJS require(...) forbidden in ESM src/
      if (ts.isIdentifier(expr) && expr.text === 'require') {
        recordViolation(
          'no-cjs-require',
          rel,
          getLine(sf, node.getStart(sf)),
          'CommonJS require() is forbidden in ESM src/'
        );
      }
    }

    // new Function(...)
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Function') {
      recordViolation('no-new-function', rel, getLine(sf, node.getStart(sf)), 'new Function() is forbidden');
    }

    // process.env or global process access in src/core/
    if (isCore && ts.isPropertyAccessExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'process') {
        recordViolation(
          'pure-core-no-io',
          rel,
          getLine(sf, node.getStart(sf)),
          `process.${node.name.text} is forbidden in pure Layer-0 src/core/`
        );
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
}

function checkTestAst(absPath) {
  const rel = toPosixRel(absPath);
  const content = readFileSync(absPath, 'utf-8');
  const sf = ts.createSourceFile(absPath, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      const isSetTimeout =
        (ts.isIdentifier(expr) && expr.text === 'setTimeout') ||
        (ts.isPropertyAccessExpression(expr) &&
          expr.name.text === 'setTimeout' &&
          ts.isIdentifier(expr.expression) &&
          (expr.expression.text === 'globalThis' || expr.expression.text === 'global'));

      if (isSetTimeout) {
        recordViolation(
          'no-test-sleep',
          rel,
          getLine(sf, node.getStart(sf)),
          'Real setTimeout() sleep delays are forbidden in tests/ (use vi.useFakeTimers() or injectable clocks/sleepers)'
        );
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
}

/* ============================================================================
 * 2. Lean 4 Full Lexical Scanner (imported from ./lean_lexer.mjs)
 * ========================================================================== */

function checkLeanFiles() {
  const leanDir = join(REPO_ROOT, 'formal/lean');
  const leanFiles = walkFiles(leanDir, (f) => f.endsWith('.lean'));

  if (leanFiles.length === 0) {
    recordViolation('lean-present', 'formal/lean', 0, 'No .lean files found');
    return;
  }

  for (const file of leanFiles) {
    const rel = toPosixRel(file);
    const src = readFileSync(file, 'utf-8');
    const tokens = scanLeanCodeTokens(src);

    for (const tok of tokens) {
      if (FORBIDDEN_LEAN_TOKENS.has(tok.text)) {
        recordViolation(
          'lean-no-trust-escape',
          rel,
          tok.line,
          `Forbidden Lean token '${tok.text}' outside comments/strings`
        );
      }
    }
  }
}

/* ============================================================================
 * 3. Portability, TLA+ Pin, Export Drift & AxiomAudit Ratchets
 * ========================================================================== */

function checkPortabilityAndTla() {
  const personalPathRegex = new RegExp(`(?:/${'home'}/|/${'Users'}/)`, 'g');
  const roots = ['src', 'scripts', 'formal', '.github'];

  for (const r of roots) {
    const files = walkFiles(join(REPO_ROOT, r), () => true);
    for (const file of files) {
      const rel = toPosixRel(file);
      const text = readFileSync(file, 'utf-8');
      const lines = text.split('\n');
      for (let idx = 0; idx < lines.length; idx++) {
        if (personalPathRegex.test(lines[idx])) {
          recordViolation(
            'portability-no-hardcoded-home',
            rel,
            idx + 1,
            'Hardcoded user home directory path is forbidden'
          );
        }
        personalPathRegex.lastIndex = 0;
      }
    }
  }

  // Verify TLA+ v1.7.4 pin & SHA256 in scripts/run_tla.py
  const runTlaPath = join(REPO_ROOT, 'scripts/run_tla.py');
  if (!existsSync(runTlaPath)) {
    recordViolation('tla-runner', 'scripts/run_tla.py', 0, 'Missing scripts/run_tla.py');
  } else {
    const tlaRunner = readFileSync(runTlaPath, 'utf-8');
    if (!tlaRunner.includes('tla2tools-v1.7.4.jar') || !tlaRunner.includes(EXPECTED_TLA_SHA256)) {
      recordViolation(
        'tla-version-pin',
        'scripts/run_tla.py',
        0,
        'scripts/run_tla.py must pin tla2tools-v1.7.4.jar and verify its exact SHA256'
      );
    }
  }

  // Verify every TLA+ spec has Fixed + >=2 Buggy configs
  const tlaDir = join(REPO_ROOT, 'formal/tla');
  const specs = walkFiles(tlaDir, (f) => f.endsWith('.tla'));
  if (specs.length < 2) {
    recordViolation('tla-specs', 'formal/tla', 0, `Expected >=2 TLA+ specs, found ${specs.length}`);
  }
  const cfgs = walkFiles(tlaDir, (f) => f.endsWith('.cfg')).map((f) => toPosixRel(f));
  for (const spec of specs) {
    const rel = toPosixRel(spec);
    const stem = rel.replace(/\.tla$/, '');
    if (!cfgs.includes(`${stem}_Fixed.cfg`)) {
      recordViolation('tla-fixed-cfg', rel, 0, `Missing ${stem}_Fixed.cfg`);
    }
    const buggyCount = cfgs.filter((c) => c.startsWith(`${stem}_Buggy`)).length;
    if (buggyCount < 2) {
      recordViolation('tla-buggy-cfgs', rel, 0, `Expected >=2 *_Buggy*.cfg models, found ${buggyCount}`);
    }
  }
}

function checkLeanExportDriftAndAudit() {
  // 1. Live export drift check
  try {
    execFileSync(process.execPath, [join(REPO_ROOT, 'scripts/export_state_tables.mjs'), '--check'], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
      encoding: 'utf-8',
    });
  } catch (err) {
    recordViolation(
      'lean-export-drift',
      'formal/lean/ModelIntelTables/Generated.lean',
      0,
      `Live table export drift detected: ${err.stderr || err.message}`
    );
  }

  // 2. Lean AxiomAudit (if lake is installed)
  const elanLake = join(homedir(), '.elan', 'bin', 'lake');
  const lakeBin = existsSync(elanLake) ? elanLake : 'lake';
  const env = {
    ...process.env,
    PATH: `${join(homedir(), '.elan', 'bin')}:${process.env.PATH ?? ''}`,
  };

  try {
    execFileSync(lakeBin, ['env', 'lean', 'AxiomAudit.lean'], {
      cwd: join(REPO_ROOT, 'formal/lean'),
      env,
      stdio: 'pipe',
      encoding: 'utf-8',
    });
  } catch (err) {
    recordViolation(
      'lean-axiom-audit',
      'formal/lean/AxiomAudit.lean',
      0,
      `AxiomAudit failed: ${(err.stderr || err.stdout || err.message).trim()}`
    );
  }
}

/* ============================================================================
 * Main Execution
 * ========================================================================== */

function main() {
  const srcFiles = walkFiles(join(REPO_ROOT, 'src'), (f) => f.endsWith('.ts'));
  for (const f of srcFiles) checkSourceAst(f);

  const testFiles = walkFiles(join(REPO_ROOT, 'tests'), (f) => f.endsWith('.ts'));
  for (const f of testFiles) checkTestAst(f);

  checkLeanFiles();
  checkPortabilityAndTla();
  checkLeanExportDriftAndAudit();

  if (violations.length > 0) {
    console.error(`Architecture ratchet check FAILED with ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(
    `Architecture ratchets PASSED: ${srcFiles.length} src files, ${testFiles.length} test files, Lean lexer + drift + AxiomAudit, TLA+ pin & portability — 0 violations.`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main();
}
