/**
 * Models made of tubes: rings along a path, each as wide and as high as it is
 * there. An animal's body, neck and legs are such tubes, and a barrel and a
 * ball are too. The result is a GLB: one mesh, on a skeleton with clips when
 * it is given one.
 */
import { glbBytes, type Quat } from '@thirdlight/shared';

import { about, add, cross, dot, scale, sub, turns, unit, type Vec3 } from '../../starter-motion/tools/math.mts';

/** A part of the model's picture (0–1 from its upper left corner): what a tube is painted with, round it and along it. */
export interface Paint {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
}

export interface Ring {
  readonly at: Vec3;
  /** m from the middle to its sides, and up. */
  readonly wide: number;
  readonly high: number;
  /** The bone it moves with (absent: the tube's), and how much it moves with a second one. */
  readonly bone?: string;
  readonly with?: readonly [bone: string, share: number];
}

export interface TubeLook {
  readonly paint: Paint;
  readonly bone?: string;
  /** Corners round a ring. */
  readonly around?: number;
  /** What its ends are painted with, as discs (absent: they run out in the tube's own paint). */
  readonly lids?: Paint;
}

export interface Bone {
  readonly name: string;
  readonly parent: string | null;
  /** Where it is in the model at rest; at rest no bone is turned. */
  readonly at: Vec3;
}

/** How the bones are turned (degrees about X, Y and Z, Z first) and how far the first one is raised (m), at a time from 0 to 1. */
export interface AnimalPose {
  readonly turns: Readonly<Record<string, Vec3>>;
  readonly up?: number;
}
export interface AnimalClip {
  readonly name: string;
  readonly seconds: number;
  readonly pose: (at: number) => AnimalPose;
}

/** The name of every model's one material. */
export const PAINTED = 'painted';
export const MADE_BY = 'templates/starter-street/tools/build-template.mts';

/** A tube's rings, a row each. */
export type Row = readonly [x: number, y: number, z: number, wide: number, high: number];
export const rings = (rows: readonly Row[], more: (i: number) => Partial<Ring> = () => ({})): Ring[] => rows.map(([x, y, z, wide, high], i) => ({ at: [x, y, z], wide, high, ...more(i) }));

const RATE = 30;
const RAD = Math.PI / 180;
const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];
/** A tube that goes this straight sideways has its width along the model instead. */
const SIDEWAYS = 0.8;

export class Model {
  private readonly places: number[] = [];
  private readonly normals: number[] = [];
  private readonly picture: number[] = [];
  private readonly joints: number[] = [];
  private readonly shares: number[] = [];
  private readonly corners: number[] = [];

  /** `bones`: the first one carries the rest (none: a thing without a skeleton). */
  constructor(private readonly name: string, private readonly bones: readonly Bone[] = []) {}

  private bone(name: string | undefined): number {
    const i = this.bones.findIndex((b) => b.name === name);
    if (i < 0 && this.bones.length > 0) throw new Error(`${this.name} has no bone "${name}"`);
    return Math.max(0, i);
  }

  private point(at: Vec3, normal: Vec3, u: number, v: number, ring: Ring, look: TubeLook): number {
    this.places.push(...at);
    this.normals.push(...normal);
    this.picture.push(u, v);
    const share = ring.with?.[1] ?? 0;
    const first = this.bone(ring.bone ?? look.bone);
    this.joints.push(first, ring.with === undefined ? first : this.bone(ring.with[0]), 0, 0);
    this.shares.push(1 - share, share, 0, 0);
    return this.places.length / 3 - 1;
  }

  /** The skin over `rings`, closed at both ends. */
  tube(rings: readonly Ring[], look: TubeLook): this {
    const around = look.around ?? 14;
    const { from, to } = look.paint;
    const frames = rings.map((r, i) => {
      const way = unit(sub(rings[Math.min(i + 1, rings.length - 1)]!.at, rings[Math.max(i - 1, 0)]!.at));
      const up = unit(cross(way, Math.abs(way[0]) > SIDEWAYS ? Z : X));
      return { way, up, side: cross(up, way) };
    });
    const spot = (i: number, a: number): Vec3 => {
      const [r, f] = [rings[i]!, frames[i]!];
      return add(r.at, add(scale(f.side, Math.cos(a) * r.wide), scale(f.up, Math.sin(a) * r.high)));
    };
    const rows = rings.map((r, i) => {
      const f = frames[i]!;
      return Array.from({ length: around + 1 }, (_, k) => {
        const a = (k / around) * 2 * Math.PI;
        const at = spot(i, a);
        const along = sub(spot(Math.min(i + 1, rings.length - 1), a), spot(Math.max(i - 1, 0), a));
        const round = add(scale(f.side, -Math.sin(a) * r.wide), scale(f.up, Math.cos(a) * r.high));
        // Where a tube runs out in a point there is no way round it: the point looks along it.
        const out = cross(round, along);
        const point = Math.min(r.wide, r.high) < 1e-6;
        const normal = point ? scale(f.way, i === 0 ? -1 : 1) : unit(dot(out, sub(at, r.at)) < 0 ? scale(out, -1) : out);
        return this.point(at, normal, from[0] + (to[0] - from[0]) * (k / around), from[1] + (to[1] - from[1]) * (i / (rings.length - 1)), r, look);
      });
    });
    for (let i = 0; i + 1 < rows.length; i += 1) for (let k = 0; k < around; k += 1) {
      const [a, b, c, d] = [rows[i]![k]!, rows[i]![k + 1]!, rows[i + 1]![k]!, rows[i + 1]![k + 1]!];
      this.corners.push(a, b, c, b, d, c);
    }
    this.lid(rings[0]!, scale(frames[0]!.way, -1), (a) => spot(0, a), look, around);
    this.lid(rings[rings.length - 1]!, frames[frames.length - 1]!.way, (a) => spot(rings.length - 1, a), look, around);
    return this;
  }

  private lid(ring: Ring, normal: Vec3, spot: (a: number) => Vec3, look: TubeLook, around: number): void {
    if (Math.min(ring.wide, ring.high) < 1e-6) return;
    const { from, to } = look.lids ?? look.paint;
    const [u, v] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    const middle = this.point(ring.at, normal, u, v, ring, look);
    const edge = Array.from({ length: around + 1 }, (_, k) => {
      const a = (k / around) * 2 * Math.PI;
      return this.point(spot(a), normal, look.lids === undefined ? u : u + ((to[0] - from[0]) / 2) * Math.cos(a), look.lids === undefined ? v : v + ((to[1] - from[1]) / 2) * Math.sin(a), ring, look);
    });
    const outward = dot(cross(sub(spot(0), ring.at), sub(spot(0.5), ring.at)), normal) > 0;
    for (let k = 0; k < around; k += 1) this.corners.push(middle, ...(outward ? [edge[k]!, edge[k + 1]!] : [edge[k + 1]!, edge[k]!]));
  }

  /** A flat piece with four corners, named from the lower left one round as they are seen from in front; `paint` lies upright on it. */
  flat(corners: readonly [Vec3, Vec3, Vec3, Vec3], paint: Paint): this {
    const [a, b, c, d] = corners;
    // Two of them may be the same one: a triangle.
    const normal = unit(cross(sub(c, a), sub(d, b)));
    const { from, to } = paint;
    const at = ([[a, from[0], to[1]], [b, to[0], to[1]], [c, to[0], from[1]], [d, from[0], from[1]]] as const).map(([p, u, v]) => this.point(p, normal, u, v, { at: p, wide: 0, high: 0 }, { paint })) as [number, number, number, number];
    this.corners.push(at[0], at[1], at[2], at[0], at[2], at[3]);
    return this;
  }

  /** A wall of `count` pieces across and up, from its lower left corner: one piece goes `across` and `up`. */
  wall(at: Vec3, across: Vec3, up: Vec3, count: readonly [across: number, up: number], paint: (i: number, j: number) => Paint): this {
    for (let j = 0; j < count[1]; j += 1) for (let i = 0; i < count[0]; i += 1) {
      const a = add(at, add(scale(across, i), scale(up, j)));
      this.flat([a, add(a, across), add(add(a, across), up), add(a, up)], paint(i, j));
    }
    return this;
  }

  /** A block round `middle`, `right`, `up` and `front` from it to its sides. */
  block(middle: Vec3, right: Vec3, up: Vec3, front: Vec3, paint: Paint): this {
    const corner = (x: number, y: number, z: number): Vec3 => add(middle, add(scale(right, x), add(scale(up, y), scale(front, z))));
    for (const s of [1, -1] as const) {
      this.flat([corner(-s, -1, s), corner(s, -1, s), corner(s, 1, s), corner(-s, 1, s)], paint);
      this.flat([corner(s, -1, s), corner(s, -1, -s), corner(s, 1, -s), corner(s, 1, s)], paint);
      this.flat([corner(-s, s, 1), corner(s, s, 1), corner(s, s, -1), corner(-s, s, -1)], paint);
    }
    return this;
  }

  /** The file: its material is named `material`; `generator`: the script that makes it. */
  glb(material: string, generator: string, clips: readonly AnimalClip[] = []): Uint8Array {
    const parts: Uint8Array[] = [];
    const views: object[] = [];
    const accessors: object[] = [];
    let at = 0;
    const store = (data: Float32Array | Uint16Array | Uint8Array | Int16Array, type: string, size: number, extra: object = {}): number => {
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      views.push({ buffer: 0, byteOffset: at, byteLength: bytes.length });
      const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
      padded.set(bytes);
      parts.push(padded);
      at += padded.length;
      const componentType = data instanceof Float32Array ? 5126 : data instanceof Uint16Array ? 5123 : data instanceof Int16Array ? 5122 : 5121;
      return accessors.push({ bufferView: views.length - 1, componentType, count: data.length / size, type, ...extra }) - 1;
    };
    const { bones } = this;
    const limit = (pick: (...v: number[]) => number): number[] => [0, 1, 2].map((k) => this.places.reduce((m, v, i) => (i % 3 === k ? pick(m, v) : m), this.places[k]!));
    const attributes: Record<string, number> = {
      POSITION: store(new Float32Array(this.places), 'VEC3', 3, { min: limit(Math.min).map(Math.fround), max: limit(Math.max).map(Math.fround) }),
      NORMAL: store(new Float32Array(this.normals), 'VEC3', 3),
      TEXCOORD_0: store(new Float32Array(this.picture), 'VEC2', 2),
    };
    if (bones.length > 0) {
      attributes['JOINTS_0'] = store(new Uint8Array(this.joints), 'VEC4', 4);
      attributes['WEIGHTS_0'] = store(new Float32Array(this.shares), 'VEC4', 4);
    }
    const indices = store(new Uint16Array(this.corners), 'SCALAR', 1);
    const node = new Map(bones.map((b, i) => [b.name, i + 1]));
    const animations = clips.map((clip) => this.animation(clip, node, store));
    const skin = bones.length === 0 ? {} : { skins: [{ joints: [...node.values()], skeleton: 1, inverseBindMatrices: store(new Float32Array(bones.flatMap((b) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -b.at[0], -b.at[1], -b.at[2], 1])), 'MAT4', 16) }] };
    const bin = new Uint8Array(at);
    parts.reduce((o, p) => (bin.set(p, o), o + p.length), 0);
    const json = {
      asset: { version: '2.0', generator },
      scene: 0,
      scenes: [{ nodes: bones.length === 0 ? [0] : [0, 1] }],
      nodes: [
        { name: this.name, mesh: 0, ...(bones.length > 0 ? { skin: 0 } : {}) },
        ...bones.map((b) => {
          const parent = bones.find((p) => p.name === b.parent);
          const children = bones.filter((c) => c.parent === b.name).map((c) => node.get(c.name)!);
          return { name: b.name, translation: sub(b.at, parent?.at ?? [0, 0, 0]), ...(children.length > 0 ? { children } : {}) };
        }),
      ],
      meshes: [{ name: this.name, primitives: [{ attributes, indices, material: 0 }] }],
      materials: [{ name: material, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.85 } }],
      ...skin,
      ...(animations.length > 0 ? { animations } : {}),
      buffers: [{ byteLength: bin.length }],
      bufferViews: views,
      accessors,
    };
    console.log(`${this.name.padEnd(8)} ${this.places.length / 3} points, ${this.corners.length / 3} triangles, ${bones.length} bones, ${clips.length} clips`);
    return glbBytes(JSON.stringify(json), bin);
  }

  private animation(clip: AnimalClip, node: ReadonlyMap<string, number>, store: (data: Float32Array | Int16Array, type: string, size: number, extra?: object) => number): object {
    const frames = Math.round(clip.seconds * RATE) + 1;
    const poses = Array.from({ length: frames }, (_, f) => clip.pose(f / (frames - 1)));
    const input = store(new Float32Array(frames).map((_, f) => (f / (frames - 1)) * clip.seconds), 'SCALAR', 1, { min: [0], max: [Math.fround(clip.seconds)] });
    const samplers: object[] = [];
    const channels: object[] = [];
    const track = (bone: string, path: string, output: number): void => {
      samplers.push({ input, output, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: node.get(bone)!, path } });
    };
    const root = this.bones[0]!;
    if (poses.some((p) => p.up !== undefined)) track(root.name, 'translation', store(new Float32Array(poses.flatMap((p) => [root.at[0], root.at[1] + (p.up ?? 0), root.at[2]])), 'VEC3', 3));
    for (const { name } of this.bones) {
      if (!poses.some((p) => p.turns[name] !== undefined)) continue;
      const turned = poses.map((p): Quat => {
        const [x, y, z] = p.turns[name] ?? [0, 0, 0];
        return turns(about(Y, y * RAD), about(X, x * RAD), about(Z, z * RAD));
      });
      track(name, 'rotation', store(new Int16Array(turned.flatMap((q) => q.map((v) => Math.round(v * 32767)))), 'VEC4', 4, { normalized: true }));
    }
    return { name: clip.name, samplers, channels };
  }
}
