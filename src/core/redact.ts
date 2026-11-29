/**
 * Canonical Layer-0 secret & internal path redaction primitive.
 * Zero I/O, zero process.env access, pure string/object sanitization.
 */

const REDACTED = '[REDACTED]';
const PATH_REDACTED = '[PATH]';

const registeredSecrets = new Set<string>();

/**
 * Register a runtime secret (e.g., API key) so it is always scrubbed from logs and errors.
 */
export function registerSecret(secret: string | undefined): void {
  if (typeof secret !== 'string') {
    return;
  }
  const trimmed = secret.trim();
  if (trimmed.length >= 4) {
    registeredSecrets.add(trimmed);
  }
}

/**
 * Clear registered secrets (intended for test teardown).
 */
export function clearRegisteredSecrets(): void {
  registeredSecrets.clear();
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Redact known secrets and common auth/key patterns from free-form text.
 */
export function redactSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let output = input;

  // 1. Exact registered + caller-provided secrets (longest first to avoid partial match leakage)
  const allSecrets = new Set<string>(registeredSecrets);
  for (const s of extraSecrets) {
    if (typeof s === 'string' && s.trim().length >= 4) {
      allSecrets.add(s.trim());
    }
  }

  const ordered = Array.from(allSecrets).sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    output = output.replace(new RegExp(escapeRegExp(secret), 'g'), REDACTED);
  }

  // 2. Pattern-based redaction for Authorization / API key headers & query parameters
  output = output
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, `$1${REDACTED}`)
    .replace(/\b(x-api-key\s*[:=]\s*)([^\s,;'"`{}]+)/gi, `$1${REDACTED}`)
    .replace(/([?&](?:api[_-]?key|token|secret|key)=)([^&\s]+)/gi, `$1${REDACTED}`)
    .replace(/\bsk-or-v1-[A-Za-z0-9_-]{8,}/g, REDACTED)
    .replace(/\baa_[A-Za-z0-9_-]{8,}/g, REDACTED);

  return output;
}

/**
 * Redact absolute filesystem paths in external error messages to prevent host path leakage.
 */
export function redactFilePaths(input: string): string {
  return input
    .replace(/(?:^|[\s('"`])\/(?:home|Users|root|tmp|var|etc|opt|srv|private)\/[^\s)'"`,;]+/g, (m) => {
      const prefix = m.startsWith('/') ? '' : m[0];
      return `${prefix}${PATH_REDACTED}`;
    })
    .replace(/[A-Za-z]:\\[^\s)'"`,;]+/g, PATH_REDACTED);
}

/**
 * Redact both secrets and internal filesystem paths for external MCP error responses.
 */
export function sanitizeExternalErrorMessage(
  input: string,
  extraSecrets: readonly string[] = []
): string {
  return redactFilePaths(redactSecrets(input, extraSecrets));
}

const SENSITIVE_KEY_PATTERN = /(?:api[_-]?key|authorization|secret|token|password|credential)/i;

/**
 * Recursively redact secrets inside structured log/metadata objects with depth guard.
 */
export function redactStructuredData(
  value: unknown,
  extraSecrets: readonly string[] = [],
  depth = 0
): unknown {
  if (depth > 8) {
    return '[TRUNCATED]';
  }
  if (typeof value === 'string') {
    return redactSecrets(value, extraSecrets);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactStructuredData(item, extraSecrets, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = REDACTED;
    } else {
      out[k] = redactStructuredData(v, extraSecrets, depth + 1);
    }
  }
  return out;
}
