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
const TIMER_MODULES = new Set(['timers', 'node:timers', 'timers/promises', 'node:timers/promises']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);
const FORBIDDEN_LEAN_TOKENS = new Set([
  'sorry',
  'admit',
  'axiom',
  'native_decide',
  'sorryAx',
  'ofReduceBool',
  'trustCompiler',
]);

const violations = [];

function formatViolation(rule, file, line, detail) {
  const loc = line ? `${file}:${line}` : file;
  return `[${rule}] ${loc} — ${detail}`;
}

function recordViolation(rule, file, line, detail) {
  violations.push(formatViolation(rule, file, line, detail));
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

function unwrapParens(node) {
  let cur = node;
  while (ts.isParenthesizedExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

function getStaticStringValue(node) {
  if (!node) return null;
  const unwrapped = unwrapParens(node);
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  return null;
}

function getStaticMemberName(node) {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }
  if (ts.isElementAccessExpression(node)) {
    return getStaticStringValue(node.argumentExpression);
  }
  return null;
}

function isGlobalObjectExpr(node) {
  if (!node) return false;
  const unwrapped = unwrapParens(node);
  return ts.isIdentifier(unwrapped) && GLOBAL_OBJECTS.has(unwrapped.text);
}

function isInTypePosition(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isTypeNode(cur) ||
      ts.isInterfaceDeclaration(cur) ||
      ts.isTypeAliasDeclaration(cur) ||
      ts.isTypeParameterDeclaration(cur) ||
      ts.isQualifiedName(cur)
    ) {
      return true;
    }
    if (ts.isImportDeclaration(cur) && cur.importClause?.isTypeOnly) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function isReferenceIdentifier(node) {
  if (isInTypePosition(node)) {
    return false;
  }
  const parent = node.parent;
  if (!parent) {
    return false;
  }

  // Property access target (`obj.fetch` -> `.fetch` is handled via member access check)
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return false;
  }
  // Object literal key (`{ fetch: x }`) — note shorthand `{ fetch }` IS a value reference!
  if (ts.isPropertyAssignment(parent) && parent.name === node) {
    return false;
  }
  // Declarations / member names / parameter names / labels
  if (
    (ts.isPropertyDeclaration(parent) && parent.name === node) ||
    (ts.isPropertySignature(parent) && parent.name === node) ||
    (ts.isMethodDeclaration(parent) && parent.name === node) ||
    (ts.isMethodSignature(parent) && parent.name === node) ||
    (ts.isGetAccessorDeclaration(parent) && parent.name === node) ||
    (ts.isSetAccessorDeclaration(parent) && parent.name === node) ||
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isFunctionDeclaration(parent) && parent.name === node) ||
    (ts.isFunctionExpression(parent) && parent.name === node) ||
    (ts.isClassDeclaration(parent) && parent.name === node) ||
    (ts.isClassExpression(parent) && parent.name === node) ||
    (ts.isEnumDeclaration(parent) && parent.name === node) ||
    (ts.isEnumMember(parent) && parent.name === node) ||
    (ts.isLabeledStatement(parent) && parent.label === node) ||
    (ts.isBreakOrContinueStatement(parent) && parent.label === node)
  ) {
    return false;
  }
  // Binding element names (`const { a: b } = obj` -> neither `a` nor `b` is a free global identifier)
  if (ts.isBindingElement(parent) && (parent.propertyName === node || parent.name === node)) {
    return false;
  }
  // Import / export clauses & specifiers (checked separately via module specifier checks)
  if (
    ts.isImportClause(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isNamespaceExport(parent)
  ) {
    return false;
  }

  return true;
}

function getBindingElementSourceProp(elem) {
  if (elem.propertyName) {
    if (ts.isIdentifier(elem.propertyName)) return elem.propertyName.text;
    if (ts.isStringLiteral(elem.propertyName)) return elem.propertyName.text;
    if (ts.isComputedPropertyName(elem.propertyName)) {
      return getStaticStringValue(elem.propertyName.expression);
    }
    return null;
  }
  return ts.isIdentifier(elem.name) ? elem.name.text : null;
}

/* ============================================================================
 * 1. TypeScript AST Ratchets over src/ and tests/
 * ========================================================================== */

export function checkSourceCodeAst(content, rel) {
  const localViolations = [];
  const add = (rule, line, detail) => {
    localViolations.push(formatViolation(rule, rel, line, detail));
  };

  const sf = ts.createSourceFile(rel, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

  const isCore = rel.startsWith('src/core/');
  const isBaseClient = rel === 'src/clients/base-client.ts';
  const isFileStore = rel === 'src/cache/file-store.ts';

  function checkModuleImport(mod, line) {
    if (FS_MODULES.has(mod) && !isFileStore) {
      add('fs-sole-owner', line, `fs import '${mod}' is only allowed in src/cache/file-store.ts`);
    }
    if (FORBIDDEN_PROCESS_MODULES.has(mod)) {
      add('no-child-process', line, `Forbidden module import '${mod}'`);
    }
    if (isCore && IO_MODULES.has(mod)) {
      add('pure-core-no-io', line, `Layer-0 src/core/ must not import I/O module '${mod}'`);
    }
  }

  function flagForbiddenSymbol(name, line, viaDetail) {
    if (name === 'fetch') {
      if (isCore) {
        add('pure-core-no-io', line, `fetch ${viaDetail} is forbidden in src/core/`);
      } else if (!isBaseClient) {
        add('fetch-sole-owner', line, `fetch ${viaDetail} is only allowed in src/clients/base-client.ts`);
      }
    } else if (name === 'eval') {
      add('no-eval', line, `eval ${viaDetail} is forbidden`);
    } else if (name === 'Function') {
      add('no-new-function', line, `Function ${viaDetail} is forbidden`);
    } else if (name === 'require') {
      add('no-cjs-require', line, `CommonJS require ${viaDetail} is forbidden in ESM src/`);
    } else if (name === 'process' && isCore) {
      add('pure-core-no-io', line, `process ${viaDetail} is forbidden in pure Layer-0 src/core/`);
    }
  }

  function visit(node) {
    // Ratchet 1: Zero explicit `any` in src/
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      add('no-explicit-any', getLine(sf, node.getStart(sf)), 'Explicit `any` is forbidden in src/');
    }

    // Ratchet 2: Zero unsafe double casts (`as unknown as ...` and `(x as unknown) as T`) in src/
    if (ts.isAsExpression(node)) {
      const inner = unwrapParens(node.expression);
      if (ts.isAsExpression(inner) && inner.type.kind === ts.SyntaxKind.UnknownKeyword) {
        add(
          'no-double-cast',
          getLine(sf, node.getStart(sf)),
          'Unsafe double cast `as unknown as T` is forbidden in src/'
        );
      }
    }

    // Static import declarations
    if (ts.isImportDeclaration(node)) {
      const mod = getStaticStringValue(node.moduleSpecifier);
      if (mod !== null) {
        checkModuleImport(mod, getLine(sf, node.getStart(sf)));
      }
    }

    // Re-export declarations (`export * from 'node:fs'`, `export { x } from 'node:fs'`)
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const mod = getStaticStringValue(node.moduleSpecifier);
      if (mod !== null) {
        checkModuleImport(mod, getLine(sf, node.getStart(sf)));
      }
    }

    // Dynamic import(`...`) calls
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const line = getLine(sf, node.getStart(sf));
      const mod = getStaticStringValue(node.arguments[0]);
      if (mod !== null) {
        checkModuleImport(mod, line);
      } else if (isCore) {
        add('pure-core-no-io', line, 'Dynamic import() is forbidden in Layer-0 src/core/');
      }
    }

    // Direct runtime identifier references: fetch, (fetch)(), const f = fetch, fetch.call,
    // eval, (0, eval), Function, new Function, require, and `process` / `const { env } = process` in src/core/
    if (ts.isIdentifier(node) && isReferenceIdentifier(node)) {
      const text = node.text;
      if (
        text === 'fetch' ||
        text === 'eval' ||
        text === 'Function' ||
        text === 'require' ||
        (text === 'process' && isCore)
      ) {
        flagForbiddenSymbol(text, getLine(sf, node.getStart(sf)), 'reference');
      }
    }

    // Global object property & bracket accesses:
    // globalThis.fetch, window.fetch, self.fetch, globalThis['fetch'], window.eval,
    // globalThis.eval, new globalThis.Function, globalThis.process.env, etc.
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (isGlobalObjectExpr(node.expression)) {
        const prop = getStaticMemberName(node);
        if (
          prop === 'fetch' ||
          prop === 'eval' ||
          prop === 'Function' ||
          prop === 'require' ||
          (prop === 'process' && isCore)
        ) {
          flagForbiddenSymbol(prop, getLine(sf, node.getStart(sf)), 'via global object access');
        }
      }
    }

    // Object destructuring from global objects: `const { fetch } = globalThis`, `const { process } = window`
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isGlobalObjectExpr(node.initializer)
    ) {
      for (const elem of node.name.elements) {
        const prop = getBindingElementSourceProp(elem);
        if (
          prop === 'fetch' ||
          prop === 'eval' ||
          prop === 'Function' ||
          prop === 'require' ||
          (prop === 'process' && isCore)
        ) {
          flagForbiddenSymbol(prop, getLine(sf, elem.getStart(sf)), 'via global destructuring');
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return localViolations;
}

function checkSourceAst(absPath) {
  const rel = toPosixRel(absPath);
  const content = readFileSync(absPath, 'utf-8');
  violations.push(...checkSourceCodeAst(content, rel));
}

export function checkTestCodeAst(content, rel) {
  const localViolations = [];
  const add = (rule, line, detail) => {
    localViolations.push(formatViolation(rule, rel, line, detail));
  };

  const sf = ts.createSourceFile(rel, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

  function checkTimerModule(mod, line) {
    if (TIMER_MODULES.has(mod)) {
      add(
        'no-test-sleep',
        line,
        `Importing '${mod}' is forbidden in tests/ (use vi.useFakeTimers() or injectable clocks/sleepers)`
      );
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const mod = getStaticStringValue(node.moduleSpecifier);
      if (mod !== null) checkTimerModule(mod, getLine(sf, node.getStart(sf)));
    }

    if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const mod = getStaticStringValue(node.moduleSpecifier);
      if (mod !== null) checkTimerModule(mod, getLine(sf, node.getStart(sf)));
    }

    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const mod = getStaticStringValue(node.arguments[0]);
      if (mod !== null) checkTimerModule(mod, getLine(sf, node.getStart(sf)));
    }

    if (ts.isIdentifier(node) && node.text === 'setTimeout' && isReferenceIdentifier(node)) {
      add(
        'no-test-sleep',
        getLine(sf, node.getStart(sf)),
        'Real setTimeout() sleep delays are forbidden in tests/ (use vi.useFakeTimers() or injectable clocks/sleepers)'
      );
    }

    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (isGlobalObjectExpr(node.expression) && getStaticMemberName(node) === 'setTimeout') {
        add(
          'no-test-sleep',
          getLine(sf, node.getStart(sf)),
          'Real setTimeout() sleep delays via global object are forbidden in tests/'
        );
      }
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isGlobalObjectExpr(node.initializer)
    ) {
      for (const elem of node.name.elements) {
        if (getBindingElementSourceProp(elem) === 'setTimeout') {
          add(
            'no-test-sleep',
            getLine(sf, elem.getStart(sf)),
            'Real setTimeout() sleep delays via global destructuring are forbidden in tests/'
          );
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return localViolations;
}

function checkTestAst(absPath) {
  const rel = toPosixRel(absPath);
  const content = readFileSync(absPath, 'utf-8');
  violations.push(...checkTestCodeAst(content, rel));
}

/* ============================================================================
 * 2. Lean 4 Full Lexical Scanner (imported from ./lean_lexer.mjs)
 * ========================================================================== */

export function checkLeanSource(src, rel) {
  const localViolations = [];
  const tokens = scanLeanCodeTokens(src);

  for (const tok of tokens) {
    if (FORBIDDEN_LEAN_TOKENS.has(tok.text)) {
      localViolations.push(
        formatViolation(
          'lean-no-trust-escape',
          rel,
          tok.line,
          `Forbidden Lean token '${tok.text}' outside comments/strings`
        )
      );
    }
    if (tok.text === 'example') {
      localViolations.push(
        formatViolation(
          'lean-no-anonymous-example',
          rel,
          tok.line,
          'Anonymous `example` declarations are forbidden in audited Lean files (use named `theorem`)'
        )
      );
    }
  }

  return localViolations;
}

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
    violations.push(...checkLeanSource(src, rel));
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
