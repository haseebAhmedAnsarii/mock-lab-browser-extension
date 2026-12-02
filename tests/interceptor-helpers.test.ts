import { describe, expect, it } from 'vitest';
import {
  MAX_CAPTURED_BODY_BYTES,
  MAX_CLONE_RESPONSE_BYTES,
  MOCK_RESPONSE_HEADERS,
  classifySkippedBody,
  createMockPayload,
  doesUrlMatchRule,
  extractFetchHeaders,
  extractSyncBody,
  findMatchingRule,
  formatByteSize,
  parseContentLength,
  readBoundedTextStream,
  readClonedRequestBody,
  truncateCapturedText,
} from '../utils/interceptor-helpers';
import { LatencyRule } from '../utils/types';

function textStream(chunks: string[], delayMs = 0): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('interceptor helpers', () => {
  it('matches rules by substring and wildcards while respecting enabled state and HTTP method priority', () => {
    const allRule: LatencyRule = {
      id: 'all-users',
      name: 'All Users',
      method: 'ALL',
      urlPattern: '*users*',
      delayMs: 200,
      enabled: true,
    };
    const postRule: LatencyRule = {
      id: 'post-users',
      name: 'Post Users',
      method: 'POST',
      urlPattern: '*/users?*',
      delayMs: 500,
      mockStatus: 201,
      enabled: true,
    };
    const disabledRule: LatencyRule = {
      id: 'disabled',
      name: 'Disabled',
      urlPattern: '*users*',
      delayMs: 900,
      enabled: false,
    };

    expect(doesUrlMatchRule('https://api.example.com/v1/users/42', disabledRule)).toBe(false);
    expect(doesUrlMatchRule('https://api.example.com/v1/USERS/1', allRule)).toBe(true);
    expect(doesUrlMatchRule('https://api.example.com/users?1', postRule)).toBe(true);

    // Explicit POST rule wins over earlier 'ALL' fallback rule
    const matchedPost = findMatchingRule(
      [disabledRule, allRule, postRule],
      'https://api.example.com/users?a=1',
      'post'
    );
    expect(matchedPost?.id).toBe('post-users');

    const matchedGet = findMatchingRule(
      [allRule, postRule],
      'https://api.example.com/users?a=1',
      'GET'
    );
    expect(matchedGet?.id).toBe('all-users');
  });

  it('builds mock payloads cleanly with clamped status codes and null-body rules', () => {
    const rule: LatencyRule = {
      id: 'r1',
      name: 'MockRule',
      urlPattern: '*test*',
      delayMs: 100,
      enabled: true,
    };

    const low = createMockPayload(rule, 100);
    expect(low.status).toBe(200);
    expect(low.headers).toEqual(MOCK_RESPONSE_HEADERS);
    expect(JSON.parse(low.body!).rule).toBe('MockRule');

    const high = createMockPayload(rule, 999);
    expect(high.status).toBe(599);

    const noContent = createMockPayload({ ...rule, mockBody: '{"ignored":true}' }, 204);
    expect(noContent.body).toBeNull();
    expect(noContent.size).toBe(0);

    const custom = createMockPayload({ ...rule, mockBody: '{"ok":true}' }, 200);
    expect(custom.body).toBe('{"ok":true}');
    expect(custom.size).toBe(11);
  });

  it('classifies live streams, binaries, and oversized Content-Length responses accurately', () => {
    expect(classifySkippedBody('text/event-stream; charset=utf-8', null)).toBe(
      '[Live Stream Skipped (text/event-stream)]'
    );
    expect(classifySkippedBody('image/png', 1024)).toBe('[Binary Response Skipped (image/png)]');
    expect(classifySkippedBody('application/pdf', 2048)).toBe(
      '[Binary Response Skipped (application/pdf)]'
    );
    // SVG is text-based XML and allowed through with bounded capture
    expect(classifySkippedBody('image/svg+xml', 500)).toBeNull();
    expect(classifySkippedBody('application/json', 500)).toBeNull();
    expect(classifySkippedBody('application/json', MAX_CLONE_RESPONSE_BYTES + 1)).toContain(
      '[Large Response Skipped'
    );

    expect(parseContentLength('4096')).toBe(4096);
    expect(parseContentLength('-1')).toBeNull();
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KB');
  });

  it('extracts headers and sync payloads across Fetch input formats', () => {
    expect(extractFetchHeaders(new Headers({ 'X-One': '1', 'Content-Type': 'text/plain' }))).toEqual({
      'content-type': 'text/plain',
      'x-one': '1',
    });
    expect(extractFetchHeaders([['X-Arr', 'a']])).toEqual({ 'X-Arr': 'a' });
    expect(extractFetchHeaders({ 'X-Obj': 'o' })).toEqual({ 'X-Obj': 'o' });

    expect(extractSyncBody('hello')).toBe('hello');
    expect(extractSyncBody(new URLSearchParams({ a: '1', b: '2' }))).toBe('a=1&b=2');

    const fd = new FormData();
    fd.append('field', 'value');
    expect(extractSyncBody(fd)).toBe('{"field":"value"}');
  });

  it('truncates oversized strings without breaking multi-byte characters', () => {
    const small = 'hello world';
    expect(truncateCapturedText(small, 100)).toBe(small);

    const big = '😀'.repeat(100); // 400 UTF-8 bytes, 200 UTF-16 code units
    const truncated = truncateCapturedText(big, 50, 400);
    expect(truncated).toContain('...[Truncated at 50 B of 400 B]');
    expect(truncated.startsWith('😀')).toBe(true);
    expect(truncated.includes('\uFFFD')).toBe(false);
  });

  it('caps and times out ReadableStream reads cleanly', async () => {
    const full = await readBoundedTextStream(textStream(['hello ', 'world']), 1024, 500);
    expect(full).toEqual({
      text: 'hello world',
      bytesRead: 11,
      truncated: false,
      timedOut: false,
    });

    const capped = await readBoundedTextStream(textStream(['aaaa', 'bbbb', 'cccc']), 6, 500);
    expect(capped.text).toBe('aaaabb');
    expect(capped.bytesRead).toBe(6);
    expect(capped.truncated).toBe(true);
    expect(capped.timedOut).toBe(false);

    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('partial'));
        // Never close to test timeout cancellation
      },
    });
    const timedOutRes = await readBoundedTextStream(stalled, MAX_CAPTURED_BODY_BYTES, 40);
    expect(timedOutRes.timedOut).toBe(true);
    expect(timedOutRes.text).toBe('partial');
  });

  it('reads cloned Request payloads without consuming the original Request body', async () => {
    const req = new Request('https://api.example.com/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Mock Lab' }),
    });

    const captured = await readClonedRequestBody(req.clone(), {
      'content-type': 'application/json',
    });
    expect(captured).toBe('{"title":"Mock Lab"}');
    // Original Request stream must remain unconsumed for real fetch()
    expect(req.bodyUsed).toBe(false);

    const binaryReq = new Request('https://api.example.com/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    const binaryCaptured = await readClonedRequestBody(binaryReq.clone(), {
      'content-type': 'application/octet-stream',
    });
    expect(binaryCaptured).toBe('[Binary/Stream Body]');
  });
});
