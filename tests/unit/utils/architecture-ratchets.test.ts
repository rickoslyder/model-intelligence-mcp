import { describe, it, expect } from 'vitest';
import {
  checkSourceCodeAst,
  checkTestCodeAst,
} from '../../../scripts/check_architecture_ratchets.mjs';

describe('[Finding 11] TypeScript AST Architecture Ratchets', () => {
  describe('fetch-sole-owner bypasses in src/', () => {
    const cases = [
      ['self.fetch', `export const x = self.fetch('https://example.com');`],
      ['window.fetch', `export const x = window.fetch('https://example.com');`],
      ["globalThis['fetch']", `export const x = globalThis['fetch']('https://example.com');`],
      ['(fetch)()', `export const x = (fetch)('https://example.com');`],
      ['aliased fetch', `const f = fetch; export const x = f('https://example.com');`],
      ['fetch.call', `export const x = fetch.call(globalThis, 'https://example.com');`],
      ['destructured globalThis.fetch', `const { fetch: f } = globalThis; export const x = f;`],
    ];

    it.each(cases)('flags %s outside src/clients/base-client.ts', (_label, code) => {
      const violations = checkSourceCodeAst(code, 'src/services/evil.ts');
      expect(violations.some((v) => v.includes('[fetch-sole-owner]'))).toBe(true);
    });

    it('allows fetch inside src/clients/base-client.ts and ignores property/type names', () => {
      expect(
        checkSourceCodeAst(`export const r = fetch('https://example.com');`, 'src/clients/base-client.ts')
      ).toEqual([]);
      expect(
        checkSourceCodeAst(
          `export interface Foo { fetch: string }\nexport const obj = { fetch: 123 };`,
          'src/services/safe.ts'
        )
      ).toEqual([]);
    });
  });

  describe('no-eval & no-new-function bypasses in src/', () => {
    const evalCases = [
      ['window.eval', `export const x = window.eval('1+1');`],
      ['globalThis.eval', `export const x = globalThis.eval('1+1');`],
      ['indirect (0, eval)', `export const x = (0, eval)('1+1');`],
      ["globalThis['eval']", `export const x = globalThis['eval']('1+1');`],
    ];

    it.each(evalCases)('flags %s', (_label, code) => {
      const violations = checkSourceCodeAst(code, 'src/utils/evil.ts');
      expect(violations.some((v) => v.includes('[no-eval]'))).toBe(true);
    });

    const fnCases = [
      ['new globalThis.Function', `export const f = new globalThis.Function('return 1');`],
      ['new window.Function', `export const f = new window.Function('return 1');`],
      ["new globalThis['Function']", `export const f = new globalThis['Function']('return 1');`],
      ['(Function)(...)', `export const f = (Function)('return 1');`],
      ['aliased Function', `const F = Function; export const f = new F('return 1');`],
    ];

    it.each(fnCases)('flags %s', (_label, code) => {
      const violations = checkSourceCodeAst(code, 'src/utils/evil.ts');
      expect(violations.some((v) => v.includes('[no-new-function]'))).toBe(true);
    });
  });

  describe('fs-sole-owner & no-double-cast bypasses in src/', () => {
    it('flags dynamic import and export re-export of node:fs outside FileStore', () => {
      const dynViolations = checkSourceCodeAst(
        `export async function x() { return await import('node:fs/promises'); }`,
        'src/services/evil.ts'
      );
      expect(dynViolations.some((v) => v.includes('[fs-sole-owner]'))).toBe(true);

      const reexportViolations = checkSourceCodeAst(
        `export * from 'node:fs';`,
        'src/services/evil.ts'
      );
      expect(reexportViolations.some((v) => v.includes('[fs-sole-owner]'))).toBe(true);

      // FileStore remains allowed to import node:fs
      expect(
        checkSourceCodeAst(`import { readFileSync } from 'node:fs'; export { readFileSync };`, 'src/cache/file-store.ts')
      ).toEqual([]);
    });

    it('flags parenthesized double cast (x as unknown) as T', () => {
      const violations = checkSourceCodeAst(
        `export function cast(x: string): number { return (x as unknown) as number; }`,
        'src/tools/evil.ts'
      );
      expect(violations.some((v) => v.includes('[no-double-cast]'))).toBe(true);
    });
  });

  describe('pure-core-no-io process bypasses in src/core/', () => {
    const coreProcessCases = [
      ['globalThis.process.env', `export const x = globalThis.process.env.SECRET;`],
      ["process['env']", `export const x = process['env'];`],
      ['const { env } = process', `const { env } = process; export const x = env;`],
      ['const { process: p } = globalThis', `const { process: p } = globalThis; export const x = p;`],
      ["dynamic import('node:fs')", `export const x = import('node:fs');`],
    ];

    it.each(coreProcessCases)('flags %s inside src/core/', (_label, code) => {
      const violations = checkSourceCodeAst(code, 'src/core/evil.ts');
      expect(violations.some((v) => v.includes('[pure-core-no-io]'))).toBe(true);
    });
  });

  describe('no-test-sleep bypasses in tests/', () => {
    const testSleepCases = [
      ['window.setTimeout', `export const x = window.setTimeout(() => {}, 10);`],
      ["globalThis['setTimeout']", `export const x = globalThis['setTimeout'](() => {}, 10);`],
      ['aliased setTimeout', `const st = setTimeout; export const x = st(() => {}, 10);`],
      [
        "import from 'node:timers/promises'",
        `import { setTimeout as delay } from 'node:timers/promises'; export const x = delay(10);`,
      ],
      [
        "dynamic import('node:timers/promises')",
        `export async function x() { return await import('node:timers/promises'); }`,
      ],
    ];

    it.each(testSleepCases)('flags %s inside tests/', (_label, code) => {
      const violations = checkTestCodeAst(code, 'tests/unit/evil.test.ts');
      expect(violations.some((v) => v.includes('[no-test-sleep]'))).toBe(true);
    });
  });
});
