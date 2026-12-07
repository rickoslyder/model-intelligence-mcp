/**
 * Lean 4 comment/string/char/raw-string/interpolation-aware lexical scanner.
 * Zero dependencies; shared by scripts/check_architecture_ratchets.mjs and Vitest unit tests.
 */

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '\'' || ch === '?' || ch === '!';
}

function isHexDigit(ch) {
  return (
    (ch >= '0' && ch <= '9') ||
    (ch >= 'a' && ch <= 'f') ||
    (ch >= 'A' && ch <= 'F')
  );
}

/**
 * Tokenize Lean 4 source code while accurately stripping:
 *  - Line comments `-- ...`
 *  - Arbitrarily nested block comments `/- ... /- ... -/ ... -/`
 *  - Standard string literals `"..."` with escapes
 *  - Char literals `'a'`, `'"'`, `'\''`, `'\\'`, `'\xHH'`, `'\uHHHH'`
 *  - Raw string literals `r"..."`, `r#"..."#`, `r##"..."##`, ...
 *  - All Lean interpolated strings `<ident>!"...{code}..."` (`s!`, `m!`, `f!`, `println!`, etc.),
 *    recursively scanning code inside `{...}` while ignoring outer literal text
 */
export function scanLeanCodeTokens(source) {
  const tokens = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  const interpBraceDepths = [];

  function skipLineComment() {
    i += 2;
    while (i < n && source[i] !== '\n') i++;
  }

  function skipNestedBlockComment() {
    i += 2;
    let depth = 1;
    while (i < n && depth > 0) {
      if (source[i] === '\n') {
        line++;
        i++;
      } else if (source[i] === '/' && source[i + 1] === '-') {
        depth++;
        i += 2;
      } else if (source[i] === '-' && source[i + 1] === '/') {
        depth--;
        i += 2;
      } else {
        i++;
      }
    }
  }

  function skipStandardString() {
    i++;
    while (i < n) {
      const ch = source[i];
      if (ch === '\n') {
        line++;
        i++;
      } else if (ch === '\\') {
        if (i + 1 < n && source[i + 1] === '\n') {
          line++;
        }
        i += 2;
      } else if (ch === '"') {
        i++;
        return;
      } else {
        i++;
      }
    }
  }

  function skipInterpolatedStringBody() {
    while (i < n) {
      const ch = source[i];
      if (ch === '\n') {
        line++;
        i++;
      } else if (ch === '\\') {
        if (i + 1 < n && source[i + 1] === '\n') {
          line++;
        }
        i += 2;
      } else if (ch === '"') {
        i++;
        return;
      } else if (ch === '{') {
        i++;
        interpBraceDepths.push(1);
        return;
      } else {
        i++;
      }
    }
  }

  function trySkipRawString() {
    if (source[i] !== 'r') return false;
    if (i > 0 && isIdentPart(source[i - 1])) return false;

    let j = i + 1;
    let hashes = 0;
    while (j < n && source[j] === '#') {
      hashes++;
      j++;
    }
    if (j >= n || source[j] !== '"') return false;

    i = j + 1;
    while (i < n) {
      if (source[i] === '\n') {
        line++;
        i++;
        continue;
      }
      if (source[i] === '"') {
        let k = i + 1;
        let matched = 0;
        while (matched < hashes && k < n && source[k] === '#') {
          matched++;
          k++;
        }
        if (matched === hashes) {
          i = k;
          return true;
        }
      }
      i++;
    }
    return true;
  }

  function trySkipCharLiteral() {
    if (source[i] !== '\'') return false;
    // Unescaped single-character literal: `'a'`, `'"'`, etc. (not `''` or `'\\'`)
    if (
      i + 2 < n &&
      source[i + 1] !== '\\' &&
      source[i + 1] !== '\'' &&
      source[i + 1] !== '\n' &&
      source[i + 2] === '\''
    ) {
      i += 3;
      return true;
    }
    // Escaped character literal: `'\''`, `'\\'`, `'\"'`, `'\n'`, `'\xHH'`, `'\uHHHH'`
    if (i + 1 < n && source[i + 1] === '\\') {
      // Hex escape: `\xHH`
      if (
        i + 5 < n &&
        source[i + 2] === 'x' &&
        isHexDigit(source[i + 3]) &&
        isHexDigit(source[i + 4]) &&
        source[i + 5] === '\''
      ) {
        i += 6;
        return true;
      }
      // Unicode escape: `\uHHHH`
      if (
        i + 7 < n &&
        source[i + 2] === 'u' &&
        isHexDigit(source[i + 3]) &&
        isHexDigit(source[i + 4]) &&
        isHexDigit(source[i + 5]) &&
        isHexDigit(source[i + 6]) &&
        source[i + 7] === '\''
      ) {
        i += 8;
        return true;
      }
      // Single-char escape (unconditionally skips escaped char at i+2, e.g. '\'' or '\\')
      if (i + 3 < n && source[i + 2] !== '\n' && source[i + 3] === '\'') {
        i += 4;
        return true;
      }
    }
    return false;
  }

  while (i < n) {
    const ch = source[i];

    if (ch === '\n') {
      line++;
      i++;
      continue;
    }

    if (ch === '-' && source[i + 1] === '-') {
      skipLineComment();
      continue;
    }
    if (ch === '/' && source[i + 1] === '-') {
      skipNestedBlockComment();
      continue;
    }

    if (interpBraceDepths.length > 0) {
      if (ch === '{') {
        interpBraceDepths[interpBraceDepths.length - 1]++;
        i++;
        continue;
      }
      if (ch === '}') {
        interpBraceDepths[interpBraceDepths.length - 1]--;
        i++;
        if (interpBraceDepths[interpBraceDepths.length - 1] === 0) {
          interpBraceDepths.pop();
          skipInterpolatedStringBody();
        }
        continue;
      }
    }

    if (trySkipRawString()) {
      continue;
    }

    if (ch === '"') {
      skipStandardString();
      continue;
    }

    if (trySkipCharLiteral()) {
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      const tokLine = line;
      i++;
      while (i < n && isIdentPart(source[i])) i++;
      const ident = source.slice(start, i);
      tokens.push({ text: ident, line: tokLine });

      // General Lean 4 interpolated string macro: `<ident>!"..."` (s!, m!, f!, println!, etc.)
      if (ident.endsWith('!') && i < n && source[i] === '"') {
        i++; // consume opening '"'
        skipInterpolatedStringBody();
      }
      continue;
    }

    i++;
  }

  return tokens;
}
