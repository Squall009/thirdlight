/**
 * The other part of the stand-in for Thirdlight Studio (`studio-stand-in.ts`):
 * its catalogue, its saved recipes, and what it makes by one. Two sorts of
 * asset that can be checked by hand: a blade, a quad as wide as it is long
 * whose origin is its grip, and a pack of stones, a quad each, the same ones
 * whatever the seed.
 */
import { glbBytes } from '@thirdlight/shared';
import { sha256HexNative } from '@thirdlight/workspace/import-files';

import { memoryZipSink, storedPayload, ZipWriter } from './zip-write';

export interface StandInRecipe {
  readonly name: string;
  readonly kind: string;
  readonly seed: number;
  readonly settings: Readonly<Record<string, number>>;
  readonly materials: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export interface StandInRecipes {
  /** What is saved, by name: each version's recipe, the first one first. */
  readonly saved: Map<string, StandInRecipe[]>;
  /** What a saved one is delivered as where that is more than the model its recipe makes, by its name. */
  readonly delivered: Map<string, Readonly<Record<string, Uint8Array>>>;
  /** The small pictures there are of saved ones. */
  readonly pictures: Map<string, Uint8Array>;
  /** The game a saved one is filed under (left out: none). */
  readonly filed: Map<string, string>;
  /** What the next export's report says went wrong. */
  warnings: readonly string[];
  /** Set: exports arrive cut off. */
  cutOff: boolean;
  /** The files an export by a recipe has for the game. */
  filesOf(recipe: StandInRecipe): Record<string, Uint8Array>;
  handle(method: string, parts: readonly string[], text: string): { status: number; body: unknown };
}

const setting = (id: string, label: string, min: number, max: number, start: number, step: number, more: object = {}): object => ({ id, label, group: 'Shape', min, max, start, step, unit: 'm', main: true, choices: [], ...more });
const SORTS = [
  {
    id: 'blade', label: 'Blade', family: 'weapons',
    settings: [setting('length', 'Length', 0.2, 2, 1, 0.05), setting('edge', 'Edge', 0, 1, 0, 1, { unit: '', main: false, choices: ['Straight', 'Curved'] })],
    materials: [{ id: 'steel', label: 'Steel', start: 'steel' }],
    presets: [{ id: 'dagger', label: 'Dagger', settings: { length: 0.3 }, materials: { steel: { colour: '#404040' } } }],
  },
  { id: 'stones', label: 'Stones', family: 'rocks', pack: true, settings: [setting('count', 'Stones', 1, 9, 3, 1, { unit: '' })], materials: [{ id: 'stone', label: 'Stone', start: 'granite' }], presets: [] },
];

/** A quad of `width` lying at the height `low`, once for each of `nodes`. */
function quads(nodes: readonly string[], width: number, low: number, tag: string): Uint8Array {
  const half = width / 2;
  const positions = new Float32Array([-half, low, -half, half, low, -half, half, low, half, -half, low, half]);
  const bin = new Uint8Array(60);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(new Uint16Array([0, 2, 1, 0, 3, 2]).buffer), 48);
  const json = {
    asset: { version: '2.0', extras: { tag } },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes: nodes.map((name) => ({ name, mesh: 0 })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ name: '0', pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1] } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-half, low, -half], max: [half, low, half] },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 12 }],
    buffers: [{ byteLength: 60 }],
  };
  return glbBytes(JSON.stringify(json), bin);
}

const pieces = (r: StandInRecipe): string[] => (r.kind === 'stones' ? Array.from({ length: r.settings['count']! }, (_, i) => `stone_0${i + 1}`) : []);

/** A recipe with what it leaves out filled in (null: there is no such sort). */
function filled(r: Partial<StandInRecipe> | undefined): StandInRecipe | null {
  const sort = SORTS.find((s) => s.id === r?.kind);
  if (sort === undefined) return null;
  const starts = Object.fromEntries((sort.settings as { id: string; start: number }[]).map((s) => [s.id, s.start]));
  const plain = Object.fromEntries(sort.materials.map((m) => [m.id, { material: m.start, colour: null }]));
  return { name: r!.name ?? '', kind: sort.id, seed: r!.seed ?? 1, settings: { ...starts, ...r!.settings }, materials: { ...plain, ...r!.materials } };
}

export function standInRecipes(): StandInRecipes {
  /** Studio is a Python program: what is a length there is written 1.0, never 1. */
  const written = (r: StandInRecipe): string => JSON.stringify(r).replace(/"length":(\d+)(?=[,}])/, '"length":$1.0');
  const filesOf = (r: StandInRecipe): Record<string, Uint8Array> =>
    r.kind === 'blade'
      ? { [`${r.name}.glb`]: quads([`${r.name}_LOD0`, `${r.name}_LOD1`], r.settings['length']!, -r.settings['length']! / 2, JSON.stringify(r)) }
      : { [`${r.name}.glb`]: quads(pieces(r).map((p) => `${p}_LOD0`), 1, 0, JSON.stringify({ ...r, seed: 0 })) };
  /** An export (`saved`: of a version that is saved, which the report names). */
  const exported = (r: StandInRecipe, saved: number | null): Uint8Array => {
    const triangles = r.kind === 'blade' ? [2, 2] : Object.fromEntries(pieces(r).map((p) => [p, [2]]));
    const report = `{"name":"${r.name}",${saved !== null ? `"saved_as":"${r.name}@${saved}",` : ''}"made_with":"${sha256HexNative(new TextEncoder().encode(written(r)))}","triangles":${JSON.stringify(triangles)},"checks":${JSON.stringify([{ name: 'Triangles', ok: true }, ...s.warnings.map((name) => ({ name, ok: false }))])},"graphs":{"steel":2.0},"style":null,"engine":"stand-in/1"}`;
    const text = (t: string): Uint8Array => new TextEncoder().encode(t);
    const sink = memoryZipSink();
    const zip = new ZipWriter(sink);
    for (const [name, bytes] of Object.entries({ ...((saved !== null ? s.delivered.get(r.name) : undefined) ?? filesOf(r)), 'preview.webp': text('a picture'), 'recipe.json': text(written(r)), 'report.json': text(report) })) zip.add(name, storedPayload(bytes));
    zip.finish();
    return s.cutOff ? sink.bytes().slice(0, 200) : sink.bytes();
  };

  const handle: StandInRecipes['handle'] = (method, parts, text) => {
    const body = (text === '' ? {} : JSON.parse(text)) as { recipe?: StandInRecipe; name?: string; expect?: number; piece?: string };
    const refused = (status: number, detail: string) => ({ status, body: { detail } });
    if (parts[1] === 'catalog') return { status: 200, body: { kinds: SORTS.map((k) => ({ ...k, default: filled({ kind: k.id }) })) } };
    if (parts[1] === 'recipes' && parts[2] === undefined) {
      const all = [...s.saved].map(([name, versions], i) => ({ name, version: versions.length, versions: versions.map((_, v) => v + 1), saved_at: 1000 + i + 0.5, thumb: s.pictures.has(name), project: s.filed.get(name) ?? 'unsorted', recipe: versions.at(-1) }));
      return { status: 200, body: { recipes: all.reverse() } };
    }
    if (parts[1] === 'recipes' && parts[3] === 'thumb') return s.pictures.has(parts[2]!) ? { status: 200, body: s.pictures.get(parts[2]!) } : refused(404, `There is no picture of ${parts[2]}`);
    if (parts[1] === 'recipes') {
      const name = parts[2]!;
      const versions = s.saved.get(name) ?? [];
      if (method === 'PUT') {
        if (body.expect !== versions.length) return refused(409, `${name} is at version ${versions.length} by now; look at it before saving over it`);
        s.saved.set(name, [...versions, filled(body.recipe)!]);
      } else if (versions.length === 0) return refused(404, `There is no saved recipe ${name}`);
      const now = s.saved.get(name)!;
      return { status: 200, body: { name, version: now.length, project: 'unsorted', recipe: now.at(-1) } };
    }
    if (parts[1] === 'export' && body.name !== undefined) {
      const versions = s.saved.get(body.name) ?? [];
      return versions.length === 0 ? refused(404, `There is no saved recipe ${body.name}`) : { status: 200, body: exported(versions.at(-1)!, versions.length) };
    }
    const recipe = filled(body.recipe);
    if (recipe === null) return refused(422, 'There is no such kind of asset');
    if (parts[1] === 'check') return { status: 200, body: { recipe, pieces: pieces(recipe) } };
    // The shape alone, stood on the ground, under a name of its own.
    if (parts[1] === 'draft') return { status: 200, body: quads(['draft_LOD0'], recipe.settings['length'] ?? 1, 0, body.piece ?? 'all') };
    return parts[1] === 'export' ? { status: 200, body: exported(recipe, null) } : refused(404, 'Not Found');
  };

  const s: StandInRecipes = { saved: new Map(), delivered: new Map(), pictures: new Map(), filed: new Map(), warnings: [], cutOff: false, filesOf, handle };
  return s;
}
