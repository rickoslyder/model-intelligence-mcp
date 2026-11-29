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

/**
 * Tokenize Lean 4 source code while accurately stripping:
 *  - Line comments `-- ...`
 *  - Arbitrarily nested block comments `/- ... /- ... -/ ... -/`
 *  - Standard string literals `"..."` with escapes
 *  - Char literals `'a'`, `'"'`, `'\''`, `'\\'`
 *  - Raw string literals `r"..."`, `r#"..."#`, `r##"..."##`, ...
 *  - Interpolated strings `s!"...{code}..."` (scanning code inside `{...}` recursively)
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
    if (i + 2 < n && source[i + 1] !== '\\' && source[i + 1] !== '\n' && source[i + 2] === '\'') {
      i += 3;
      return true;
    }
    if (i + 1 < n && source[i + 1] === '\\') {
      let j = i + 2;
      while (j < n && source[j] !== '\'' && source[j] !== '\n' && j - i <= 12) {
        j++;
      }
      if (j < n && source[j] === '\'') {
        i = j + 1;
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

    if (
      (ch === 's' || ch === 'm') &&
      source[i + 1] === '!' &&
      source[i + 2] === '"' &&
      (i === 0 || !isIdentPart(source[i - 1]))
    ) {
      i += 3;
      skipInterpolatedStringBody();
      continue;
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
      tokens.push({ text: source.slice(start, i), line: tokLine });
      continue;
    }

    i++;
  }

  return tokens;
}
