import { LatencyRule } from './types';

export const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export const MOCK_RESPONSE_HEADERS: Record<string, string> = {
  'content-type': 'application/json',
  'x-chaos-mock': 'true',
};

export const MAX_CAPTURED_BODY_BYTES = 256 * 1024;
export const MAX_CLONE_RESPONSE_BYTES = 2 * 1024 * 1024;
export const REQUEST_STREAM_TIMEOUT_MS = 500;
export const RESPONSE_STREAM_TIMEOUT_MS = 3000;

export const LIVE_STREAM_CONTENT_TYPE_RE =
  /^(text\/event-stream|multipart\/x-mixed-replace)\b/i;

export const BINARY_CONTENT_TYPE_RE =
  /^(image\/(?!svg\+xml)|video\/|audio\/|font\/)|application\/(octet-stream|pdf|zip|x-zip-compressed|gzip|x-gzip|x-tar|x-bzip2|x-7z-compressed|vnd\.rar|wasm|protobuf|x-protobuf|msgpack|cbor|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.|grpc)/i;

export function clampMockStatus(status: number): number {
  const normalized = Math.trunc(status);
  return Math.min(599, Math.max(200, normalized));
}

export function buildMockBody(
  rule: LatencyRule,
  status: number,
  flakyMessage?: string
): string | null {
  if (NULL_BODY_STATUSES.has(status)) return null;
  if (rule.mockBody) return rule.mockBody;
  return JSON.stringify({
    message: flakyMessage || `Synthetic mock response ${status}`,
    rule: rule.name,
    status,
  });
}

export function createMockPayload(
  rule: LatencyRule,
  rawStatus: number,
  flakyMessage?: string
) {
  const status = clampMockStatus(rawStatus);
  const body = buildMockBody(rule, status, flakyMessage);
  return {
    status,
    statusText: `Chaos Mock ${status}`,
    body,
    size: body ? new Blob([body]).size : 0,
    headers: { ...MOCK_RESPONSE_HEADERS },
  };
}

export function doesUrlMatchRule(url: string, rule: LatencyRule): boolean {
  if (!rule.enabled || !rule.urlPattern) return false;
  const pattern = rule.urlPattern.trim();
  if (!pattern) return false;

  try {
    const lowerUrl = url.toLowerCase();
    const lowerPattern = pattern.toLowerCase();

    // 1. Direct substring match (case-insensitive)
    if (lowerUrl.includes(lowerPattern)) {
      return true;
    }

    // 2. Wildcard glob matching (* and ?)
    if (pattern.includes('*') || pattern.includes('?')) {
      let glob = pattern;
      // If the wildcard doesn't start with http or *, allow matching anywhere in path/url
      if (!glob.startsWith('*') && !glob.startsWith('http://') && !glob.startsWith('https://')) {
        glob = '*' + glob;
      }
      if (!glob.endsWith('*')) {
        glob = glob + '*';
      }
      const regexStr =
        '^' +
        glob
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
          .replace(/\?/g, '.') +
        '$';
      return new RegExp(regexStr, 'i').test(url);
    }

    return false;
  } catch {
    return false;
  }
}

export function findMatchingRule(
  rules: LatencyRule[],
  url: string,
  method: string = 'GET'
): LatencyRule | undefined {
  const reqMethod = (method || 'GET').toUpperCase();
  // Prefer explicit HTTP method match over fallback 'ALL' rules
  let fallbackAllMatch: LatencyRule | undefined;

  for (const rule of rules) {
    if (!doesUrlMatchRule(url, rule)) continue;
    const ruleMethod = (rule.method || 'ALL').toUpperCase();
    if (ruleMethod === reqMethod) {
      return rule;
    }
    if (ruleMethod === 'ALL' && !fallbackAllMatch) {
      fallbackAllMatch = rule;
    }
  }

  return fallbackAllMatch;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseContentLength(value?: string | null): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function classifySkippedBody(contentType: string, headerSize: number | null): string | null {
  const normalized = contentType.toLowerCase();
  const shortType = normalized.split(';')[0].trim();

  if (normalized && LIVE_STREAM_CONTENT_TYPE_RE.test(normalized)) {
    return `[Live Stream Skipped (${shortType})]`;
  }
  if (normalized && BINARY_CONTENT_TYPE_RE.test(normalized)) {
    return `[Binary Response Skipped (${shortType})]`;
  }
  if (headerSize !== null && headerSize > MAX_CLONE_RESPONSE_BYTES) {
    return `[Large Response Skipped (${formatByteSize(headerSize)} exceeds ${formatByteSize(MAX_CLONE_RESPONSE_BYTES)} limit)]`;
  }
  return null;
}

export function measureTextBytes(text: string): number {
  return text.length <= MAX_CLONE_RESPONSE_BYTES ? new Blob([text]).size : text.length;
}

export function serializeFormData(fd: FormData): string {
  const entries: Record<string, any> = {};
  fd.forEach((val, key) => {
    entries[key] = typeof val === 'string' ? val : `[File: ${val.name}]`;
  });
  return JSON.stringify(entries);
}

export function extractFetchHeaders(headersInit?: HeadersInit): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!headersInit) return headers;

  if (headersInit instanceof Headers) {
    headersInit.forEach((val, key) => {
      headers[key] = val;
    });
  } else if (Array.isArray(headersInit)) {
    for (const pair of headersInit) {
      if (Array.isArray(pair) && pair.length >= 2) {
        headers[pair[0]] = pair[1];
      }
    }
  } else {
    Object.assign(headers, headersInit);
  }

  return headers;
}

export function extractSyncBody(body: BodyInit | null | undefined): string | null {
  if (!body) return null;
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof FormData) return serializeFormData(body);
  return '[Binary/Stream Body]';
}

export function truncateCapturedText(
  text: string,
  maxBytes: number,
  totalKnownBytes?: number
): string {
  if (text.length * 3 <= maxBytes) {
    return text;
  }

  const encoder = new TextEncoder();
  const prefix = text.slice(0, maxBytes);
  const encoded = encoder.encode(prefix);
  if (encoded.byteLength <= maxBytes && text.length <= maxBytes) {
    return text;
  }

  const clippedBytes = encoded.byteLength > maxBytes ? encoded.subarray(0, maxBytes) : encoded;
  let clippedText = new TextDecoder().decode(clippedBytes);
  if (encoded.byteLength > maxBytes && clippedText.endsWith('\uFFFD')) {
    clippedText = clippedText.slice(0, -1);
  }

  const totalLabel =
    totalKnownBytes && totalKnownBytes > maxBytes
      ? ` of ${formatByteSize(totalKnownBytes)}`
      : '';
  return `${clippedText}\n\n...[Truncated at ${formatByteSize(maxBytes)}${totalLabel}]`;
}

export interface BoundedStreamResult {
  text: string | null;
  bytesRead: number;
  truncated: boolean;
  timedOut: boolean;
}

export async function readBoundedTextStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  timeoutMs: number
): Promise<BoundedStreamResult> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  let truncated = false;
  let timedOut = false;

  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

  const pump = (async () => {
    while (!timedOut) {
      const { done, value } = await reader.read();
      if (done || timedOut) break;
      if (!value) continue;

      if (bytesRead + value.byteLength > maxBytes) {
        const remaining = maxBytes - bytesRead;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          bytesRead += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      bytesRead += value.byteLength;
    }
  })().catch(() => {});

  const timeoutPromise = new Promise<void>((resolve) => {
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      reader.cancel().catch(() => {});
      resolve();
    }, timeoutMs);
  });

  await Promise.race([pump, timeoutPromise]);
  if (timeoutTimer !== null) {
    clearTimeout(timeoutTimer);
  }

  if (bytesRead === 0) {
    return { text: null, bytesRead: 0, truncated, timedOut };
  }

  const combined = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    text: new TextDecoder().decode(combined),
    bytesRead,
    truncated,
    timedOut,
  };
}

export async function readClonedRequestBody(
  clonedReq: Request,
  headers: Record<string, string>
): Promise<string | null> {
  try {
    const contentType = (
      clonedReq.headers.get('content-type') ||
      Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ||
      ''
    ).toLowerCase();

    if (contentType.includes('multipart/form-data')) {
      try {
        return serializeFormData(await clonedReq.formData());
      } catch {
        return '[Binary/Stream Body]';
      }
    }

    if (
      contentType &&
      (BINARY_CONTENT_TYPE_RE.test(contentType) || LIVE_STREAM_CONTENT_TYPE_RE.test(contentType))
    ) {
      clonedReq.body?.cancel().catch(() => {});
      return '[Binary/Stream Body]';
    }

    if (!clonedReq.body) {
      const text = await clonedReq.text();
      return text ? truncateCapturedText(text, MAX_CAPTURED_BODY_BYTES) : null;
    }

    const { text, truncated, timedOut } = await readBoundedTextStream(
      clonedReq.body,
      MAX_CAPTURED_BODY_BYTES,
      REQUEST_STREAM_TIMEOUT_MS
    );

    if (timedOut) {
      return text ? `${text}\n...[Streaming Request Body]` : '[Streaming Request Body]';
    }
    if (truncated && text !== null) {
      return `${text}\n...[Truncated at ${formatByteSize(MAX_CAPTURED_BODY_BYTES)}]`;
    }
    return text;
  } catch {
    return '[Unreadable Request Body]';
  }
}
