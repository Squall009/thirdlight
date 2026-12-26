/**
 * Skinned GLBs built in code (no binary fixture in the repo): a figure on a
 * chain of joints, and parts and rigs made on the same chain.
 *
 * The chain: `jointCount` joints straight up, joint j at j × `segment` m
 * (each a child of the one before, node 1 the root). The figure's mesh is a
 * column of `sides`-sided rings from `from` to `to` (in joint units: 0 is the
 * root joint, `jointCount` the top), every ring weighted to the two joints
 * around it; its skin lists the chain's joints (or `skinOrder`, a permutation
 * of the chain indices, so a part may list them in another order). An `idle`
 * clip sways the chain (four keys a joint) unless `clip` is false.
 *
 * The rig a part is worn on, the part and the perf bench's figure are all
 * this one builder, so their joints agree by construction (names, binds).
 */
import { glbBytes, invertMat4, mat4, mulMat4, mulberry32 } from '@thirdlight/shared';

const FLOAT = 5126;
const U16 = 5123;
const U8 = 5121;
const ARRAY = 34962;
const ELEMENTS = 34963;

/** Accessors and buffer views of one GLB under construction. */
export class GlbData {
  readonly views: Record<string, unknown>[] = [];
  readonly accessors: Record<string, unknown>[] = [];
  private readonly parts: Uint8Array[] = [];
  private offset = 0;

  view(data: Uint8Array, target?: number): number {
    const pad = (4 - (data.length % 4)) % 4;
    this.views.push({ buffer: 0, byteOffset: this.offset, byteLength: data.length, ...(target !== undefined ? { target } : {}) });
    this.parts.push(data, new Uint8Array(pad));
    this.offset += data.length + pad;
    return this.views.length - 1;
  }

  accessor(a: ArrayBufferView, componentType: number, count: number, type: string, extra: Record<string, unknown> = {}, target?: number): number {
    this.accessors.push({ bufferView: this.view(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), target), componentType, count, type, ...extra });
    return this.accessors.length - 1;
  }

  /** One of moves (VEC3 floats), as Blender writes a shape key: those of the vertices it moves alone. */
  sparse(moves: Float32Array, extra: Record<string, unknown> = {}): number {
    const count = moves.length / 3;
    const moved = Array.from({ length: count }, (_, v) => v).filter((v) => moves[v * 3] !== 0 || moves[v * 3 + 1] !== 0 || moves[v * 3 + 2] !== 0);
    const bytes = (a: ArrayBufferView): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const part = moved.length === 0 ? {} : { sparse: { count: moved.length, indices: { bufferView: this.view(bytes(Uint16Array.from(moved))), componentType: U16 }, values: { bufferView: this.view(bytes(Float32Array.from(moved.flatMap((v) => [...moves.subarray(v * 3, v * 3 + 3)])))) } } };
    this.accessors.push({ componentType: FLOAT, count, type: 'VEC3', ...extra, ...part });
    return this.accessors.length - 1;
  }

  bin(): Uint8Array {
    const out = new Uint8Array(this.offset);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

/** A GLB's bytes from its JSON and binary chunk. */
export function packGlbBytes(json: unknown, bin: Uint8Array): Uint8Array {
  return glbBytes(JSON.stringify(json), bin);
}

/** The figure's clip length (s). */
export const FIGURE_CLIP_SECONDS = 2;

export interface SkinnedFigureOptions {
  /** Seeds the clip's sway amplitudes. */
  seed: number;
  /** Joints in the chain (default 22). */
  jointCount?: number;
  /** The joints' names (default `joint<j>`). */
  jointName?: (j: number) => string;
  /** Height of the whole chain (m; default 1.6). */
  height?: number;
  sides?: number;
  ringsPerJoint?: number;
  /** The mesh's span in joint units (default the whole chain); `mesh: false` writes no mesh. */
  from?: number;
  to?: number;
  mesh?: boolean;
  /** `false`: no skin (a skeleton-only file has its nodes alone). */
  skin?: boolean;
  /** The skin's joints as chain indices in skin order (default the chain in order). */
  skinOrder?: readonly number[];
  /** `false`: no clip. */
  clip?: boolean;
  /** Several meshes on the one skin, each its span in joint units (default one mesh, `from`–`to`). */
  meshes?: readonly { readonly from: number; readonly to: number }[];
  /** Those are the surfaces of one mesh, on one node, as a mesh of several materials is written. */
  oneMesh?: boolean;
  /**
   * The whole bind moved: every inverse bind is IBM × C and the vertices are
   * stored as C⁻¹ × p (column-major 4×4), so the file skins to the same place
   * as one bound plainly.
   */
  bindTransform?: readonly number[];
  /**
   * Levels of detail: the mesh written `levels` times over the same span, as
   * nodes `figure_LOD<l>` (each level half the sides of the one before, at least 3).
   */
  levels?: number;
  /** One joint's inverse bind moved by an extra translation (no single transform then fits the chain's binds). */
  bindOffset?: { readonly joint: number; readonly by: readonly [number, number, number] };
  /** Ring radius (m) about the chain (default 0.18 + a wave). */
  radius?: number;
  generator?: string;
  materialName?: string;
  /** The material's base colour (default a warm clay). */
  color?: readonly [number, number, number];
  /** A second clip `walk` beside `idle`: the chain swung wider at twice the rate (crowds playing two clips). */
  walk?: boolean;
  /**
   * Morph targets of every mesh, by name: the mesh is cut into as many stretches as there are targets, from its foot
   * up, and target t swells the t-th by half its radius, the normals turned with it. `rest`: their weights as the file
   * has them (default 0). `talk` adds a clip that has each work in its turn. `sparse`: written as Blender does.
   */
  face?: { readonly targets: readonly string[]; readonly rest?: readonly number[]; readonly talk?: boolean; readonly sparse?: boolean };
}

/** A skinned figure on a joint chain (see the module comment). */
export function skinnedFigureGlb(o: SkinnedFigureOptions): Uint8Array {
  const joints = o.jointCount ?? 22;
  const name = o.jointName ?? ((j: number) => `joint${j}`);
  const baseSides = o.sides ?? 10;
  const ringsPerJoint = o.ringsPerJoint ?? 3;
  const segment = (o.height ?? 1.6) / joints;
  const from = o.from ?? 0;
  const to = o.to ?? joints;
  const withMesh = o.mesh !== false;
  const withSkin = o.skin !== false;
  const order = o.skinOrder ?? Array.from({ length: joints }, (_, j) => j);
  // Chain index → its index in the skin's joint list.
  const slot = new Map(order.map((j, k) => [j, k]));
  const rnd = mulberry32(o.seed);
  const g = new GlbData();
  const nodes: Record<string, unknown>[] = [];
  const meshes: Record<string, unknown>[] = [];
  const levelCount = o.levels ?? 1;
  const spans: { from: number; to: number; level?: number }[] = !withMesh
    ? []
    : levelCount > 1
      ? Array.from({ length: levelCount }, (_, level) => ({ from, to, level }))
      : [...(o.meshes ?? [{ from, to }])];
  const bind = o.bindTransform;
  const unbind = bind !== undefined ? invertMat4(mat4(), bind) : null;
  // The mesh nodes first (when there are any), then the chain.
  const first = o.oneMesh === true ? Math.min(1, spans.length) : spans.length;
  spans.forEach((span, m) => {
    const sides = span.level === undefined ? baseSides : Math.max(3, baseSides >> span.level);
    const rings = Math.max(1, Math.round((span.to - span.from) * ringsPerJoint));
    const verts = (rings + 1) * (sides + 1);
    const pos = new Float32Array(verts * 3);
    const nrm = new Float32Array(verts * 3);
    const jnt = new Uint8Array(verts * 4);
    const wgt = new Float32Array(verts * 4);
    const targets = (o.face?.targets ?? []).map(() => ({ pos: new Float32Array(verts * 3), nrm: new Float32Array(verts * 3) }));
    let k = 0;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    let yMin = Infinity;
    let yMax = -Infinity;
    for (let r = 0; r <= rings; r += 1) {
      const f = span.from + (r / rings) * (span.to - span.from);
      const y = f * segment;
      const j0 = Math.min(joints - 1, Math.floor(f));
      const j1 = Math.min(joints - 1, j0 + 1);
      const w1 = Math.min(1, Math.max(0, f - j0));
      const rad = o.radius ?? 0.18 + 0.06 * Math.sin((f / joints) * Math.PI * 3);
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
      for (let c = 0; c <= sides; c += 1) {
        const a = (c / sides) * Math.PI * 2;
        let p = [Math.cos(a) * rad, y, Math.sin(a) * rad];
        let n = [Math.cos(a), 0, Math.sin(a)];
        if (unbind !== null) {
          const u = unbind;
          p = [0, 1, 2].map((i) => u[i]! * p[0]! + u[4 + i]! * p[1]! + u[8 + i]! * p[2]! + u[12 + i]!);
          const nl = [0, 1, 2].map((i) => u[i]! * n[0]! + u[4 + i]! * n[1]! + u[8 + i]! * n[2]!);
          const len = Math.hypot(nl[0]!, nl[1]!, nl[2]!) || 1;
          n = nl.map((x) => x / len);
        }
        pos.set(p, k * 3);
        nrm.set(n, k * 3);
        if (targets.length > 0) {
          const along = (r / rings) * targets.length;
          const t = Math.min(targets.length - 1, Math.floor(along));
          const swell = 0.5 * rad * Math.sin((along - t) * Math.PI) ** 2;
          const lean = -Math.sin((along - t) * Math.PI * 2);
          targets[t]!.pos.set(n.map((x) => x * swell), k * 3);
          targets[t]!.nrm.set([0, lean, 0], k * 3);
        }
        for (let i = 0; i < 3; i += 1) {
          lo[i] = Math.min(lo[i]!, pos[k * 3 + i]!);
          hi[i] = Math.max(hi[i]!, pos[k * 3 + i]!);
        }
        jnt.set([slot.get(j0) ?? 0, slot.get(j1) ?? 0, 0, 0], k * 4);
        wgt.set([1 - w1, w1, 0, 0], k * 4);
        k += 1;
      }
    }
    const idx = new Uint16Array(rings * sides * 6);
    let i = 0;
    for (let r = 0; r < rings; r += 1) {
      for (let c = 0; c < sides; c += 1) {
        const a = r * (sides + 1) + c;
        const b = a + sides + 1;
        idx.set([a, b, a + 1, b, b + 1, a + 1], i);
        i += 6;
      }
    }
    // Plain figures keep the bounds they always wrote (the cached bench files are byte-stable).
    const reach = o.radius ?? 0.25;
    const bounds = unbind === null ? { min: [-reach, yMin, -reach], max: [reach, yMax, reach] } : { min: lo.map(Math.fround), max: hi.map(Math.fround) };
    const POS = g.accessor(pos, FLOAT, verts, 'VEC3', bounds, ARRAY);
    const NRM = g.accessor(nrm, FLOAT, verts, 'VEC3', {}, ARRAY);
    const JNT = g.accessor(jnt, U8, verts, 'VEC4', {}, ARRAY);
    const WGT = g.accessor(wgt, FLOAT, verts, 'VEC4', {}, ARRAY);
    const IDX = g.accessor(idx, U16, idx.length, 'SCALAR', {}, ELEMENTS);
    const meshName = span.level !== undefined ? `figure_LOD${span.level}` : first === 1 ? 'figure' : `figure${m}`;
    const span3 = (a: Float32Array): Record<string, unknown> => ({ min: [0, 1, 2].map((c) => a.reduce((v, x, i) => (i % 3 === c ? Math.min(v, x) : v), Infinity)), max: [0, 1, 2].map((c) => a.reduce((v, x, i) => (i % 3 === c ? Math.max(v, x) : v), -Infinity)) });
    const written = (moves: Float32Array, extra: Record<string, unknown> = {}): number => (o.face!.sparse === true ? g.sparse(moves, extra) : g.accessor(moves, FLOAT, verts, 'VEC3', extra, ARRAY));
    const morphs = targets.map((t) => ({ POSITION: written(t.pos, span3(t.pos)), NORMAL: written(t.nrm) }));
    const surface = { attributes: { POSITION: POS, NORMAL: NRM, ...(withSkin ? { JOINTS_0: JNT, WEIGHTS_0: WGT } : {}) }, indices: IDX, material: 0, ...(morphs.length > 0 ? { targets: morphs } : {}) };
    if (m >= first) {
      (meshes[0]!['primitives'] as unknown[]).push(surface);
      return;
    }
    meshes.push({ name: meshName, primitives: [surface], ...(morphs.length > 0 ? { extras: { targetNames: [...o.face!.targets] }, ...(o.face!.rest !== undefined ? { weights: [...o.face!.rest] } : {}) } : {}) });
    nodes.push({ name: meshName, mesh: m, ...(withSkin ? { skin: 0 } : {}) });
  });
  // Joint j sits at j × segment; its inverse bind matrix moves it back to the origin (column-major).
  const ibm = new Float32Array(order.length * 16);
  order.forEach((j, k) => {
    let m: ArrayLike<number> = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -j * segment, 0, 1];
    if (o.bindOffset !== undefined && o.bindOffset.joint === j) m = mulMat4(mat4(), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...o.bindOffset.by, 1], m);
    if (bind !== undefined) m = mulMat4(mat4(), m, bind);
    ibm.set(m, k * 16);
  });
  const IBM = withSkin ? g.accessor(ibm, FLOAT, order.length, 'MAT4') : -1;
  for (let j = 0; j < joints; j += 1) nodes.push({ name: name(j), ...(j > 0 ? { translation: [0, segment, 0] } : {}), ...(j + 1 < joints ? { children: [first + j + 1] } : {}) });
  const samplers: Record<string, unknown>[] = [];
  const channels: Record<string, unknown>[] = [];
  if (o.clip !== false) {
    const keys = [0, 0.5, 1, 1.5, 2].map((t) => (t * FIGURE_CLIP_SECONDS) / 2);
    const TIMES = g.accessor(new Float32Array(keys), FLOAT, keys.length, 'SCALAR', { min: [0], max: [FIGURE_CLIP_SECONDS] });
    for (let j = 0; j < joints; j += 1) {
      const amp = (0.04 + rnd() * 0.06) * Math.PI;
      const q = new Float32Array(keys.length * 4);
      keys.forEach((_, n) => {
        const ang = amp * Math.sin((n / (keys.length - 1)) * Math.PI * 2 + j * 0.4);
        q.set([Math.sin(ang / 2), 0, 0, Math.cos(ang / 2)], n * 4);
      });
      samplers.push({ input: TIMES, output: g.accessor(q, FLOAT, keys.length, 'VEC4'), interpolation: 'LINEAR' });
      channels.push({ sampler: j, target: { node: first + j, path: 'rotation' } });
    }
  }
  const walkSamplers: Record<string, unknown>[] = [];
  const walkChannels: Record<string, unknown>[] = [];
  if (o.clip !== false && o.walk === true) {
    const keys = Array.from({ length: 9 }, (_, n) => (n * FIGURE_CLIP_SECONDS) / 8);
    const TIMES = g.accessor(new Float32Array(keys), FLOAT, keys.length, 'SCALAR', { min: [0], max: [FIGURE_CLIP_SECONDS] });
    for (let j = 0; j < joints; j += 1) {
      const amp = (0.08 + rnd() * 0.08) * Math.PI;
      const q = new Float32Array(keys.length * 4);
      keys.forEach((_, n) => {
        const ang = amp * Math.sin((n / (keys.length - 1)) * Math.PI * 4 + j * 0.7);
        q.set([0, 0, Math.sin(ang / 2), Math.cos(ang / 2)], n * 4);
      });
      walkSamplers.push({ input: TIMES, output: g.accessor(q, FLOAT, keys.length, 'VEC4'), interpolation: 'LINEAR' });
      walkChannels.push({ sampler: j, target: { node: first + j, path: 'rotation' } });
    }
  }
  const talk: { samplers: Record<string, unknown>[]; channels: Record<string, unknown>[] } = { samplers: [], channels: [] };
  if (o.face?.talk === true) {
    // At key t + 1 target t is all there is of the face; at the first and the last it is at rest.
    const [n, keys] = [o.face.targets.length, o.face.targets.length + 2];
    const TIMES = g.accessor(Float32Array.from({ length: keys }, (_, i) => (i * FIGURE_CLIP_SECONDS) / (keys - 1)), FLOAT, keys, 'SCALAR', { min: [0], max: [FIGURE_CLIP_SECONDS] });
    talk.samplers.push({ input: TIMES, output: g.accessor(Float32Array.from({ length: keys * n }, (_, i) => (Math.floor(i / n) - 1 === i % n ? 1 : 0)), FLOAT, keys * n, 'SCALAR'), interpolation: 'LINEAR' });
    for (let m = 0; m < first; m += 1) talk.channels.push({ sampler: 0, target: { node: m, path: 'weights' } });
  }
  const animations = [...(channels.length > 0 ? [{ name: 'idle', samplers, channels }] : []), ...(walkChannels.length > 0 ? [{ name: 'walk', samplers: walkSamplers, channels: walkChannels }] : []), ...(talk.channels.length > 0 ? [{ name: 'talk', ...talk }] : [])];
  const bin = g.bin();
  return packGlbBytes(
    {
      asset: { version: '2.0', generator: o.generator ?? 'thirdlight test skinned figure' },
      scene: 0,
      scenes: [{ nodes: Array.from({ length: first + 1 }, (_, m) => m) }],
      nodes,
      ...(withSkin ? { skins: [{ joints: order.map((j) => first + j), inverseBindMatrices: IBM, skeleton: first }] } : {}),
      ...(spans.length > 0 ? { meshes, materials: [{ name: o.materialName ?? 'figure', pbrMetallicRoughness: { baseColorFactor: [...(o.color ?? [0.75, 0.45, 0.3]), 1], metallicFactor: 0, roughnessFactor: 0.7 } }] } : {}),
      ...(animations.length > 0 ? { animations } : {}),
      accessors: g.accessors,
      bufferViews: g.views,
      buffers: [{ byteLength: bin.length }],
    },
    bin,
  );
}
