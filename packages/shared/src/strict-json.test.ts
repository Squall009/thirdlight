import { describe, expect, it } from 'vitest';
import { JSON_DEPTH_LIMIT, parseStrictJsonText } from './strict-json';

const fail = (text: string, options = {}) => {
  const r = parseStrictJsonText(text, options);
  if (r.ok) throw new Error(`parsed: ${text}`);
  return r;
};

describe('parseStrictJsonText', () => {
  it('reads RFC 8259 JSON and refuses what JSON.parse refuses', () => {
    expect(parseStrictJsonText('{"a":[1,-0.5e2,true,null,"\\u00e9\\uD83D\\uDE00"]}')).toEqual({ ok: true, value: { a: [1, -50, true, null, 'é😀'] } });
    for (const t of ['', '[1,]', '{"a":1,}', '01', '1.', 'NaN', '"\\x"', '"a\nb"', '1 2', ' 1']) {
      expect(() => JSON.parse(t)).toThrow();
      expect(fail(t).kind).toBe('syntax');
    }
  });

  it('reports the first repeated name in source order, or after the whole syntax with after-syntax', () => {
    expect(fail('{"a":{"b/~":1,"b/~":2}}')).toMatchObject({ kind: 'duplicate', pointer: '/a/b~1~0', name: 'b/~' });
    expect(fail('{"a":1,"a":2,]').kind).toBe('duplicate');
    expect(fail('{"a":1,"a":2,]', { duplicates: 'after-syntax' })).toMatchObject({ kind: 'syntax', pos: 13 });
    expect(parseStrictJsonText('{"a":1,"a":2}', { duplicates: false })).toEqual({ ok: true, value: { a: 2 } });
  });

  it('refuses a text nested past the limit instead of ending the process that reads it', () => {
    const lists = (n: number): string => '['.repeat(n) + ']'.repeat(n);
    const objects = (n: number): string => '{"a":'.repeat(n) + '0' + '}'.repeat(n);
    expect(parseStrictJsonText(lists(JSON_DEPTH_LIMIT)).ok).toBe(true);
    // Side by side is not deep.
    expect(parseStrictJsonText(`[${Array(JSON_DEPTH_LIMIT * 4).fill('[]').join(',')}]`).ok).toBe(true);
    for (const text of [lists(JSON_DEPTH_LIMIT + 1), lists(200_000), objects(200_000), '['.repeat(200_000)]) {
      expect(fail(text)).toMatchObject({ kind: 'syntax', message: `nested more than ${JSON_DEPTH_LIMIT} levels deep` });
    }
    expect(fail(lists(JSON_DEPTH_LIMIT + 1)).kind === 'syntax' && fail(lists(JSON_DEPTH_LIMIT + 1))).toMatchObject({ pos: JSON_DEPTH_LIMIT });
  });

  it('keeps each caller rule apart: overflow, raw control characters, lone surrogates, null prototypes', () => {
    expect(parseStrictJsonText('1e400')).toEqual({ ok: true, value: Infinity });
    expect(fail('1e400', { finiteNumbers: true }).message).toBe('number out of the finite range');
    expect(parseStrictJsonText('"a\tb"', { rawControlChars: true })).toEqual({ ok: true, value: 'a\tb' });
    expect(parseStrictJsonText('"\\uD800"')).toEqual({ ok: true, value: '\uD800' });
    expect(fail('"\\uD800"', { rejectLoneSurrogates: true }).kind).toBe('syntax');
    const r = parseStrictJsonText('{"__proto__":{"x":1}}', { nullPrototype: true });
    expect(r.ok && Object.getPrototypeOf(r.value)).toBe(null);
    expect(r.ok && Object.keys(r.value as object)).toEqual(['__proto__']);
  });
});
