/** What a heap snapshot's text is counted as: what scripts made, the code beside it, and the kinds. */
import { describe, expect, it } from 'vitest';

import { readHeapPicture } from './heap-picture';

const TYPES = ['hidden', 'array', 'string', 'object', 'code', 'closure', 'regexp', 'number', 'native', 'synthetic', 'concatenated string', 'sliced string', 'symbol', 'bigint', 'object shape'];

/** A snapshot as V8 writes it, of nodes given as type, name, bytes; its edges hold brackets' worth of numbers. */
function snapshot(nodes: readonly (readonly [string, string, number])[]): string {
  const strings = [...new Set(nodes.map(([, name]) => name))];
  const meta = { node_fields: ['type', 'name', 'id', 'self_size', 'edge_count', 'detachedness'], node_types: [TYPES, 'string', 'number', 'number', 'number', 'number'], edge_fields: ['type', 'name_or_index', 'to_node'], edge_types: [['context', 'element'], 'string_or_number', 'node'] };
  const flat = nodes.flatMap(([type, name, bytes], i) => [TYPES.indexOf(type), strings.indexOf(name), i * 2 + 1, bytes, 1, 0]);
  return `{"snapshot":${JSON.stringify({ meta, node_count: nodes.length })},\n"nodes":[${flat.join(',')}],\n"edges":[1,0,6\n,1,1,12],\n"trace_function_infos":[],\n"strings":${JSON.stringify(strings)}}`;
}

describe('the picture of a heap', () => {
  const text = snapshot([
    ['synthetic', '(GC roots)', 0],
    ['object', 'Mesh', 100],
    ['object', 'Mesh', 120],
    ['closure', '', 32],
    ['closure', 'step', 32],
    ['string', 'a text with ] and "edges":[ in it', 40],
    ['concatenated string', '(concatenated string)', 20],
    ['number', 'heap number', 12],
    ['array', '(object elements)', 64],
    ['object shape', 'system / Map', 40],
    ['code', 'system / InstructionStream', 5000],
    ['native', 'system / WeakArrayList', 70],
    ['native', 'system / JSArrayBufferData', 90_000],
    ['native', 'system / PropertyArray', 24],
    ['native', 'PerformanceMark', 136],
    ['native', '<canvas id="game" width="320">', 700],
    ['native', '<canvas id="game" width="640">', 700],
  ]);

  it('counts what scripts made apart from the compiled code, the buffers and the browser\'s own objects', () => {
    const p = readHeapPicture([text])!;
    expect(p.made).toBe(100 + 120 + 32 + 32 + 40 + 20 + 12 + 64 + 40 + 24);
    expect(p.code).toBe(5000 + 70);
  });

  it('tells the kinds, texts as one, functions by name, elements by their tag', () => {
    const { kinds } = readHeapPicture([text])!;
    expect(Object.fromEntries(kinds)).toEqual({
      Mesh: { n: 2, bytes: 220 },
      'function (anonymous)': { n: 1, bytes: 32 },
      'function step': { n: 1, bytes: 32 },
      '(text)': { n: 2, bytes: 60 },
      '(number)': { n: 1, bytes: 12 },
      '(object elements)': { n: 1, bytes: 64 },
      'system / Map': { n: 1, bytes: 40 },
      'system / PropertyArray': { n: 1, bytes: 24 },
      PerformanceMark: { n: 1, bytes: 136 },
      '<canvas>': { n: 2, bytes: 1400 },
    });
  });

  it('reads the same from chunks cut anywhere', () => {
    const chunks = Array.from({ length: Math.ceil(text.length / 97) }, (_, i) => text.slice(i * 97, (i + 1) * 97));
    expect(readHeapPicture(chunks)).toEqual(readHeapPicture([text]));
  });
});
