/**
 * Canonical Layer-0 pure HTTP policy, retryability, backoff, and SSRF guard.
 * Zero I/O, zero external dependencies, erasable TypeScript syntax only.
 * Live-exported directly to Lean 4 (formal/lean/ModelIntelTables/Generated.lean).
 */

export const HTTP_OUTCOMES = [
  'ok_2xx',
  'redirect_3xx',
  'client_4xx',
  'rate_limit_429',
  'server_5xx',
  'network_error',
  'timeout',
  'response_too_large',
  'invalid_payload',
] as const;

export type HttpOutcome = (typeof HTTP_OUTCOMES)[number];

export const RETRY_BACKOFF_KINDS = [
  'none',
  'standard',
  'rate_limit',
] as const;

export type RetryBackoffKind = (typeof RETRY_BACKOFF_KINDS)[number];

export interface HttpOutcomePolicy {
  readonly outcome: HttpOutcome;
  readonly retryable: boolean;
  readonly backoffKind: RetryBackoffKind;
  readonly isSecurityBlock: boolean;
  readonly isSuccess: boolean;
}

export const HTTP_POLICY_TABLE: Readonly<Record<HttpOutcome, HttpOutcomePolicy>> = {
  ok_2xx: {
    outcome: 'ok_2xx',
    retryable: false,
    backoffKind: 'none',
    isSecurityBlock: false,
    isSuccess: true,
  },
  redirect_3xx: {
    outcome: 'redirect_3xx',
    retryable: false,
    backoffKind: 'none',
    isSecurityBlock: true,
    isSuccess: false,
  },
  client_4xx: {
    outcome: 'client_4xx',
    retryable: false,
    backoffKind: 'none',
    isSecurityBlock: false,
    isSuccess: false,
  },
  rate_limit_429: {
    outcome: 'rate_limit_429',
    retryable: true,
    backoffKind: 'rate_limit',
    isSecurityBlock: false,
    isSuccess: false,
  },
  server_5xx: {
    outcome: 'server_5xx',
    retryable: true,
    backoffKind: 'standard',
    isSecurityBlock: false,
    isSuccess: false,
  },
  network_error: {
    outcome: 'network_error',
    retryable: true,
    backoffKind: 'standard',
    isSecurityBlock: false,
    isSuccess: false,
  },
  timeout: {
    outcome: 'timeout',
    retryable: true,
    backoffKind: 'standard',
    isSecurityBlock: false,
    isSuccess: false,
  },
  response_too_large: {
    outcome: 'response_too_large',
    retryable: false,
    backoffKind: 'none',
    isSecurityBlock: true,
    isSuccess: false,
  },
  invalid_payload: {
    outcome: 'invalid_payload',
    retryable: false,
    backoffKind: 'none',
    isSecurityBlock: false,
    isSuccess: false,
  },
};

export const HTTP_LIMITS = {
  maxResponseBytes: 10 * 1024 * 1024, // 10 MiB
  maxRetriesCap: 5,
  standardBaseDelayMs: 1000,
  standardMaxDelayMs: 30000,
  rateLimitBaseDelayMs: 5000,
  rateLimitMaxDelayMs: 60000,
  minTimeoutMs: 500,
  maxTimeoutMs: 120000,
} as const;

export const DEFAULT_ALLOWED_HOSTS = {
  artificialAnalysis: ['artificialanalysis.ai'] as readonly string[],
  openRouter: ['openrouter.ai'] as readonly string[],
} as const;

/**
 * Classify an HTTP status code into a canonical HttpOutcome.
 */
export function classifyHttpStatus(status: number): HttpOutcome {
  if (!Number.isInteger(status)) {
    return 'invalid_payload';
  }
  if (status >= 200 && status < 300) {
    return 'ok_2xx';
  }
  if (status >= 300 && status < 400) {
    return 'redirect_3xx';
  }
  if (status === 429) {
    return 'rate_limit_429';
  }
  if (status >= 400 && status < 500) {
    return 'client_4xx';
  }
  if (status >= 500 && status < 600) {
    return 'server_5xx';
  }
  return 'invalid_payload';
}

/**
 * Compute bounded retry delay in milliseconds.
 */
export function computeRetryDelayMs(
  attempt: number,
  backoffKind: RetryBackoffKind,
  retryAfterMs?: number
): number {
  if (backoffKind === 'none') {
    return 0;
  }

  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.min(10, Math.floor(attempt))) : 0;

  if (
    retryAfterMs !== undefined &&
    Number.isFinite(retryAfterMs) &&
    retryAfterMs >= 0
  ) {
    return Math.min(HTTP_LIMITS.rateLimitMaxDelayMs, Math.floor(retryAfterMs));
  }

  if (backoffKind === 'rate_limit') {
    return Math.min(
      HTTP_LIMITS.rateLimitMaxDelayMs,
      HTTP_LIMITS.rateLimitBaseDelayMs * Math.pow(2, safeAttempt)
    );
  }

  return Math.min(
    HTTP_LIMITS.standardMaxDelayMs,
    HTTP_LIMITS.standardBaseDelayMs * Math.pow(2, safeAttempt)
  );
}

/**
 * Parse Retry-After header value (delta-seconds or HTTP date) into bounded ms.
 */
export function parseRetryAfterMs(headerValue: string | null, nowMs: number): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (/^\d{1,6}$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Math.min(HTTP_LIMITS.rateLimitMaxDelayMs, seconds * 1000);
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = Math.max(0, parsedDate - nowMs);
    return Math.min(HTTP_LIMITS.rateLimitMaxDelayMs, delta);
  }
  return undefined;
}

export interface UrlValidationResult {
  readonly ok: boolean;
  readonly url?: URL;
  readonly reason?: string;
}

function isBlockedIpv4Tuple(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  // 0.0.0.0/8 (unspecified / current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 multicast and 240.0.0.0/4 reserved / broadcast
  if (a >= 224) return true;
  return false;
}

function isBlockedHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, '');
  if (!host) {
    return true;
  }

  // Block localhost and local-domain suffixes
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv6 literals appear bracketed in URL.hostname
  if (host.startsWith('[') && host.endsWith(']')) {
    const inner = host.slice(1, -1).toLowerCase();
    // Loopback ::1, unspecified ::
    if (inner === '::1' || inner === '::' || inner === '0:0:0:0:0:0:0:1' || inner === '0:0:0:0:0:0:0:0') {
      return true;
    }
    // Unique local fc00::/7 (fc.. or fd..), link-local fe80::/10 (fe8..feb), multicast ff..
    if (/^(fc|fd|fe[89ab]|ff)/i.test(inner)) {
      return true;
    }
    // IPv4-mapped IPv6 (dotted or normalized hex form like ::ffff:7f00:1)
    if (inner.startsWith('::ffff:')) {
      const tail = inner.slice('::ffff:'.length);
      const dotted = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail);
      if (dotted) {
        return isBlockedIpv4Tuple(
          Number(dotted[1]),
          Number(dotted[2]),
          Number(dotted[3]),
          Number(dotted[4])
        );
      }
      const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
      if (hexPair) {
        const hi = Number.parseInt(hexPair[1], 16);
        const lo = Number.parseInt(hexPair[2], 16);
        return isBlockedIpv4Tuple((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);
      }
      return true;
    }
    // Any other IPv6 literal is blocked unless explicitly allowlisted
    return true;
  }

  // Dotted IPv4 literal
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    return isBlockedIpv4Tuple(
      Number(ipv4Match[1]),
      Number(ipv4Match[2]),
      Number(ipv4Match[3]),
      Number(ipv4Match[4])
    );
  }

  // Single integer / hex / octal IPv4 obfuscation
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
    return true;
  }

  return false;
}

/**
 * Validate outbound URL against HTTPS-only, credential-free, SSRF-safe, and optional host-allowlist policy.
 */
export function validateOutboundUrl(
  rawUrl: string,
  allowedHosts?: readonly string[]
): UrlValidationResult {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
    return { ok: false, reason: 'URL must be a non-empty string up to 2048 characters' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Malformed URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: `Disallowed URL protocol: ${parsed.protocol}` };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'URL must not contain embedded credentials' };
  }

  if (isBlockedHost(parsed.hostname)) {
    return { ok: false, reason: `Blocked private or local host: ${parsed.hostname}` };
  }

  if (allowedHosts && allowedHosts.length > 0) {
    const normalizedHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
    const normalizedAllowed = allowedHosts.map((h) => h.toLowerCase().replace(/\.$/, ''));
    if (!normalizedAllowed.includes(normalizedHost)) {
      return { ok: false, reason: `Host not in allowlist: ${normalizedHost}` };
    }
  }

  return { ok: true, url: parsed };
}
