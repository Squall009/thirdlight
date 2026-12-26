/**
 * A model file from shapes: named parts on nodes, each with its place, the
 * paints they wear, and clips that move the nodes. The same input gives the
 * same bytes.
 */
import { glbBytes, type Quat } from '@thirdlight/shared';

import { add, cross, dot, length, scale, sub, unit, type Vec3 } from '../../starter-motion/tools/math.mts';
import type { Solid } from './solids.mts';

export interface Paint {
  /** `#rrggbb` as a screen shows it. */
  readonly color: string;
  readonly metal?: number;
  readonly rough?: number;
  /** What it gives off, and how much. */
  readonly glow?: string;
  readonly strength?: number;
  readonly alpha?: number;
}

/** A surface of one paint: points, the way each faces, triangles. */
export interface Skin {
  readonly paint: string;
  readonly position: readonly number[];
  readonly normal: readonly number[];
  /** Where each point is on the paint's picture (left out: it has none). */
  readonly uv?: readonly number[];
  readonly index: readonly number[];
}

export interface ModelNode {
  readonly name: string;
  readonly parent?: string;
  readonly at?: Vec3;
  readonly turn?: Quat;
  /** Its size at rest; a node that shows in some clips only rests at nearly nothing. */
  readonly size?: number;
  readonly skins?: readonly Skin[];
}

export interface Move {
  readonly node: string;
  readonly path: 'translation' | 'rotation' | 'scale';
  readonly times: readonly number[];
  readonly values: readonly (readonly number[])[];
}
export interface Clip {
  readonly name: string;
  readonly moves: readonly Move[];
}

/** Edges sharper than this stay sharp; over a broken edge the light runs round. */
const CREASE = Math.cos((52 * Math.PI) / 180);

/** How many metres of a surface each paint's picture covers, across and down: the paints that have one. */
export type Sizes = Readonly<Record<string, readonly [number, number]>>;

/** Where on its picture each corner of a face is, in metres laid flat on it. */
function laid(f: { readonly points: readonly Vec3[]; readonly grain?: Vec3; readonly shift?: readonly [number, number]; readonly way: Vec3 }, [across, along]: readonly [number, number]): number[][] {
  const flatOn = (v: Vec3): Vec3 => sub(v, scale(f.way, dot(v, f.way)));
  // A face the grain ends on (a plank's end, a floor) takes the picture the other way round.
  let down = flatOn(scale(f.grain ?? [0, -1, 0], f.grain === undefined ? 1 : -1));
  if (length(down) < 0.3) down = flatOn([0, 0, 1]);
  if (length(down) < 0.3) down = flatOn([1, 0, 0]);
  down = unit(down);
  const right = cross(down, f.way);
  const [u, v] = f.shift ?? [0, 0];
  return f.points.map((p) => [Number(((dot(p, right) + u) / across).toFixed(5)), Number(((dot(p, down) + v) / along).toFixed(5))]);
}

/**
 * A solid's faces with their normals: each corner takes the faces round it
 * that turn away by less than a crease, each by its size, so large faces stay
 * flat and the narrow ones between them carry the bend.
 */
export function skinned(solid: Solid, pictures: Sizes = {}): Skin[] {
  const faces = solid.map((f) => {
    let n: Vec3 = [0, 0, 0];
    for (let i = 1; i + 1 < f.points.length; i += 1) n = add(n, cross(sub(f.points[i]!, f.points[0]!), sub(f.points[i + 1]!, f.points[0]!)));
    return { ...f, normal: n, way: unit(n) };
  }).filter((f) => length(f.normal) > 1e-12);
  const key = (p: Vec3): string => p.map((v) => Math.round(v * 1e6)).join();
  const round = new Map<string, number[]>();
  faces.forEach((f, i) => {
    for (const p of f.points) {
      const at = round.get(key(p));
      if (at === undefined) round.set(key(p), [i]);
      else if (at[at.length - 1] !== i) at.push(i);
    }
  });
  const skins = new Map<string, { position: number[]; normal: number[]; uv: number[]; index: number[]; seen: Map<string, number> }>();
  faces.forEach((f) => {
    let skin = skins.get(f.paint);
    if (skin === undefined) skins.set(f.paint, (skin = { position: [], normal: [], uv: [], index: [], seen: new Map() }));
    const { position, normal, uv, index, seen } = skin;
    const size = pictures[f.paint];
    const places = size === undefined ? undefined : laid(f, size);
    const corners = f.points.map((p, i) => {
      const n = unit(round.get(key(p))!.map((i) => faces[i]!).filter((o) => dot(o.way, f.way) > CREASE).reduce((sum: Vec3, o) => add(sum, o.normal), [0, 0, 0]));
      const id = `${key(p)}|${n.map((v) => Math.round(v * 1e3)).join()}|${places?.[i]?.join() ?? ''}`;
      let at = seen.get(id);
      if (at === undefined) {
        at = position.length / 3;
        seen.set(id, at);
        position.push(...p);
        normal.push(...n);
        if (places !== undefined) uv.push(...places[i]!);
      }
      return at;
    });
    for (let i = 1; i + 1 < corners.length; i += 1) index.push(corners[0]!, corners[i]!, corners[i + 1]!);
  });
  return [...skins].map(([paint, s]) => ({ paint, position: s.position, normal: s.normal, ...(s.uv.length > 0 ? { uv: s.uv } : {}), index: s.index }));
}

/** `#rrggbb` in linear light. */
export const linear = (hex: string): [number, number, number] =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return Number((c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).toFixed(5));
  }) as [number, number, number];

const material = (name: string, p: Paint): Record<string, unknown> => ({
  name,
  pbrMetallicRoughness: { baseColorFactor: [...linear(p.color), p.alpha ?? 1], metallicFactor: p.metal ?? 0, roughnessFactor: p.rough ?? 0.7 },
  ...(p.glow !== undefined ? { emissiveFactor: linear(p.glow), ...(p.strength !== undefined && p.strength !== 1 ? { extensions: { KHR_materials_emissive_strength: { emissiveStrength: p.strength } } } : {}) } : {}),
  ...(p.alpha !== undefined ? { alphaMode: 'BLEND' } : {}),
});

/** Binary data and the lists that say what is where in it. */
export class Store {
  readonly parts: Uint8Array[] = [];
  readonly views: Record<string, unknown>[] = [];
  readonly accessors: Record<string, unknown>[] = [];
  private at = 0;

  bytes(data: Uint8Array, target?: number): number {
    const pad = (4 - (data.length % 4)) % 4;
    this.views.push({ buffer: 0, byteOffset: this.at, byteLength: data.length, ...(target !== undefined ? { target } : {}) });
    this.parts.push(data, new Uint8Array(pad));
    this.at += data.length + pad;
    return this.views.length - 1;
  }

  list(data: Float32Array | Uint16Array | Uint32Array | Uint8Array, type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4', target?: number): number {
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    const kind = data instanceof Float32Array ? 5126 : data instanceof Uint32Array ? 5125 : data instanceof Uint16Array ? 5123 : 5121;
    const bounds = data instanceof Float32Array && size !== 4 ? { min: this.edge(data, size, Math.min), max: this.edge(data, size, Math.max) } : {};
    const view = this.bytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), target);
    this.accessors.push({ bufferView: view, componentType: kind, count: data.length / size, type, ...bounds });
    return this.accessors.length - 1;
  }

  private edge(data: Float32Array, size: number, of: (...v: number[]) => number): number[] {
    const out = Array.from(data.subarray(0, size));
    for (let i = size; i < data.length; i += 1) out[i % size] = of(out[i % size]!, data[i]!);
    return out;
  }

  get bin(): Uint8Array {
    const out = new Uint8Array(this.at);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

export function primitive(store: Store, s: Skin, material: number): Record<string, unknown> {
  const index = s.position.length / 3 > 65_535 ? new Uint32Array(s.index) : new Uint16Array(s.index);
  const attributes = {
    POSITION: store.list(new Float32Array(s.position), 'VEC3', 34962),
    NORMAL: store.list(new Float32Array(s.normal), 'VEC3', 34962),
    ...(s.uv !== undefined ? { TEXCOORD_0: store.list(new Float32Array(s.uv), 'VEC2', 34962) } : {}),
  };
  return { attributes, indices: store.list(index, 'SCALAR', 34963), material };
}

/** The file: a root of the model's name, the nodes under it (or under the parent each names). */
export function modelFile(name: string, nodes: readonly ModelNode[], paints: Readonly<Record<string, Paint>>, clips: readonly Clip[] = []): Uint8Array {
  const store = new Store();
  const worn = Object.keys(paints).filter((p) => nodes.some((n) => (n.skins ?? []).some((s) => s.paint === p)));
  const at = (node: string): number => {
    const i = nodes.findIndex((n) => n.name === node);
    if (i < 0) throw new Error(`${name}: no node "${node}"`);
    return i + 1;
  };
  const meshes: Record<string, unknown>[] = [];
  const list = nodes.map((n) => {
    const under = nodes.flatMap((c, i) => (c.parent === n.name ? [i + 1] : []));
    const skins = joined(n.skins ?? []);
    if (skins.length > 0) meshes.push({ name: n.name, primitives: skins.map((s) => primitive(store, s, worn.indexOf(s.paint))) });
    return { name: n.name, ...(skins.length > 0 ? { mesh: meshes.length - 1 } : {}), ...(n.at !== undefined ? { translation: n.at } : {}), ...(n.turn !== undefined ? { rotation: n.turn } : {}), ...(n.size !== undefined ? { scale: [n.size, n.size, n.size] } : {}), ...(under.length > 0 ? { children: under } : {}) };
  });
  const animations = clips.map((clip) => {
    const samplers: Record<string, unknown>[] = [];
    const channels = clip.moves.map((m) => {
      const values = new Float32Array(m.values.flat());
      samplers.push({ input: store.list(new Float32Array(m.times), 'SCALAR'), output: store.list(values, m.path === 'rotation' ? 'VEC4' : 'VEC3'), interpolation: 'LINEAR' });
      return { sampler: samplers.length - 1, target: { node: at(m.node), path: m.path } };
    });
    return { name: clip.name, samplers, channels };
  });
  const materials = worn.map((p) => material(p, paints[p]!));
  const strong = materials.some((m) => m['extensions'] !== undefined);
  const bin = store.bin;
  return glbBytes(
    JSON.stringify({
      asset: { version: '2.0', generator: 'templates/starter-shooter/tools' },
      ...(strong ? { extensionsUsed: ['KHR_materials_emissive_strength'] } : {}),
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name, children: nodes.flatMap((n, i) => (n.parent === undefined ? [i + 1] : [])) }, ...list],
      ...(meshes.length > 0 ? { meshes } : {}),
      materials,
      ...(animations.length > 0 ? { animations } : {}),
      buffers: [{ byteLength: bin.length }],
      bufferViews: store.views,
      accessors: store.accessors,
    }),
    bin,
  );
}

/** One skin a paint. */
function joined(skins: readonly Skin[]): Skin[] {
  const out = new Map<string, { paint: string; position: number[]; normal: number[]; uv?: number[]; index: number[] }>();
  for (const s of skins) {
    const o = out.get(s.paint) ?? { paint: s.paint, position: [], normal: [], ...(s.uv !== undefined ? { uv: [] } : {}), index: [] };
    const base = o.position.length / 3;
    for (const v of s.position) o.position.push(v);
    for (const v of s.normal) o.normal.push(v);
    for (const v of s.uv ?? []) o.uv?.push(v);
    for (const v of s.index) o.index.push(base + v);
    out.set(s.paint, o);
  }
  return [...out.values()];
}

/** A skin moved, turned and scaled as a whole. */
export const moved = (s: Skin, at: Vec3, turn: (v: Vec3) => Vec3 = (v) => v): Skin => {
  const each = (list: readonly number[], f: (v: Vec3) => Vec3): number[] => Array.from({ length: list.length / 3 }, (_, i) => f([list[i * 3]!, list[i * 3 + 1]!, list[i * 3 + 2]!])).flat();
  return { ...s, position: each(s.position, (v) => add(turn(v), at)), normal: each(s.normal, turn) };
};
/** The same on the other side. */
export const mirroredSkin = (s: Skin): Skin => ({
  ...s,
  position: s.position.map((v, i) => (i % 3 === 0 ? -v : v)),
  normal: s.normal.map((v, i) => (i % 3 === 0 ? -v : v)),
  index: s.index.map((_, i) => s.index[i - (i % 3) + [0, 2, 1][i % 3]!]!),
});
export const middleOf = (points: readonly Vec3[]): Vec3 => scale(points.reduce(add), 1 / points.length);
