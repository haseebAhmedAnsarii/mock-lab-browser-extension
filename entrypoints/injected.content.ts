import { defineContentScript } from 'wxt/utils/define-content-script';
import { CapturedRequest, LatencyRule } from '../utils/types';

export default defineContentScript({
  matches: ['<all_urls>'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    // Prevent double injection
    if ((window as any).__DEV_CHAOS_INJECTED__) return;
    (window as any).__DEV_CHAOS_INJECTED__ = true;

    let activeRules: LatencyRule[] = [];
    let isMonitoringEnabled = true;

    // Helper to update active rules & monitoring
    function updateConfig(newRules: any, monitoring: any) {
      if (Array.isArray(newRules)) {
        activeRules = newRules;
      }
      if (typeof monitoring === 'boolean') {
        isMonitoringEnabled = monitoring;
      }
    }

    // Helper to execute replay in page MAIN world context
    function executeReplay(req: any) {
      if (!req || !req.url) return;
      try {
        window.fetch(req.url, {
          method: req.method || 'GET',
          headers: req.headers,
          body: ['POST', 'PUT', 'PATCH'].includes((req.method || '').toUpperCase()) ? req.body : undefined,
        }).catch((err) => {
          console.warn('[Dev Mock Injected] Replay fetch error:', err);
        });
      } catch (err) {
        console.error('[Dev Mock Injected] Failed to replay fetch:', err);
      }
    }

    // Listen for rule/config updates and replay requests via window.postMessage
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      if (event.data?.source === 'DEV_MOCK_CONTENT') {
        if (event.data.type === 'UPDATE_CONFIG') {
          updateConfig(event.data.rules, event.data.monitoringEnabled);
        } else if (event.data.type === 'REPLAY_REQUEST') {
          executeReplay(event.data.request);
        }
      }
    });

    // Announce to the content script that the injected interceptor is ready
    window.postMessage({ source: 'DEV_MOCK_INJECTED', type: 'READY' }, '*');

    const NULL_BODY_STATUSES = new Set([204, 205, 304]);

    function clampMockStatus(status: number): number {
      const normalized = Math.trunc(status);
      return Math.min(599, Math.max(200, normalized));
    }

    function buildMockBody(rule: LatencyRule, status: number, flakyMessage?: string): string | null {
      if (NULL_BODY_STATUSES.has(status)) return null;
      if (rule.mockBody) return rule.mockBody;
      return JSON.stringify({
        message: flakyMessage || `Synthetic mock response ${status}`,
        rule: rule.name,
        status,
      });
    }

    function doesUrlMatchRule(url: string, rule: LatencyRule): boolean {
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

    function findMatchingRule(url: string, method: string = 'GET'): LatencyRule | undefined {
      const reqMethod = (method || 'GET').toUpperCase();
      // Prefer explicit HTTP method match over fallback 'ALL' rules
      let fallbackAllMatch: LatencyRule | undefined;

      for (const rule of activeRules) {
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

    function emitTraceEvent(data: CapturedRequest, eventType: 'API_TRACE' | 'API_TRACE_START' = 'API_TRACE') {
      window.postMessage(
        {
          source: 'DEV_MOCK_INJECTED',
          type: eventType,
          payload: data,
        },
        '*'
      );
    }

    // --------------------------------------------------------------------------
    // Intercept Fetch API
    // --------------------------------------------------------------------------
    const MAX_CAPTURED_BODY_BYTES = 256 * 1024;
    const MAX_CLONE_RESPONSE_BYTES = 2 * 1024 * 1024;
    const REQUEST_STREAM_TIMEOUT_MS = 500;
    const RESPONSE_STREAM_TIMEOUT_MS = 3000;

    const LIVE_STREAM_CONTENT_TYPE_RE =
      /^(text\/event-stream|multipart\/x-mixed-replace)\b/i;

    const BINARY_CONTENT_TYPE_RE =
      /^(image\/(?!svg\+xml)|video\/|audio\/|font\/)|application\/(octet-stream|pdf|zip|x-zip-compressed|gzip|x-gzip|x-tar|x-bzip2|x-7z-compressed|vnd\.rar|wasm|protobuf|x-protobuf|msgpack|cbor|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.|grpc)/i;

    function formatByteSize(bytes: number): string {
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    function parseContentLength(value?: string | null): number | null {
      if (!value) return null;
      const parsed = Number.parseInt(value, 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
    }

    function classifySkippedBody(contentType: string, headerSize: number | null): string | null {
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

    function measureTextBytes(text: string): number {
      return text.length <= MAX_CLONE_RESPONSE_BYTES ? new Blob([text]).size : text.length;
    }

    function serializeFormData(fd: FormData): string {
      const entries: Record<string, any> = {};
      fd.forEach((val, key) => {
        entries[key] = typeof val === 'string' ? val : `[File: ${val.name}]`;
      });
      return JSON.stringify(entries);
    }

    function extractFetchHeaders(headersInit?: HeadersInit): Record<string, string> {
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

    function extractSyncBody(body: BodyInit | null | undefined): string | null {
      if (!body) return null;
      if (typeof body === 'string') return body;
      if (body instanceof URLSearchParams) return body.toString();
      if (body instanceof FormData) return serializeFormData(body);
      return '[Binary/Stream Body]';
    }

    function truncateCapturedText(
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

    interface BoundedStreamResult {
      text: string | null;
      bytesRead: number;
      truncated: boolean;
      timedOut: boolean;
    }

    async function readBoundedTextStream(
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

    async function readClonedRequestBody(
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

        if (contentType && (BINARY_CONTENT_TYPE_RE.test(contentType) || LIVE_STREAM_CONTENT_TYPE_RE.test(contentType))) {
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

    const originalFetch = window.fetch;

    window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      if (!isMonitoringEnabled) {
        return originalFetch.apply(this, [input, init]);
      }

      const requestId = 'req_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
      const startTime = performance.now();
      const startTimestamp = Date.now();

      let url = '';
      let method = 'GET';
      let requestHeaders: Record<string, string> = {};
      let requestBody: string | null = null;
      let clonedRequestForBody: Request | null = null;

      try {
        if (typeof input === 'string') {
          url = input;
        } else if (input instanceof URL) {
          url = input.toString();
        } else if (input instanceof Request) {
          url = input.url;
          method = input.method || 'GET';
          requestHeaders = extractFetchHeaders(input.headers);
        }

        const hasExplicitInitBody = Boolean(init && 'body' in init && init.body !== undefined);

        if (init) {
          if (init.method) method = init.method.toUpperCase();
          // Fetch spec: init.headers replaces Request.headers when provided
          if (init.headers !== undefined) {
            requestHeaders = extractFetchHeaders(init.headers);
          }
          if (hasExplicitInitBody) {
            requestBody = extractSyncBody(init.body);
          }
        }

        // Clone synchronously before originalFetch consumes the Request body stream
        if (!hasExplicitInitBody && input instanceof Request && input.body !== null && !input.bodyUsed) {
          clonedRequestForBody = input.clone();
        }
      } catch {
        // Ignore parsing/cloning errors so page fetch continues undisturbed
      }

      const requestBodyPromise: Promise<string | null> = clonedRequestForBody
        ? readClonedRequestBody(clonedRequestForBody, requestHeaders)
        : Promise.resolve(requestBody);

      // Normalize method & check Route-Level Latency & Chaos Rules
      method = (method || 'GET').toUpperCase();
      const matchingRule = findMatchingRule(url, method);
      const wasThrottled = Boolean(matchingRule);
      const throttleDelayMs = matchingRule ? (matchingRule.delayMs || 0) : 0;

      // Immediately surface a "Waiting..." row before waiting on latency or network
      emitTraceEvent(
        {
          id: requestId,
          url,
          method,
          type: 'fetch',
          startTime: startTimestamp,
          requestHeaders,
          requestBody,
          wasThrottled,
          throttleDelayMs,
          isPending: true,
        },
        'API_TRACE_START'
      );

      if (matchingRule) {

        // Offline Simulation
        if (matchingRule.simulateOffline) {
          if (matchingRule.delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, matchingRule.delayMs));
          }
          const duration = Math.round(performance.now() - startTime);
          const resolvedRequestBody = await requestBodyPromise;
          emitTraceEvent({
            id: requestId,
            url,
            method,
            type: 'fetch',
            startTime: startTimestamp,
            endTime: Date.now(),
            duration,
            status: 0,
            statusText: 'Offline Drop',
            requestHeaders,
            requestBody: resolvedRequestBody,
            error: 'TypeError: Failed to fetch (simulated offline mode)',
            isSlow: duration > 500,
            wasThrottled,
            throttleDelayMs,
          });
          throw new TypeError('Failed to fetch (simulated offline mode)');
        }

        // Check Flaky Failure Rate
        const shouldFailFlaky =
          matchingRule.failureRate && Math.random() * 100 < matchingRule.failureRate;

        // Mock Status Override (either explicitly set or triggered by flaky failure)
        const rawMockStatus = shouldFailFlaky ? (matchingRule.mockStatus || 500) : matchingRule.mockStatus;

        if (rawMockStatus && rawMockStatus > 0) {
          const effectiveMockStatus = clampMockStatus(rawMockStatus);
          if (matchingRule.delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, matchingRule.delayMs));
          }
          const duration = Math.round(performance.now() - startTime);
          const resolvedRequestBody = await requestBodyPromise;
          const mockBody = buildMockBody(
            matchingRule,
            effectiveMockStatus,
            shouldFailFlaky ? `Flaky network chaos failure (${matchingRule.failureRate}% rate)` : undefined
          );

          const mockResponse = new Response(mockBody, {
            status: effectiveMockStatus,
            statusText: `Chaos Mock ${effectiveMockStatus}`,
            headers: {
              'content-type': 'application/json',
              'x-chaos-mock': 'true',
            },
          });

          emitTraceEvent({
            id: requestId,
            url,
            method,
            type: 'fetch',
            startTime: startTimestamp,
            endTime: Date.now(),
            duration,
            status: effectiveMockStatus,
            statusText: `Chaos Mock ${effectiveMockStatus}`,
            requestHeaders,
            requestBody: resolvedRequestBody,
            responseHeaders: { 'content-type': 'application/json', 'x-chaos-mock': 'true' },
            responseBody: mockBody,
            size: mockBody ? new Blob([mockBody]).size : 0,
            isSlow: duration > 500,
            wasThrottled,
            throttleDelayMs,
          });

          return mockResponse;
        }
      }

      try {
        // Send request to real network immediately
        const response = await originalFetch.apply(this, [input, init]);

        // Delay the API response before resolving to caller
        if (throttleDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, throttleDelayMs));
        }

        const duration = Math.round(performance.now() - startTime);
        const responseHeaders = extractFetchHeaders(response.headers);
        const contentType = responseHeaders['content-type'] || '';
        const headerSize = parseContentLength(responseHeaders['content-length']);

        let skipReason: string | null = null;
        if (response.type === 'opaque' || response.type === 'opaqueredirect') {
          skipReason = '[Opaque Response Skipped]';
        } else if (response.body && !NULL_BODY_STATUSES.has(response.status)) {
          skipReason = classifySkippedBody(contentType, headerSize);
        }

        const emitCompletedFetch = (
          resolvedRequestBody: string | null,
          responseBody: string | null,
          size: number
        ) => {
          emitTraceEvent({
            id: requestId,
            url,
            method,
            type: 'fetch',
            startTime: startTimestamp,
            endTime: Date.now(),
            duration,
            status: response.status,
            statusText: response.statusText,
            requestHeaders,
            requestBody: resolvedRequestBody,
            responseHeaders,
            responseBody,
            size,
            isSlow: duration > 500,
            wasThrottled,
            throttleDelayMs,
          });
        };

        if (skipReason !== null || !response.body || NULL_BODY_STATUSES.has(response.status)) {
          void requestBodyPromise
            .then((resolvedRequestBody) => emitCompletedFetch(resolvedRequestBody, skipReason, headerSize ?? 0))
            .catch(() => {});
          return response;
        }

        // Clone synchronously before returning so live/slow caller streams are never blocked
        let responseClone: Response | null = null;
        try {
          responseClone = response.clone();
        } catch {
          responseClone = null;
        }

        void (async () => {
          let responseBody: string | null = null;
          let size = headerSize ?? 0;

          if (!responseClone) {
            responseBody = '[Unreadable Response Body]';
          } else if (!responseClone.body) {
            try {
              const text = await responseClone.text();
              if (text) {
                size = headerSize ?? measureTextBytes(text);
                responseBody = truncateCapturedText(text, MAX_CAPTURED_BODY_BYTES, size);
              }
            } catch {
              responseBody = '[Unreadable Response Body]';
            }
          } else {
            try {
              const { text, bytesRead, truncated, timedOut } = await readBoundedTextStream(
                responseClone.body,
                MAX_CAPTURED_BODY_BYTES,
                RESPONSE_STREAM_TIMEOUT_MS
              );
              size = headerSize ?? bytesRead;
              if (timedOut) {
                responseBody = text
                  ? `${text}\n\n...[Stream Capture Timed Out after ${RESPONSE_STREAM_TIMEOUT_MS / 1000}s]`
                  : '[Streaming Response Skipped (Timed Out)]';
              } else if (truncated && text !== null) {
                const totalLabel =
                  headerSize && headerSize > MAX_CAPTURED_BODY_BYTES
                    ? ` of ${formatByteSize(headerSize)}`
                    : '';
                responseBody = `${text}\n\n...[Truncated at ${formatByteSize(MAX_CAPTURED_BODY_BYTES)}${totalLabel}]`;
              } else {
                responseBody = text;
              }
            } catch {
              responseBody = '[Unreadable Response Body]';
            }
          }

          const resolvedRequestBody = await requestBodyPromise;
          emitCompletedFetch(resolvedRequestBody, responseBody, size);
        })().catch(() => {});

        return response;
      } catch (err: any) {
        if (throttleDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, throttleDelayMs));
        }
        const duration = Math.round(performance.now() - startTime);
        const resolvedRequestBody = await requestBodyPromise;
        emitTraceEvent({
          id: requestId,
          url,
          method,
          type: 'fetch',
          startTime: startTimestamp,
          endTime: Date.now(),
          duration,
          status: 0,
          statusText: 'Network Error',
          requestHeaders,
          requestBody: resolvedRequestBody,
          error: err?.message || String(err),
          isSlow: duration > 500,
          wasThrottled,
          throttleDelayMs,
        });
        throw err;
      }
    };

    // --------------------------------------------------------------------------
    // Intercept XMLHttpRequest (XHR) using a full Virtual Proxy
    // --------------------------------------------------------------------------
    const RealXMLHttpRequest = window.XMLHttpRequest;

    function createProxiedXHR(): any {
      const realXhr = new RealXMLHttpRequest();
      let trace: any = null;
      let matchingRule: LatencyRule | undefined = undefined;
      let isAsyncRequest = true;
      let isThrottling = false;
      let isMocked = false;
      let isVirtualTerminal = false;
      let hasFinalized = false;
      let terminalEventType: 'load' | 'error' | 'timeout' | 'abort' = 'load';
      let mockTimer: ReturnType<typeof setTimeout> | null = null;
      let throttleTimer: ReturnType<typeof setTimeout> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
      let virtualReadyState = 0;
      let virtualStatus = 0;
      let virtualStatusText = '';
      let virtualResponse: any = null;
      let virtualResponseText = '';
      let virtualResponseXML: any = null;
      let virtualResponseURL = '';
      const virtualHeaders: Record<string, string> = {
        'content-type': 'application/json',
        'x-chaos-mock': 'true',
      };

      const useVirtualState = () => isThrottling || isMocked || isVirtualTerminal;

      function clearAllXhrTimers() {
        if (mockTimer !== null) {
          clearTimeout(mockTimer);
          mockTimer = null;
        }
        if (throttleTimer !== null) {
          clearTimeout(throttleTimer);
          throttleTimer = null;
        }
        if (timeoutTimer !== null) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
      }

      const userListeners: { type: string; listener: EventListenerOrEventListenerObject; options?: any }[] = [];

      let userOnReadyStateChange: any = null;
      let userOnLoad: any = null;
      let userOnLoadStart: any = null;
      let userOnLoadEnd: any = null;
      let userOnProgress: any = null;
      let userOnError: any = null;
      let userOnTimeout: any = null;
      let userOnAbort: any = null;

      function dispatchToUser(event: Event) {
        const type = event.type;
        const propMap: Record<string, any> = {
          readystatechange: userOnReadyStateChange,
          load: userOnLoad,
          loadstart: userOnLoadStart,
          loadend: userOnLoadEnd,
          progress: userOnProgress,
          error: userOnError,
          timeout: userOnTimeout,
          abort: userOnAbort,
        };

        const handler = propMap[type];
        if (typeof handler === 'function') {
          try {
            handler.call(proxy, event);
          } catch (e) {
            console.error('[Dev Mock XHR Handler Error]', e);
          }
        }

        for (const entry of [...userListeners]) {
          if (entry.type === type) {
            try {
              if (typeof entry.listener === 'function') {
                entry.listener.call(proxy, event);
              } else if (entry.listener && typeof entry.listener.handleEvent === 'function') {
                entry.listener.handleEvent(event);
              }
            } catch (e) {
              console.error('[Dev Mock XHR Listener Error]', e);
            }
          }
        }
      }

      function emitXhrErrorTrace(statusText: string, errorMessage: string) {
        if (!isMonitoringEnabled || !trace) return;
        const duration = Math.round(performance.now() - trace.startTime);
        emitTraceEvent({
          id: trace.id,
          url: trace.url,
          method: trace.method,
          type: 'xhr',
          startTime: trace.startTimestamp,
          endTime: Date.now(),
          duration,
          status: 0,
          statusText,
          requestHeaders: trace.requestHeaders ?? {},
          requestBody: trace.requestBody ?? null,
          error: errorMessage,
          isSlow: duration > 500,
          wasThrottled: trace.wasThrottled,
          throttleDelayMs: trace.throttleDelayMs,
        });
      }

      function emitXhrTrace() {
        if (!isMonitoringEnabled || !trace) return;
        if (terminalEventType === 'timeout') {
          const timeoutVal = Number(realXhr.timeout) || 0;
          emitXhrErrorTrace(
            'Timeout',
            timeoutVal > 0 ? `XHR timeout exceeded (${timeoutVal}ms)` : 'XHR request timed out'
          );
          return;
        }
        if (terminalEventType === 'error') {
          emitXhrErrorTrace('Network Error', 'XMLHttpRequest network error');
          return;
        }
        if (terminalEventType === 'abort') {
          emitXhrErrorTrace('Aborted', 'Request aborted');
          return;
        }

        const duration = Math.round(performance.now() - trace.startTime);

        const rawHeaders = realXhr.getAllResponseHeaders();
        const responseHeaders: Record<string, string> = {};
        if (rawHeaders) {
          const headerPairs = rawHeaders.trim().split(/[\r\n]+/);
          for (const line of headerPairs) {
            const parts = line.split(': ');
            const header = parts.shift();
            const value = parts.join(': ');
            if (header) responseHeaders[header.toLowerCase()] = value;
          }
        }

        const xhrContentType = responseHeaders['content-type'] || '';
        const xhrHeaderSize = parseContentLength(responseHeaders['content-length']);
        const skipReason = classifySkippedBody(xhrContentType, xhrHeaderSize);

        let responseBody: string | null = null;
        let size = xhrHeaderSize ?? 0;

        try {
          if (skipReason !== null) {
            responseBody = skipReason;
          } else if (realXhr.responseType === '' || realXhr.responseType === 'text') {
            const rawText = realXhr.responseText;
            if (rawText) {
              size = xhrHeaderSize ?? measureTextBytes(rawText);
              responseBody = truncateCapturedText(rawText, MAX_CAPTURED_BODY_BYTES, size);
            }
          } else if (realXhr.responseType === 'json') {
            if (realXhr.response !== null && realXhr.response !== undefined) {
              const serialized = JSON.stringify(realXhr.response);
              if (serialized) {
                size = xhrHeaderSize ?? measureTextBytes(serialized);
                responseBody = truncateCapturedText(serialized, MAX_CAPTURED_BODY_BYTES, size);
              }
            }
          } else {
            responseBody = `[${realXhr.responseType} Response Skipped]`;
            if (xhrHeaderSize === null) {
              if (realXhr.response instanceof ArrayBuffer) {
                size = realXhr.response.byteLength;
              } else if (typeof Blob !== 'undefined' && realXhr.response instanceof Blob) {
                size = realXhr.response.size;
              }
            }
          }
        } catch {
          responseBody = '[Unreadable XHR Response]';
        }

        emitTraceEvent({
          id: trace.id,
          url: trace.url,
          method: trace.method,
          type: 'xhr',
          startTime: trace.startTimestamp,
          endTime: Date.now(),
          duration,
          status: realXhr.status,
          statusText: realXhr.statusText,
          requestHeaders: trace.requestHeaders,
          requestBody: trace.requestBody,
          responseHeaders,
          responseBody,
          size,
          isSlow: duration > 500,
          wasThrottled: trace.wasThrottled,
          throttleDelayMs: trace.throttleDelayMs,
        });
      }

      function finalizeVirtualTerminal(
        kind: 'timeout' | 'abort' | 'error',
        errorMessage: string,
        abortRealXhr: boolean = false
      ) {
        if (hasFinalized) return;
        hasFinalized = true;
        clearAllXhrTimers();
        isThrottling = false;
        isMocked = false;
        isVirtualTerminal = true;

        virtualReadyState = 4;
        virtualStatus = 0;
        virtualStatusText = '';
        virtualResponse = realXhr.responseType === '' || realXhr.responseType === 'text' ? '' : null;
        virtualResponseText = '';
        virtualResponseXML = null;
        virtualResponseURL = '';

        if (abortRealXhr && realXhr.readyState !== 0 && realXhr.readyState !== 4) {
          try {
            realXhr.abort();
          } catch {
            // Ignore abort errors
          }
        }

        const statusTextMap = {
          timeout: 'Timeout',
          abort: 'Aborted',
          error: 'Network Error',
        } as const;

        emitXhrErrorTrace(statusTextMap[kind], errorMessage);

        dispatchToUser(new Event('readystatechange'));
        dispatchToUser(new ProgressEvent(kind));
        dispatchToUser(new ProgressEvent('loadend'));
      }

      function scheduleVirtualTimeout(remainingMs: number, configuredTimeoutMs: number) {
        if (timeoutTimer !== null) {
          clearTimeout(timeoutTimer);
        }
        timeoutTimer = setTimeout(() => {
          timeoutTimer = null;
          finalizeVirtualTerminal(
            'timeout',
            `XHR timeout exceeded (${configuredTimeoutMs}ms)`,
            true
          );
        }, Math.max(0, remainingMs));
      }

      realXhr.addEventListener('loadstart', (e) => {
        if (hasFinalized) return;
        dispatchToUser(e);
      });

      realXhr.addEventListener('progress', (e) => {
        if (hasFinalized || isThrottling) return;
        dispatchToUser(e);
      });

      realXhr.addEventListener('readystatechange', (e) => {
        if (hasFinalized) return;
        if (!isThrottling) {
          dispatchToUser(e);
        } else if (realXhr.readyState < 4) {
          virtualReadyState = realXhr.readyState;
          dispatchToUser(e);
        }
      });

      realXhr.addEventListener('load', (e) => {
        if (hasFinalized) return;
        terminalEventType = 'load';
        if (!isThrottling) {
          dispatchToUser(e);
        }
      });

      realXhr.addEventListener('error', (e) => {
        if (hasFinalized) return;
        terminalEventType = 'error';
        if (!isThrottling) {
          dispatchToUser(e);
        }
      });

      realXhr.addEventListener('timeout', (e) => {
        if (hasFinalized) return;
        terminalEventType = 'timeout';
        if (isThrottling) {
          const timeoutVal = Number(realXhr.timeout) || 0;
          finalizeVirtualTerminal(
            'timeout',
            timeoutVal > 0 ? `XHR timeout exceeded (${timeoutVal}ms)` : 'XHR request timed out',
            false
          );
          return;
        }
        dispatchToUser(e);
      });

      realXhr.addEventListener('abort', (e) => {
        if (hasFinalized) return;
        terminalEventType = 'abort';
        if (isThrottling) {
          finalizeVirtualTerminal('abort', 'Request aborted', false);
          return;
        }
        dispatchToUser(e);
      });

      realXhr.addEventListener('loadend', (e) => {
        if (hasFinalized) return;
        if (!isThrottling) {
          if (timeoutTimer !== null) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          hasFinalized = true;
          emitXhrTrace();
          dispatchToUser(e);
          return;
        }

        const delayMs = matchingRule?.delayMs || 0;
        const capturedOutcome = terminalEventType;
        throttleTimer = setTimeout(() => {
          throttleTimer = null;
          if (hasFinalized) return;
          if (timeoutTimer !== null) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          hasFinalized = true;

          if (capturedOutcome !== 'load') {
            finalizeVirtualTerminalFromDelayedOutcome();
            return;
          }

          virtualReadyState = realXhr.readyState;
          virtualStatus = realXhr.status;
          virtualStatusText = realXhr.statusText;
          virtualResponse = realXhr.response;
          try { virtualResponseText = realXhr.responseText; } catch {}
          try { virtualResponseXML = realXhr.responseXML; } catch {}
          virtualResponseURL = realXhr.responseURL;
          isThrottling = false;

          emitXhrTrace();

          dispatchToUser(new Event('readystatechange'));
          dispatchToUser(new ProgressEvent('load'));
          dispatchToUser(e);
        }, delayMs);

        function finalizeVirtualTerminalFromDelayedOutcome() {
          isThrottling = false;
          isVirtualTerminal = true;
          virtualReadyState = 4;
          virtualStatus = 0;
          virtualStatusText = '';
          virtualResponse = realXhr.responseType === '' || realXhr.responseType === 'text' ? '' : null;
          virtualResponseText = '';
          virtualResponseXML = null;
          virtualResponseURL = '';
          emitXhrTrace();
          dispatchToUser(new Event('readystatechange'));
          dispatchToUser(new ProgressEvent(capturedOutcome));
          dispatchToUser(e);
        }
      });

      const proxy: any = {
        get readyState() {
          return useVirtualState() ? virtualReadyState : realXhr.readyState;
        },
        get status() {
          return useVirtualState() ? virtualStatus : realXhr.status;
        },
        get statusText() {
          return useVirtualState() ? virtualStatusText : realXhr.statusText;
        },
        get response() {
          return useVirtualState() ? virtualResponse : realXhr.response;
        },
        get responseText() {
          return useVirtualState() ? virtualResponseText : realXhr.responseText;
        },
        get responseXML() {
          return useVirtualState() ? virtualResponseXML : realXhr.responseXML;
        },
        get responseURL() {
          return useVirtualState() ? virtualResponseURL : realXhr.responseURL;
        },
        get responseType() {
          return realXhr.responseType;
        },
        set responseType(val) {
          realXhr.responseType = val;
        },
        get timeout() {
          return realXhr.timeout;
        },
        set timeout(val) {
          realXhr.timeout = val;
          // Support dynamic timeout updates while mocked or throttled requests are in flight
          if (trace && trace.startTime > 0 && !hasFinalized && (isThrottling || isMocked) && isAsyncRequest) {
            const numericTimeout = Number(val) || 0;
            if (timeoutTimer !== null) {
              clearTimeout(timeoutTimer);
              timeoutTimer = null;
            }
            if (numericTimeout > 0) {
              const elapsed = performance.now() - trace.startTime;
              scheduleVirtualTimeout(numericTimeout - elapsed, numericTimeout);
            }
          }
        },
        get withCredentials() {
          return realXhr.withCredentials;
        },
        set withCredentials(val) {
          realXhr.withCredentials = val;
        },
        get upload() {
          return realXhr.upload;
        },

        get onreadystatechange() { return userOnReadyStateChange; },
        set onreadystatechange(fn) { userOnReadyStateChange = fn; },
        get onload() { return userOnLoad; },
        set onload(fn) { userOnLoad = fn; },
        get onloadstart() { return userOnLoadStart; },
        set onloadstart(fn) { userOnLoadStart = fn; },
        get onloadend() { return userOnLoadEnd; },
        set onloadend(fn) { userOnLoadEnd = fn; },
        get onprogress() { return userOnProgress; },
        set onprogress(fn) { userOnProgress = fn; },
        get onerror() { return userOnError; },
        set onerror(fn) { userOnError = fn; },
        get ontimeout() { return userOnTimeout; },
        set ontimeout(fn) { userOnTimeout = fn; },
        get onabort() { return userOnAbort; },
        set onabort(fn) { userOnAbort = fn; },

        open(method: string, url: string | URL, async: boolean = true, user?: string | null, password?: string | null) {
          const urlStr = typeof url === 'string' ? url : url.toString();
          clearAllXhrTimers();
          isAsyncRequest = async !== false;
          isThrottling = false;
          isMocked = false;
          isVirtualTerminal = false;
          hasFinalized = false;
          terminalEventType = 'load';
          virtualReadyState = 1;
          virtualStatus = 0;
          virtualStatusText = '';
          virtualResponse = null;
          virtualResponseText = '';
          virtualResponseXML = null;
          virtualResponseURL = '';
          const normalizedMethod = (method || 'GET').toUpperCase();
          trace = {
            id: 'req_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now(),
            method: normalizedMethod,
            url: urlStr,
            requestHeaders: {} as Record<string, string>,
            startTime: 0,
            startTimestamp: 0,
            wasThrottled: false,
            throttleDelayMs: 0,
          };
          matchingRule = isMonitoringEnabled ? findMatchingRule(urlStr, normalizedMethod) : undefined;
          if (matchingRule) {
            trace.wasThrottled = true;
            trace.throttleDelayMs = matchingRule.delayMs || 0;
          }
          return realXhr.open(method, url, async, user, password);
        },

        setRequestHeader(header: string, value: string) {
          if (trace) {
            trace.requestHeaders[header] = value;
          }
          return realXhr.setRequestHeader(header, value);
        },

        send(body?: any) {
          clearAllXhrTimers();
          hasFinalized = false;
          isVirtualTerminal = false;
          terminalEventType = 'load';

          if (trace) {
            trace.startTime = performance.now();
            trace.startTimestamp = Date.now();
            if (body) {
              if (typeof body === 'string') {
                trace.requestBody = body;
              } else if (body instanceof FormData) {
                trace.requestBody = serializeFormData(body);
              } else {
                trace.requestBody = '[XHR Payload]';
              }
            }

            if (isMonitoringEnabled) {
              emitTraceEvent(
                {
                  id: trace.id,
                  url: trace.url,
                  method: trace.method,
                  type: 'xhr',
                  startTime: trace.startTimestamp,
                  requestHeaders: { ...trace.requestHeaders },
                  requestBody: trace.requestBody ?? null,
                  wasThrottled: trace.wasThrottled,
                  throttleDelayMs: trace.throttleDelayMs,
                  isPending: true,
                },
                'API_TRACE_START'
              );
            }
          }

          const configuredTimeout = isAsyncRequest && realXhr.timeout > 0 ? realXhr.timeout : 0;

          // ── Mock Status intercept (XHR) ──
          const rawMockStatus =
            isMonitoringEnabled && matchingRule?.mockStatus && matchingRule.mockStatus > 0
              ? matchingRule.mockStatus
              : undefined;

          if (rawMockStatus && matchingRule) {
            const effectiveMockStatus = clampMockStatus(rawMockStatus);
            const activeRule = matchingRule;
            isMocked = true;
            virtualReadyState = realXhr.readyState || 1;
            const delayMs = activeRule.delayMs || 0;

            const scheduleMockResponse = () => {
              mockTimer = setTimeout(() => {
                mockTimer = null;
                if (hasFinalized) return;
                clearAllXhrTimers();
                hasFinalized = true;

                const mockBody = buildMockBody(activeRule, effectiveMockStatus);
                const parsedBody = mockBody === null
                  ? null
                  : (() => { try { return JSON.parse(mockBody); } catch { return mockBody; } })();

                // Synthesise virtual state without hitting the network
                virtualReadyState = 4;
                virtualStatus = effectiveMockStatus;
                virtualStatusText = `Chaos Mock ${effectiveMockStatus}`;
                virtualResponse = mockBody === null
                  ? (realXhr.responseType === 'json' ? null : '')
                  : (realXhr.responseType === 'json' ? parsedBody : mockBody);
                virtualResponseText = mockBody ?? '';
                virtualResponseURL = typeof trace?.url === 'string' ? trace.url : '';

                emitTraceEvent({
                  id: trace?.id ?? '',
                  url: trace?.url ?? '',
                  method: trace?.method ?? 'GET',
                  type: 'xhr',
                  startTime: trace?.startTimestamp ?? Date.now(),
                  endTime: Date.now(),
                  duration: Math.round(performance.now() - (trace?.startTime ?? 0)),
                  status: effectiveMockStatus,
                  statusText: `Chaos Mock ${effectiveMockStatus}`,
                  requestHeaders: trace?.requestHeaders ?? {},
                  requestBody: trace?.requestBody ?? null,
                  responseHeaders: { ...virtualHeaders },
                  responseBody: mockBody,
                  size: mockBody ? new Blob([mockBody]).size : 0,
                  isSlow: (activeRule.delayMs ?? 0) > 500,
                  wasThrottled: true,
                  throttleDelayMs: delayMs,
                });

                dispatchToUser(new Event('readystatechange'));
                dispatchToUser(new ProgressEvent('load'));
                dispatchToUser(new ProgressEvent('loadend'));
              }, delayMs);
            };

            // Register timeout first when timeout <= delay so timeout wins ties consistently
            if (configuredTimeout > 0 && delayMs >= configuredTimeout) {
              scheduleVirtualTimeout(configuredTimeout, configuredTimeout);
              scheduleMockResponse();
            } else {
              scheduleMockResponse();
              if (configuredTimeout > 0) {
                scheduleVirtualTimeout(configuredTimeout, configuredTimeout);
              }
            }

            // Do NOT send the real XHR at all
            return;
          }

          if (isMonitoringEnabled && matchingRule && matchingRule.delayMs > 0) {
            isThrottling = true;
            if (configuredTimeout > 0) {
              scheduleVirtualTimeout(configuredTimeout, configuredTimeout);
            }
          } else {
            isThrottling = false;
          }

          return realXhr.send(body);
        },

        abort() {
          if (hasFinalized) {
            return;
          }
          if (isMocked || isThrottling) {
            finalizeVirtualTerminal('abort', 'Request aborted', isThrottling);
            return;
          }
          return realXhr.abort();
        },

        getAllResponseHeaders() {
          if (isVirtualTerminal) {
            return '';
          }
          if (isMocked) {
            return Object.entries(virtualHeaders)
              .map(([k, v]) => `${k}: ${v}\r\n`)
              .join('');
          }
          return realXhr.getAllResponseHeaders();
        },

        getResponseHeader(header: string) {
          if (isVirtualTerminal) {
            return null;
          }
          if (isMocked) {
            return virtualHeaders[header.toLowerCase()] ?? null;
          }
          return realXhr.getResponseHeader(header);
        },

        overrideMimeType(mime: string) {
          return realXhr.overrideMimeType(mime);
        },

        addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: any) {
          userListeners.push({ type, listener, options });
        },

        removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
          const idx = userListeners.findIndex((e) => e.type === type && e.listener === listener);
          if (idx !== -1) userListeners.splice(idx, 1);
        },

        dispatchEvent(event: Event) {
          dispatchToUser(event);
          return !event.defaultPrevented;
        },
      };

      Object.setPrototypeOf(proxy, RealXMLHttpRequest.prototype);
      return proxy;
    }

    const ProxiedXMLHttpRequest = function (this: any) {
      return createProxiedXHR();
    } as any;

    ProxiedXMLHttpRequest.prototype = RealXMLHttpRequest.prototype;
    Object.assign(ProxiedXMLHttpRequest, RealXMLHttpRequest);

    window.XMLHttpRequest = ProxiedXMLHttpRequest;
  },
});
