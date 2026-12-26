/**
 * What a JavaScript heap holds, counted from V8's own snapshot of it (`HeapProfiler.takeHeapSnapshot`): what scripts
 * made, apart from the code V8 compiled. The heap's size as one number hides a slow leak: V8 turns what runs often into
 * faster and longer code for as long as a game finds it new things to run often, more than a megabyte over some laps,
 * and throws the code of the start away in one step.
 */

/** The parts of a snapshot read here (V8's format: `nodes` is flat, `node_fields` names the places of one node). */
interface HeapSnapshot {
  readonly snapshot: { readonly meta: { readonly node_fields: readonly string[]; readonly node_types: readonly [readonly string[], ...unknown[]] } };
  readonly nodes: readonly number[];
  readonly strings: readonly string[];
}

export interface HeapPicture {
  /** Bytes of what scripts made and still hold: objects, arrays, texts, functions. */
  readonly made: number;
  /** Bytes of compiled code and of what V8 notes beside it. */
  readonly code: number;
  /** What was made, and the browser's own objects, by kind: an object's class, `function <name>`, `(text)`, `<element>`. */
  readonly kinds: ReadonlyMap<string, { readonly n: number; readonly bytes: number }>;
}

/** V8's own helpers are named so among the browser's objects. */
const V8_OWN = 'system / ';
/** The memory behind array buffers: read apart, from the heap's usage. */
const BUFFERS = 'system / JSArrayBufferData';
/** V8's notes of which code relies on which class: they grow with the code. */
const CODE_NOTES = 'system / WeakArrayList';

const kindOf = (type: string, name: string): string => {
  if (type.endsWith('string')) return '(text)';
  if (type === 'number' || type === 'regexp' || type === 'bigint' || type === 'symbol') return `(${type})`;
  if (type === 'closure') return `function ${name === '' ? '(anonymous)' : name}`;
  // An element's name is its whole tag, which changes with its attributes.
  if (name.startsWith('<')) return `${/^<[^\s>]+/.exec(name)![0]}>`;
  return name === '' ? `(${type})` : name;
};

/**
 * A snapshot's text read. Its edges (what holds what), more than half of it, are left out before it is parsed; null
 * where even so it is longer than a text can be (V8 stops at half a gigabyte).
 */
export function readHeapPicture(chunks: readonly string[]): HeapPicture | null {
  let text: string;
  try {
    text = chunks.join('');
  } catch {
    return null;
  }
  const from = text.indexOf('"edges":[');
  const s = JSON.parse(from < 0 ? text : `${text.slice(0, from)}"edges":[${text.slice(text.indexOf(']', from))}`) as HeapSnapshot;
  const fields = s.snapshot.meta.node_fields;
  const types = s.snapshot.meta.node_types[0];
  const [type, name, size] = [fields.indexOf('type'), fields.indexOf('name'), fields.indexOf('self_size')];
  let made = 0;
  let code = 0;
  const kinds = new Map<string, { n: number; bytes: number }>();
  for (let i = 0; i < s.nodes.length; i += fields.length) {
    const t = types[s.nodes[i + type]!]!;
    const n = s.strings[s.nodes[i + name]!]!;
    const bytes = s.nodes[i + size]!;
    if (t === 'code' || (t === 'native' && n === CODE_NOTES)) {
      code += bytes;
      continue;
    }
    if (t === 'synthetic' || n === BUFFERS) continue;
    if (t !== 'native' || n.startsWith(V8_OWN)) made += bytes;
    const kind = kindOf(t, n);
    const row = kinds.get(kind);
    if (row === undefined) kinds.set(kind, { n: 1, bytes });
    else {
      row.n += 1;
      row.bytes += bytes;
    }
  }
  return { made, code, kinds };
}
