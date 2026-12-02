import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SANITIZER_CONFIG,
  MASKED_PLACEHOLDER,
  URL_MASKED_PLACEHOLDER,
  sanitizeBody,
  sanitizeCapturedRequest,
  sanitizeHeaders,
  sanitizeQueryParams,
  sanitizeUrl,
} from '../utils/sanitizer';
import { CapturedRequest } from '../utils/types';

const SAMPLE_JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

describe('sanitizer utilities', () => {
  it('masks sensitive headers while keeping auth schemes and safe headers intact', () => {
    const result = sanitizeHeaders({
      Authorization: `Bearer ${SAMPLE_JWT}`,
      'Proxy-Authorization': 'Basic dXNlcjpwYXNz',
      Cookie: 'session=abc',
      'X-API-Key': 'key-123',
      'X-Trace-Token': SAMPLE_JWT,
      'Content-Type': 'application/json',
    });

    expect(result.Authorization).toBe(`Bearer ${MASKED_PLACEHOLDER}`);
    expect(result['Proxy-Authorization']).toBe(`Basic ${MASKED_PLACEHOLDER}`);
    expect(result.Cookie).toBe(MASKED_PLACEHOLDER);
    expect(result['X-API-Key']).toBe(MASKED_PLACEHOLDER);
    expect(result['X-Trace-Token']).toBe(MASKED_PLACEHOLDER);
    expect(result['Content-Type']).toBe('application/json');
  });

  it('respects SanitizerConfig toggles for non-custom headers', () => {
    const result = sanitizeHeaders(
      {
        Authorization: 'Bearer abc',
        Cookie: 'sid=1',
        'X-API-Key': 'key-1',
        'X-Custom-Field': 'ok',
      },
      {
        maskAuthorization: false,
        maskCookies: false,
        maskApiKeys: false,
        customMaskKeys: [],
      }
    );

    expect(result.Authorization).toBe('Bearer abc');
    expect(result.Cookie).toBe('sid=1');
    expect(result['X-API-Key']).toBe('key-1');
    expect(result['X-Custom-Field']).toBe('ok');
  });

  it('masks sensitive query parameter tuples and URL strings', () => {
    const tuples = sanitizeQueryParams([
      ['page', '2'],
      ['api_key', 'secret-key'],
      ['jwt_payload', SAMPLE_JWT],
    ]);

    expect(tuples).toEqual([
      ['page', '2'],
      ['api_key', MASKED_PLACEHOLDER],
      ['jwt_payload', MASKED_PLACEHOLDER],
    ]);

    const maskedUrl = sanitizeUrl(
      `https://api.example.com/items?page=2&token=secret123&claim=${SAMPLE_JWT}#top`
    );
    expect(maskedUrl).toBe(
      `https://api.example.com/items?page=2&token=${URL_MASKED_PLACEHOLDER}&claim=${URL_MASKED_PLACEHOLDER}#top`
    );

    const safeUrl = 'https://api.example.com/items?page=2&sort=asc';
    expect(sanitizeUrl(safeUrl)).toBe(safeUrl);
  });

  it('masks relative and protocol-relative URLs cleanly', () => {
    expect(sanitizeUrl('/api/login?user=alice&password=123')).toBe(
      `/api/login?user=alice&password=${URL_MASKED_PLACEHOLDER}`
    );
    expect(sanitizeUrl('//cdn.example.com/file?access_token=abc')).toBe(
      `//cdn.example.com/file?access_token=${URL_MASKED_PLACEHOLDER}`
    );
  });

  it('masks JSON secrets, raw JWT strings, and form-urlencoded bodies', () => {
    const maskedJson = sanitizeBody(
      JSON.stringify({
        user: { name: 'Alice', password: 'hunter2', nested: [{ refresh_token: 'rt-1' }] },
        jwt: SAMPLE_JWT,
      })
    );
    expect(maskedJson).toBeTruthy();
    const parsed = JSON.parse(maskedJson!);
    expect(parsed.user.name).toBe('Alice');
    expect(parsed.user.password).toBe(MASKED_PLACEHOLDER);
    expect(parsed.user.nested[0].refresh_token).toBe(MASKED_PLACEHOLDER);
    expect(parsed.jwt).toBe(MASKED_PLACEHOLDER);

    expect(sanitizeBody(SAMPLE_JWT)).toBe(MASKED_PLACEHOLDER);

    expect(sanitizeBody('user=alice&password=secret&token=tok123')).toBe(
      `user=alice&password=${URL_MASKED_PLACEHOLDER}&token=${URL_MASKED_PLACEHOLDER}`
    );

    const plainText = 'Hello world status ok';
    expect(sanitizeBody(plainText)).toBe(plainText);
  });

  it('sanitizes full CapturedRequest copies without mutating the source', () => {
    const source: CapturedRequest = {
      id: 'req-1',
      url: 'https://api.example.com/auth?api_key=live-key&env=prod',
      method: 'POST',
      type: 'fetch',
      startTime: 1700000000000,
      requestHeaders: { Authorization: 'Bearer tok-1', Accept: 'application/json' },
      requestBody: JSON.stringify({ password: 'secret', username: 'alice' }),
      responseHeaders: { 'Set-Cookie': 'sid=xyz', 'content-type': 'application/json' },
      responseBody: JSON.stringify({ access_token: 'tok-out', ok: true }),
      status: 200,
    };

    const sanitized = sanitizeCapturedRequest(source, DEFAULT_SANITIZER_CONFIG);
    expect(sanitized.url).toBe(`https://api.example.com/auth?api_key=${URL_MASKED_PLACEHOLDER}&env=prod`);
    expect(sanitized.requestHeaders.Authorization).toBe(`Bearer ${MASKED_PLACEHOLDER}`);
    expect(sanitized.responseHeaders?.['Set-Cookie']).toBe(MASKED_PLACEHOLDER);
    expect(JSON.parse(sanitized.requestBody!).password).toBe(MASKED_PLACEHOLDER);
    expect(JSON.parse(sanitized.responseBody!).access_token).toBe(MASKED_PLACEHOLDER);

    // Original object must stay unmutated
    expect(source.url).toContain('live-key');
    expect(source.requestHeaders.Authorization).toBe('Bearer tok-1');
  });
});
