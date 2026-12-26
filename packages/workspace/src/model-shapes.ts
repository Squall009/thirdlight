/**
 * The rough shapes Thirdlight Studio draws at once while a setting moves, made
 * into one model file whose pieces have the names the finished file gives
 * them: what stands in the scene finds its piece in it.
 *
 * Studio draws one thing or one piece at a time, under a name of its own, and
 * stands a thing that is held in the hand on the ground to be looked at. It
 * goes back to where the asset's own file has it.
 */
import { isModelHelperNode, modelPieceName } from '@thirdlight/project-model';
import { glbBytes, isPlainObject, readGlb } from '@thirdlight/shared';

type Json = Record<string, unknown>;

/** One rough shape, and the piece of the finished file that it is. */
export interface RoughShape {
  readonly name: string;
  readonly glb: Uint8Array;
}

/** A shape this near to the ground stands on it. */
const ON_THE_GROUND_M = 1e-4;
const onTheGround = (floor: number): boolean => Math.abs(floor) < ON_THE_GROUND_M;

const listIn = (json: Json, key: string): Json[] => (Array.isArray(json[key]) ? (json[key] as unknown[]).filter((x): x is Json => isPlainObject(x)) : []);

/** The nodes a file shows by themselves: the top ones of its scene. */
function topNodes(json: Json): Json[] {
  const nodes = listIn(json, 'nodes');
  const [scene] = listIn(json, 'scenes');
  const top = Array.isArray(scene?.['nodes']) ? (scene['nodes'] as unknown[]) : [];
  return top.flatMap((k): Json[] => (typeof k === 'number' && nodes[k] !== undefined ? [nodes[k]] : []));
}

/** The lowest point of a node's own mesh, where the node puts it (null: it has none, or the file does not say). */
function floorOf(json: Json, node: Json): number | null {
  const mesh = typeof node['mesh'] === 'number' ? listIn(json, 'meshes')[node['mesh']] : undefined;
  const accessors = listIn(json, 'accessors');
  const lows = listIn(mesh ?? {}, 'primitives').flatMap((p) => {
    const at = isPlainObject(p['attributes']) ? p['attributes']['POSITION'] : undefined;
    const min = typeof at === 'number' ? accessors[at]?.['min'] : undefined;
    return Array.isArray(min) && typeof min[1] === 'number' ? [min[1]] : [];
  });
  const up = Array.isArray(node['translation']) && typeof node['translation'][1] === 'number' ? node['translation'][1] : 0;
  return lows.length === 0 ? null : Math.min(...lows) + up;
}

/** How low each piece of a model's file reaches, by its name (the piece as it is seen close up). */
export function shapeFloors(glb: Uint8Array): Record<string, number> {
  const parts = readGlb(glb);
  if (typeof parts === 'string') return {};
  const out: Record<string, number> = {};
  for (const node of topNodes(parts.json)) {
    const name = typeof node['name'] === 'string' ? node['name'] : '';
    const floor = isModelHelperNode(name) ? null : floorOf(parts.json, node);
    if (floor !== null) out[modelPieceName(name)] ??= floor;
  }
  return out;
}

/** The lists of a glTF that rough shapes have, and where each of their entries points: field → the list it counts in. */
const LISTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  bufferViews: {},
  accessors: { bufferView: 'bufferViews' },
  materials: {},
  meshes: {},
  nodes: { mesh: 'meshes', skin: 'skins' },
  skins: { inverseBindMatrices: 'accessors', skeleton: 'nodes' },
};

/**
 * The shapes as one file, each as the piece it is named (null: one of them is no model file, or has more in it than a
 * shape). `floors`: how low the asset's own file has each piece.
 */
export function joinShapes(shapes: readonly RoughShape[], floors: Readonly<Record<string, number>>): Uint8Array | null {
  const out: Record<string, Json[]> = Object.fromEntries(Object.keys(LISTS).map((k) => [k, []]));
  const animations: Json[] = [];
  const top: number[] = [];
  const bins: Uint8Array[] = [];
  let bytes = 0;
  for (const { name, glb } of shapes) {
    const parts = readGlb(glb);
    if (typeof parts === 'string' || listIn(parts.json, 'images').length > 0) return null;
    const { json, bin } = parts;
    const base = Object.fromEntries(Object.entries(out).map(([k, list]) => [k, list.length]));
    const moved = (list: string, at: unknown): unknown => (typeof at === 'number' ? at + base[list]! : at);
    const each = (list: string, all: unknown): unknown => (Array.isArray(all) ? all.map((at) => moved(list, at)) : all);
    const over = (v: unknown, of: (x: Json) => Json): unknown => (Array.isArray(v) ? v.map((x) => (isPlainObject(x) ? of(x) : x)) : v);
    for (const node of topNodes(json)) {
      if (typeof node['mesh'] !== 'number') continue;
      const floor = floorOf(json, node);
      const own = floors[name];
      node['name'] = `${name}_LOD0`;
      if (own !== undefined && !onTheGround(own) && floor !== null && onTheGround(floor) && node['skin'] === undefined) node['translation'] = [0, own, 0];
    }
    for (const [list, points] of Object.entries(LISTS)) {
      for (const entry of listIn(json, list)) {
        const e: Json = { ...entry };
        for (const [field, to] of Object.entries(points)) if (field in e) e[field] = moved(to, e[field]);
        if (list === 'bufferViews') e['byteOffset'] = (typeof e['byteOffset'] === 'number' ? e['byteOffset'] : 0) + bytes;
        if (list === 'nodes' && 'children' in e) e['children'] = each('nodes', e['children']);
        if (list === 'skins') e['joints'] = each('nodes', e['joints']);
        if (list === 'meshes') {
          e['primitives'] = over(e['primitives'], (p) => ({
            ...p,
            attributes: Object.fromEntries(Object.entries(isPlainObject(p['attributes']) ? p['attributes'] : {}).map(([k, at]) => [k, moved('accessors', at)])),
            ...('indices' in p ? { indices: moved('accessors', p['indices']) } : {}),
            ...('material' in p ? { material: moved('materials', p['material']) } : {}),
          }));
        }
        out[list]!.push(e);
      }
    }
    for (const a of listIn(json, 'animations')) {
      animations.push({
        ...a,
        channels: over(a['channels'], (c) => ({ ...c, target: isPlainObject(c['target']) ? { ...c['target'], node: moved('nodes', c['target']['node']) } : c['target'] })),
        samplers: over(a['samplers'], (x) => ({ ...x, input: moved('accessors', x['input']), output: moved('accessors', x['output']) })),
      });
    }
    const [scene] = listIn(json, 'scenes');
    top.push(...((each('nodes', scene?.['nodes']) ?? []) as number[]));
    if (bin !== null) {
      bins.push(bin);
      bytes += bin.length;
    }
  }
  const all = new Uint8Array(bytes);
  let at = 0;
  for (const b of bins) {
    all.set(b, at);
    at += b.length;
  }
  const lists = Object.fromEntries(Object.entries({ ...out, animations }).filter(([, list]) => list.length > 0));
  return glbBytes(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: top }], ...lists, buffers: [{ byteLength: bytes }] }), all);
}
