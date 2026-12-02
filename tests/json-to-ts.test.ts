import { describe, expect, it } from 'vitest';
import { jsonToTypeScript } from '../utils/json-to-ts';

describe('jsonToTypeScript', () => {
  it('returns clear comment on malformed JSON strings', () => {
    const out = jsonToTypeScript('{ bad json', 'Broken');
    expect(out).toContain('// Failed to parse JSON:');
  });

  it('handles null, scalar primitives, empty object, and empty array', () => {
    expect(jsonToTypeScript('null', 'EmptyVal')).toBe('export type EmptyVal = null;');
    expect(jsonToTypeScript('"hello"', 'Greeting')).toBe('export type Greeting = string;');
    expect(jsonToTypeScript('42', 'Count')).toBe('export type Count = number;');
    expect(jsonToTypeScript('{}', 'EmptyObj')).toContain('[key: string]: any;');
    expect(jsonToTypeScript('[]', 'EmptyArr')).toBe('export type EmptyArr = any[];');
  });

  it('merges all array items for optional properties, unions, nullability, and inner arrays', () => {
    const sample = [
      {
        id: 1,
        profile: { handle: 'alice' },
        tags: [],
      },
      {
        id: '2',
        email: 'bob@example.com',
        profile: null,
        tags: ['pro'],
      },
    ];

    const ts = jsonToTypeScript(sample, 'ApiResponse');
    expect(ts).toContain('export interface ApiResponseItem_Profile {\n  handle: string;\n}');
    expect(ts).toContain('id: number | string;');
    expect(ts).toContain('profile: ApiResponseItem_Profile | null;');
    expect(ts).toContain('tags: string[];');
    expect(ts).toContain('email?: string;');
    expect(ts).toContain('export type ApiResponse = ApiResponseItem[];');
  });

  it('merges nested arrays of objects inside properties', () => {
    const payload = {
      items: [
        { id: 1, title: 'First' },
        { id: 2, notes: 'Optional note' },
      ],
    };

    const ts = jsonToTypeScript(payload, 'Order');
    expect(ts).toContain('export interface Order {\n  items: Order_Items[];\n}');
    expect(ts).toContain('id: number;');
    expect(ts).toContain('title?: string;');
    expect(ts).toContain('notes?: string;');
  });

  it('disambiguates colliding nested interface names cleanly without dropping fields', () => {
    const payload = {
      'user-meta': { score: 10 },
      userMeta: { role: 'admin', verified: true },
    };

    const ts = jsonToTypeScript(payload, 'Root');
    expect(ts).toContain('"user-meta": Root_UserMeta;');
    expect(ts).toContain('userMeta: Root_UserMeta2;');
    expect(ts).toContain('export interface Root_UserMeta {\n  score: number;\n}');
    expect(ts).toContain('export interface Root_UserMeta2 {\n  role: string;\n  verified: boolean;\n}');
  });

  it('sanitizes digit-leading root names and mixed primitive arrays cleanly', () => {
    const ts = jsonToTypeScript([1, 'two', true], '123Response');
    expect(ts).toBe('export type T123Response = (number | string | boolean)[];');
  });
});
