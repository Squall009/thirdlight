/**
 * Content keys of compiled regions and of caches below a layer: a digest of
 * everything a region's compile reads, never a revision counter (two merged
 * branches would both claim to be current). Two stacks that read the same
 * bytes have the same key, whatever order or process wrote them.
 *
 * A key is the SHA-256 of a canonical text of: the evaluator's version; each
 * layer's entry under the region (kind, settings, order, on, and whether its
 * mask is on) in stack order; the digests of the source files the region
 * reads (its own and its neighbours' within reach), sorted; the resources
 * and images read; the media records in reach.
 *
 * Keys are kept in a small file per world (`compiled.json`) and per cached
 * layer (`keys.json`), both `{ "format": 1, "regions": { name: key } }`,
 * names sorted, two-space JSON with a closing newline.
 */
import { sha256HexOfText } from '@thirdlight/shared';
import { LAYER_EVALUATOR_VERSION, type LayerKind } from './layer-format';

/** A layer as its key reads it. */
export interface KeyedLayer {
  readonly id: number;
  readonly kind: LayerKind;
  readonly on: boolean;
  /** Whether its mask is on (false: none, or off). */
  readonly mask: boolean;
  readonly settings: unknown;
}

/** A source file a compile reads: its layer, its name in the layer's folder, and its bytes' digest (null: absent, the layer passes there). */
export interface KeyedSource {
  readonly layer: number;
  readonly file: string;
  readonly digest: string | null;
}

/** A resource or record a compile reads, by id and digest. */
export interface KeyedInput {
  readonly id: string;
  readonly digest: string;
}

export interface LayerKeyInput {
  /** The layers the compile folds, bottom to top. */
  readonly layers: readonly KeyedLayer[];
  readonly sources: readonly KeyedSource[];
  readonly resources?: readonly KeyedInput[];
  readonly media?: readonly KeyedInput[];
}

/** JSON with object keys sorted at every depth: one text for one value. */
function canonicalText(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalText).join(',')}]`;
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalText(o[k])}`)
      .join(',')}}`;
  }
  if (typeof v === 'number' && !Number.isFinite(v)) throw new RangeError('a key reads finite numbers only');
  return JSON.stringify(v);
}

const byId = (a: KeyedInput, b: KeyedInput): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A region's (or a cache's) content key: 64 hex digits. */
export function layerContentKey(input: LayerKeyInput): string {
  const sources = [...input.sources].sort((a, b) => a.layer - b.layer || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  for (let i = 1; i < sources.length; i++) if (sources[i - 1]!.layer === sources[i]!.layer && sources[i - 1]!.file === sources[i]!.file) throw new RangeError(`source ${sources[i]!.file} of layer ${sources[i]!.layer} given twice`);
  const text = canonicalText({
    evaluator: LAYER_EVALUATOR_VERSION,
    layers: input.layers.map((l, order) => ({ order, id: l.id, kind: l.kind, on: l.on, mask: l.mask, settings: l.settings })),
    sources: sources.map((s) => [s.layer, s.file, s.digest]),
    resources: [...(input.resources ?? [])].sort(byId).map((r) => [r.id, r.digest]),
    media: [...(input.media ?? [])].sort(byId).map((r) => [r.id, r.digest]),
  });
  return sha256HexOfText(text);
}

/** The format of a key file. */
export const LAYER_KEYS_FORMAT = 1;

const KEY_RE = /^[0-9a-f]{64}$/;
const NAME_RE = /^[a-z0-9_.-]{1,64}$/;

/** A key file's map (region file name → key), refusing anything but its exact form. */
export function parseLayerKeys(value: unknown, what: string): Map<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new RangeError(`${what}: an object`);
  const o = value as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== 'format,regions') throw new RangeError(`${what}: fields ${Object.keys(o).sort().join(',')} (format, regions)`);
  if (o.format !== LAYER_KEYS_FORMAT) throw new RangeError(`${what}: unknown format ${String(o.format)}`);
  const r = o.regions;
  if (typeof r !== 'object' || r === null || Array.isArray(r)) throw new RangeError(`${what}: regions is an object of region file names`);
  const out = new Map<string, string>();
  let prev = '';
  for (const [name, key] of Object.entries(r as Record<string, unknown>)) {
    if (!NAME_RE.test(name) || name <= prev) throw new RangeError(`${what}: region names sorted, each once (${name})`);
    if (typeof key !== 'string' || !KEY_RE.test(key)) throw new RangeError(`${what}: ${name}'s key is 64 hex digits`);
    out.set(name, key);
    prev = name;
  }
  return out;
}

/** A key file's bytes (names sorted). */
export function layerKeysBytes(keys: ReadonlyMap<string, string>): Uint8Array {
  const regions: Record<string, string> = {};
  for (const name of [...keys.keys()].sort()) {
    const key = keys.get(name)!;
    if (!NAME_RE.test(name) || !KEY_RE.test(key)) throw new RangeError(`not a key entry: ${name} ${key}`);
    regions[name] = key;
  }
  return new TextEncoder().encode(`${JSON.stringify({ format: LAYER_KEYS_FORMAT, regions }, null, 2)}\n`);
}
