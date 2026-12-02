import { describe, expect, it } from 'vitest';
import { exportRequestsAsJson, requestToCurl } from '../utils/curl';
import { requestsToHar } from '../utils/har';
import {
  MASKED_PLACEHOLDER,
  URL_MASKED_PLACEHOLDER,
  sanitizeCapturedRequest,
} from '../utils/sanitizer';
import { CapturedRequest } from '../utils/types';

describe('cURL and HAR export utilities', () => {
  it('formats GET requests without -X and ignores body', () => {
    const req: CapturedRequest = {
      id: '1',
      url: 'https://api.example.com/users?page=1',
      method: 'GET',
      type: 'fetch',
      startTime: 1700000000000,
      requestHeaders: { Accept: 'application/json' },
      requestBody: 'ignored-body',
    };

    const curl = requestToCurl(req);
    expect(curl).toContain('curl');
    expect(curl).not.toContain('-X GET');
    expect(curl).toContain('"https://api.example.com/users?page=1"');
    expect(curl).toContain('-H "Accept: application/json"');
    expect(curl).not.toContain('--data-raw');
  });

  it('escapes quotes properly for POST requests with JSON bodies', () => {
    const req: CapturedRequest = {
      id: '2',
      url: 'https://api.example.com/posts',
      method: 'POST',
      type: 'xhr',
      startTime: 1700000000000,
      requestHeaders: {
        'Content-Type': 'application/json',
        'X-Note': 'say "hi"',
      },
      requestBody: JSON.stringify({ msg: "it's ok" }),
    };

    const curl = requestToCurl(req);
    expect(curl).toContain('-X POST');
    expect(curl).toContain('-H "X-Note: say \\"hi\\""');
    expect(curl).toContain(`--data-raw '{"msg":"it'\\''s ok"}'`);
  });

  it('builds valid HAR 1.2 log with queryString, postData, and response content', () => {
    const req: CapturedRequest = {
      id: '3',
      url: 'https://api.example.com/orders?status=open&page=2',
      method: 'POST',
      type: 'fetch',
      startTime: 1700000000000,
      duration: 145,
      status: 201,
      statusText: 'Created',
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: '{"item":"book"}',
      responseHeaders: { 'content-type': 'application/json' },
      responseBody: '{"id":99}',
      size: 9,
    };

    const har = requestsToHar([req]);
    expect(har.log.version).toBe('1.2');
    expect(har.log.entries).toHaveLength(1);

    const entry = har.log.entries[0];
    expect(entry.time).toBe(145);
    expect(entry.request.method).toBe('POST');
    expect(entry.request.queryString).toEqual([
      { name: 'status', value: 'open' },
      { name: 'page', value: '2' },
    ]);
    expect(entry.request.postData).toEqual({
      mimeType: 'application/json',
      text: '{"item":"book"}',
    });
    expect(entry.response.status).toBe(201);
    expect(entry.response.content.text).toBe('{"id":99}');
  });

  it('sanitizes HAR, JSON, and cURL exports when paired with sanitizeCapturedRequest', () => {
    const sensitiveReq: CapturedRequest = {
      id: '4',
      url: 'https://api.example.com/login?token=top-secret&mode=fast',
      method: 'POST',
      type: 'fetch',
      startTime: 1700000000000,
      requestHeaders: { Authorization: 'Bearer secret-jwt' },
      requestBody: JSON.stringify({ password: 'secret-password' }),
      responseHeaders: { 'Set-Cookie': 'auth=cookieval' },
      responseBody: JSON.stringify({ api_key: 'live-key' }),
      status: 200,
    };

    const sanitized = sanitizeCapturedRequest(sensitiveReq);
    const har = requestsToHar([sanitized]);
    const jsonExport = exportRequestsAsJson([sanitized]);
    const curl = requestToCurl(sanitized);

    expect(har.log.entries[0].request.url).toContain(`token=${URL_MASKED_PLACEHOLDER}`);
    expect(har.log.entries[0].request.queryString).toContainEqual({
      name: 'token',
      value: URL_MASKED_PLACEHOLDER,
    });
    expect(jsonExport).not.toContain('top-secret');
    expect(jsonExport).not.toContain('secret-password');
    expect(jsonExport).not.toContain('live-key');
    expect(jsonExport).toContain(MASKED_PLACEHOLDER);
    expect(curl).toContain(`token=${URL_MASKED_PLACEHOLDER}`);
    expect(curl).toContain(`Bearer ${MASKED_PLACEHOLDER}`);
  });
});
