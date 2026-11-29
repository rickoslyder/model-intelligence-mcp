import { describe, it, expect } from 'vitest';
import { scanLeanCodeTokens } from '../../../scripts/lean_lexer.mjs';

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

  it('scans code inside interpolated strings s!"...{expr}..." while ignoring outer string text', () => {
    const src = `
      def ok := s!"sorry in text {if c == '"' then axiom else 1} sorry after"
    `;
    const tokens = scanLeanCodeTokens(src).map((t) => t.text);
    expect(tokens).not.toContain('sorry');
    expect(tokens).toContain('axiom');
  });
});
