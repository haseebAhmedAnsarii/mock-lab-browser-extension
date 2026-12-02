import { CapturedRequest, SanitizerConfig } from './types';

export const DEFAULT_SANITIZER_CONFIG: SanitizerConfig = {
  maskAuthorization: true,
  maskCookies: true,
  maskApiKeys: true,
  customMaskKeys: ['password', 'secret', 'token', 'access_token', 'private_key', 'credit_card'],
};

const AUTH_HEADERS = new Set(['authorization', 'proxy-authorization']);
const COOKIE_HEADERS = new Set(['cookie', 'set-cookie']);
const API_KEY_HEADERS = new Set(['x-api-key', 'api-key', 'x-auth-token']);

const SENSITIVE_KEY_PATTERN =
  /password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|private[_-]?key|credit[_-]?card|card[_-]?number|cvv|ssn|session|jwt|auth/i;

const JWT_VALUE_PATTERN = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;

export const MASKED_PLACEHOLDER = '•••••••• [MASKED]';
export const URL_MASKED_PLACEHOLDER = '__MASKED__';

function matchesCustomMaskKey(lowerKey: string, config: SanitizerConfig): boolean {
  return config.customMaskKeys.some((k) => lowerKey.includes(k.toLowerCase()));
}

function isSensitiveKeyName(key: string, config: SanitizerConfig): boolean {
  if (SENSITIVE_KEY_PATTERN.test(key)) return true;
  return matchesCustomMaskKey(key.toLowerCase(), config);
}

function looksLikeJwt(value: string): boolean {
  return JWT_VALUE_PATTERN.test(value.trim());
}

function isSensitiveParam(key: string, value: string, config: SanitizerConfig): boolean {
  return isSensitiveKeyName(key, config) || looksLikeJwt(value);
}

function formatMaskedHeaderValue(value: string): string {
  if (value.startsWith('Bearer ')) {
    return `Bearer ${MASKED_PLACEHOLDER}`;
  }
  if (value.startsWith('Basic ')) {
    return `Basic ${MASKED_PLACEHOLDER}`;
  }
  return MASKED_PLACEHOLDER;
}

/**
 * Sanitizes request and response headers by masking credentials and secrets.
 */
export function sanitizeHeaders(
  headers: Record<string, string>,
  config: SanitizerConfig = DEFAULT_SANITIZER_CONFIG
): Record<string, string> {
  const sanitized: Record<string, string> = {};

  for (const [key, value] of Object.entries(headers)) {
    const lowerKey = key.toLowerCase();
    const isCustom = matchesCustomMaskKey(lowerKey, config);

    let shouldMask = false;
    if (isCustom || (typeof value === 'string' && looksLikeJwt(value))) {
      shouldMask = true;
    } else if (AUTH_HEADERS.has(lowerKey)) {
      shouldMask = config.maskAuthorization;
    } else if (COOKIE_HEADERS.has(lowerKey)) {
      shouldMask = config.maskCookies;
    } else if (API_KEY_HEADERS.has(lowerKey)) {
      shouldMask = config.maskApiKeys;
    } else {
      shouldMask = SENSITIVE_KEY_PATTERN.test(key);
    }

    sanitized[key] = shouldMask ? formatMaskedHeaderValue(value) : value;
  }

  return sanitized;
}

/**
 * Sanitizes parsed URL query parameter tuples for safe UI display.
 */
export function sanitizeQueryParams(
  entries: [string, string][],
  config: SanitizerConfig = DEFAULT_SANITIZER_CONFIG
): [string, string][] {
  return entries.map(([key, value]) => [
    key,
    isSensitiveParam(key, value, config) ? MASKED_PLACEHOLDER : value,
  ]);
}

/**
 * Masks sensitive query parameters (e.g. token, api_key, secret, JWTs) inside a URL string.
 */
export function sanitizeUrl(
  rawUrl: string,
  config: SanitizerConfig = DEFAULT_SANITIZER_CONFIG
): string {
  if (!rawUrl || !rawUrl.includes('?')) return rawUrl;

  try {
    const isHttpAbsolute = /^https?:\/\//i.test(rawUrl);
    const isProtocolRelative = rawUrl.startsWith('//');
    const parsed = new URL(rawUrl, 'http://placeholder.invalid');
    const entries = Array.from(parsed.searchParams.entries());
    if (entries.length === 0) return rawUrl;

    const hasSensitive = entries.some(([k, v]) => isSensitiveParam(k, v, config));
    if (!hasSensitive) return rawUrl;

    const maskedQuery = entries
      .map(([k, v]) => {
        const encodedKey = encodeURIComponent(k);
        const encodedVal = isSensitiveParam(k, v, config)
          ? URL_MASKED_PLACEHOLDER
          : encodeURIComponent(v);
        return `${encodedKey}=${encodedVal}`;
      })
      .join('&');

    const suffix = `?${maskedQuery}${parsed.hash}`;
    if (isHttpAbsolute) {
      return `${parsed.origin}${parsed.pathname}${suffix}`;
    }
    if (isProtocolRelative) {
      return `//${parsed.host}${parsed.pathname}${suffix}`;
    }
    return `${parsed.pathname}${suffix}`;
  } catch {
    return rawUrl;
  }
}

/**
 * Mask sensitive JSON keys, JWTs, or form-urlencoded credentials in request/response bodies.
 */
export function sanitizeBody(
  bodyString?: string | null,
  config: SanitizerConfig = DEFAULT_SANITIZER_CONFIG
): string | undefined | null {
  if (!bodyString) return bodyString;
  const trimmed = bodyString.trim();

  if (looksLikeJwt(trimmed)) {
    return MASKED_PLACEHOLDER;
  }

  try {
    const parsed = JSON.parse(bodyString);
    const masked = maskJsonKeys(parsed, config);
    return JSON.stringify(masked, null, 2);
  } catch {
    // Fallback for URL-encoded form payloads (e.g. password=...&token=...)
    if (
      !trimmed.includes('\n') &&
      !trimmed.includes('<') &&
      trimmed.includes('=') &&
      trimmed.split('&').every((part) => /^[^\s=]+=/.test(part))
    ) {
      const params = Array.from(new URLSearchParams(trimmed).entries());
      if (params.some(([k, v]) => isSensitiveParam(k, v, config))) {
        return params
          .map(([k, v]) =>
            `${encodeURIComponent(k)}=${
              isSensitiveParam(k, v, config) ? URL_MASKED_PLACEHOLDER : encodeURIComponent(v)
            }`
          )
          .join('&');
      }
    }
    return bodyString;
  }
}

/**
 * Returns a sanitized copy of a CapturedRequest suitable for cURL, JSON, and HAR export.
 */
export function sanitizeCapturedRequest(
  req: CapturedRequest,
  config: SanitizerConfig = DEFAULT_SANITIZER_CONFIG
): CapturedRequest {
  return {
    ...req,
    url: sanitizeUrl(req.url, config),
    requestHeaders: sanitizeHeaders(req.requestHeaders || {}, config),
    responseHeaders: req.responseHeaders
      ? sanitizeHeaders(req.responseHeaders, config)
      : req.responseHeaders,
    requestBody: sanitizeBody(req.requestBody, config),
    responseBody: sanitizeBody(req.responseBody, config),
  };
}

function maskJsonKeys(obj: any, config: SanitizerConfig): any {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => maskJsonKeys(item, config));
  }

  const result: Record<string, any> = {};

  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'string' && isSensitiveParam(key, val, config)) {
      result[key] = MASKED_PLACEHOLDER;
    } else if (typeof val === 'object' && val !== null) {
      result[key] = maskJsonKeys(val, config);
    } else {
      result[key] = val;
    }
  }

  return result;
}

