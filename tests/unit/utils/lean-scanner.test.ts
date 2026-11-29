import { describe, it, expect } from 'vitest';
import { scanLeanCodeTokens } from '../../../scripts/lean_lexer.mjs';
import { checkLeanSource } from '../../../scripts/check_architecture_ratchets.mjs';

describe('Lean 4 Lexical Ratchet Scanner', () => {
  it('ignores forbidden tokens in line comments and nested block comments', () => {
    const src = `
      -- sorry axiom native_decide
      /- outer comment /- inner sorry -/ still comment axiom -/
      theorem clean : True := trivial
    `;
    const tokens = scanLeanCodeTokens(src).map((t) => t.text);
    expect(tokens).not.toContain('sorry');
    expect(tokens).not.toContain('axiom');
    expect(tokens).not.toContain('native_decide');
    expect(tokens).toContain('clean');
  });

  it('handles char literals including double-quote char without desyncing string state', () => {
    const src = `
      def q : Char := '"'
      theorem leaked : True := sorry
    `;
    const tokens = scanLeanCodeTokens(src).map((t) => t.text);
    expect(tokens).toContain('sorry');
  });

  it('[Finding 10] handles escaped single-quote char paired with double-quote char without desyncing', () => {
    const src = `
      def pair : Char × Char := ('\\'','"')
      theorem evil : False := sorry
    `;
    const tokens = scanLeanCodeTokens(src).map((t) => t.text);
    expect(tokens).toContain('sorry');

    const escapes = `
      def a := ('\\\\', '"')
      def b := ('\\x27', '"')
      def c := ('\\u0027', '"')
      theorem stillCaught : False := by sorry
    `;
    expect(scanLeanCodeTokens(escapes).map((t) => t.text)).toContain('sorry');
  });

  it('handles raw strings r#"..."# and r##"..."## accurately', () => {
    const src = `
      def a := r#"sorry inside raw"#
      def b := r##"still raw "# sorry still raw"##
      def c := native_decide
    `;
    const tokens = scanLeanCodeTokens(src).map((t) => t.text);
    expect(tokens).not.toContain('sorry');
    expect(tokens).toContain('native_decide');
  });

  it('[Finding 10] scans code inside ALL interpolated strings (s!, m!, f!, println!, nested) while ignoring literal text', () => {
    const src = `
      def ok := s!"sorry in text {if c == '"' then axiom else 1} sorry after"
    `;
    const tokens = scanLeanCodeTokens(src).map((t) => t.text);
    expect(tokens).not.toContain('sorry');
    expect(tokens).toContain('axiom');

    const fInterp = `
      def x := f!"benign sorry {(by sorry : Nat)} tail"
    `;
    expect(scanLeanCodeTokens(fInterp).map((t) => t.text)).toContain('sorry');

    const printlnInterp = `
      def y : IO Unit := println!"benign axiom {(by sorry : Nat)}"
    `;
    expect(scanLeanCodeTokens(printlnInterp).map((t) => t.text)).toContain('sorry');
    expect(scanLeanCodeTokens(printlnInterp).map((t) => t.text)).not.toContain('axiom');

    const nestedInterp = `
      def z := s!"outer {f!"inner {(by native_decide : Nat)}"}"
    `;
    expect(scanLeanCodeTokens(nestedInterp).map((t) => t.text)).toContain('native_decide');
  });

  it('[Finding 10] detects and rejects anonymous example declarations with sorry', () => {
    const src = `
      def x : Char × Char := ('\\'','"')
      example : False := by sorry
    `;
    const violations = checkLeanSource(src, 'formal/lean/Test.lean');
    expect(violations.some((v) => v.includes('lean-no-anonymous-example'))).toBe(true);
    expect(violations.some((v) => v.includes('lean-no-trust-escape') && v.includes('sorry'))).toBe(
      true
    );
  });
});
