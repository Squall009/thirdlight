/**
 * What a voxel world's two far field draws share (voxel-far-mesh.ts draws
 * nodes as meshes, voxel-far-bricks.ts ray marches them as distance
 * bricks): the depth they write past the camera's far plane, and the near
 * cover that hides them where the near field draws. Both draws write the
 * same depth for the same distance, so meshes, bricks and the near field
 * sort against each other wherever they meet.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, NEAR_LEVEL_NONE, VOXEL_SIZE_M, type ChunkGrid, type FloatingOrigin, type NearCoverWire } from '@thirdlight/voxel';

import type { N } from './effects-tsl';
import { farClipZOf, farNdcDepthOf, pushedClipZ } from './far-depth';
import { freshTexture, uploadTextureRegion, type RegionUploadRenderer } from './region-texture';
import { texelTexture3D } from './texel-texture-node';

const TSL: N = TSLTyped;
const { Fn, abs, cameraFar, cameraNear, cameraPosition, cameraProjectionMatrix, clamp, float, floor, int, ivec3, min, positionView, positionWorld, select, step, uniform, vec2, vec3, vec4 } = TSL;

/** The camera's own normalized depth (NDC z) of a distance `x` along the view axis (standard, reversed and either range alike). */
function cameraNdc(x: N): N {
  const A = cameraProjectionMatrix.element(2).z;
  const B = cameraProjectionMatrix.element(3).z;
  return A.negate().add(B.div(x));
}

/** A far draw's normalized depth (NDC z) of a point `viewZ` metres along the view axis (negative in front): far-depth.ts. */
export function farNdcDepth(viewZ: N): N {
  return farNdcDepthOf(viewZ, cameraProjectionMatrix.element(2).z, cameraProjectionMatrix.element(3).z, cameraFar);
}

/**
 * A far draw's clip position (its material's `vertexNode`): the camera's
 * projection with {@link farNdcDepth} as its depth, so a far vertex is never
 * clipped by the camera's far plane.
 */
export function farClipPosition(cover?: FarCover): N {
  return Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(positionView, 1)).toVar();
    const viewZ = cover === undefined ? positionView.z : cover.behindNear(positionWorld, positionView.z);
    return vec4(clip.x, clip.y, farClipZ(viewZ, clip.w), clip.w);
  })();
}

/** {@link farClipZOf} with the camera drawing now. */
function farClipZ(viewZ: N, w: N): N {
  return farClipZOf(viewZ, w, cameraProjectionMatrix.element(2).z, cameraProjectionMatrix.element(3).z, cameraFar);
}

/** How far behind its distance a far draw writes over ground the near field draws: a hair, so the near field's own water is in front where both are drawn. */
const OWN_DEPTH_PUSH = 1.0005;

/**
 * A far draw's clip position where some of it lies among what the near field draws: there (`onNear`, a bool node, the
 * same at a face's every corner) it writes the camera's own depth, a hair behind its place, and is hidden by the near
 * field's ground exactly where that stands in front of it; elsewhere {@link farClipPosition}'s, behind the near field
 * and level with the far one's.
 */
export function farClipPositionBeside(onNear: N): N {
  return Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(positionView, 1)).toVar();
    const own = pushedClipZ(clip.w, cameraProjectionMatrix.element(2).z, cameraProjectionMatrix.element(3).z, OWN_DEPTH_PUSH);
    return vec4(clip.x, clip.y, select(onNear, own, farClipZ(positionView.z, clip.w)), clip.w);
  })();
}

/**
 * {@link farNdcDepth} as a fragment's depth (window depth 0–1): WebGPU's NDC
 * depth is already 0–1, WebGL 2's runs −1–1 (told apart by the near plane's).
 */
export function farFragmentDepth(viewZ: N): N {
  const ndc = farNdcDepth(viewZ);
  return select(cameraNdc(cameraNear).lessThan(-0.5), ndc.mul(0.5).add(0.5), ndc);
}

/** The name a program gives the view z {@link FarCover.behindNear} answers: a program that holds it writes a depth pushed behind the near field. */
export const BEHIND_NEAR_NAME = 'farBehindNear';

/**
 * Chunks a view ray is followed through past a far hit in the near field's edge ring before the near cover's box ends
 * it instead. The ring is one chunk thick, so a ray from among the drawn chunks is out of it in one or two.
 */
const NEAR_RUN_CHUNKS = 5;

/**
 * Where a view ray leaves the near field: the ray from `eye` through `hit`, both in chunks from the near cover's corner,
 * followed from the chunk the hit lies in to the first one the near field does not draw or to the end of the cover's
 * `size` chunks. `drawn`: whether the near field draws a chunk (whole numbers from the corner; it may be asked for one
 * just past the cover, and answer either way). Answered as a multiple of the hit's distance, 1 or more: what the near
 * field draws on this ray from the hit's chunk on is nearer than that.
 *
 * One expression without a loop: the tests work out these nodes as the GPU does, and each step is made only where the
 * one before it stayed among the drawn chunks.
 */
export function nearRunEnd(eye: N, hit: N, size: N, drawn: (chunk: N) => N): N {
  const along = hit.sub(eye);
  // By axis: 1 where the ray goes up it, 0 where it goes down it.
  const up = step(vec3(0), along);
  const by = up.mul(2).sub(1);
  // An axis the ray keeps still on is given a hair of its own, so its borders lie past every other's.
  const perHit = float(1).div(along.add(by.mul(1e-6)));
  const least = (v: N): N => min(min(v.x, v.y), v.z);
  const boxEnd = least(up.mul(size).sub(eye).mul(perHit));
  let chunk = floor(hit);
  let border = chunk.add(up).sub(eye).mul(perHit);
  const left: { readonly at: N; readonly out: N }[] = [];
  for (let i = 0; i < NEAR_RUN_CHUNKS; i++) {
    const at = least(border);
    const crossed = step(border, vec3(at));
    chunk = chunk.add(by.mul(crossed));
    border = border.add(abs(perHit).mul(crossed));
    left.push({ at, out: drawn(chunk).not() });
  }
  return min(boxEnd, left.reduceRight((end, l) => select(l.out, l.at, end), boxEnd));
}

/** Bytes of a chunk in the cover's texture: what the near field hides there, then whether it draws it at level 0. */
const COVER_TEXEL_BYTES = 2;

/** The cover's texture is made in whole steps of this many chunks a side: a cover a chunk longer than the last still fits. */
const COVER_ROOM_CHUNKS = 8;

/**
 * The near cover (where the near field draws, by storage chunk: hidden
 * inside, its edge ring apart): a small 3D texture and its corner and
 * size, which a far draw's fragments test their world position against.
 *
 * While ground streams in the cover changes nearly every frame, so its
 * texture is kept and written over in one piece: a new texture a cover
 * would have every program that reads it bound anew each time. It has room
 * for more chunks than the cover; what lies past the cover's size is an
 * earlier one's and is never read.
 */
export class FarCover {
  /** By chunk from the cover's corner: red what is hidden there (1, the edge ring ½), green 1 where level 0 draws (its liquid with it). */
  private texture = coverTexture([1, 1, 1]);
  /** One node for every draw that tests the cover (its texture is the cover's). */
  private readonly node: N = texelTexture3D(this.texture);
  /** The cover's texels as last written, packed to its size (kept for the next cover). */
  private texels = new Uint8Array(COVER_TEXEL_BYTES);
  /** The cover's corner (world chunks). */
  private min: [number, number, number] = [0, 0, 0];
  private readonly at = uniform(new THREE.Vector3(0, 0, 0));
  private readonly size = uniform(new THREE.Vector3(1, 1, 1));
  /** The cover now: its corner and size (chunks), the chunks it hides the far field in, and its edge ring's. */
  state = { min: [0, 0, 0] as number[], size: [1, 1, 1] as number[], covered: 0, edge: 0 };
  /** The cover's chunks as sent (the CPU's copy, for {@link hides}). */
  private cells: Uint8Array = new Uint8Array(1);
  /** The level each of its chunks is drawn at as sent (`NearCoverWire.levels`: the CPU's copy, for {@link levelAt}). */
  private levels: Uint8Array = Uint8Array.of(NEAR_LEVEL_NONE);
  /** Changes when the cover or its place changes (what {@link hides} answers may have). */
  version = 0;
  /**
   * Whether a cover has been sent yet. Before the first, the cover answers "nothing drawn here" everywhere, which is
   * not a mask: read as one, every stamped model and plant would be first seen with no place and fade in once the
   * first cover came.
   */
  sent = false;

  /** `renderer`: what the cover's texture is written through (absent: a cover only the CPU asks). */
  constructor(
    private readonly grid: ChunkGrid,
    private readonly origin: FloatingOrigin,
    private readonly renderer?: RegionUploadRenderer,
  ) {}

  set(c: NearCoverWire): void {
    this.min = [c.min[0], c.min[1], c.min[2]];
    this.sent = true;
    this.cells = c.cells;
    this.levels = c.levels;
    const n = c.cells.length;
    if (this.texels.length < n * COVER_TEXEL_BYTES) this.texels = new Uint8Array(n * COVER_TEXEL_BYTES);
    let covered = 0;
    let edge = 0;
    for (let i = 0; i < n; i++) {
      const cell = c.cells[i];
      if (cell === NEAR_COVER_HIDDEN) covered++;
      else if (cell === NEAR_COVER_EDGE) edge++;
      // Read normalized: 255 is 1 and 128 is ½.
      this.texels[i * COVER_TEXEL_BYTES] = cell === NEAR_COVER_HIDDEN ? 255 : cell === NEAR_COVER_EDGE ? 128 : 0;
      this.texels[i * COVER_TEXEL_BYTES + 1] = c.levels[i] === 0 ? 255 : 0;
    }
    if (this.renderer !== undefined) this.write(this.renderer, c.size);
    this.state = { min: [...c.min], size: [...c.size], covered, edge };
    (this.size.value as THREE.Vector3).set(c.size[0], c.size[1], c.size[2]);
    this.place();
  }

  /** The texels of a cover of `size` chunks sent, into a larger texture first where they outgrow it. */
  private write(renderer: RegionUploadRenderer, size: readonly [number, number, number]): void {
    const room = this.texture.image as { readonly width: number; readonly height: number; readonly depth: number };
    if (size[0] > room.width || size[1] > room.height || size[2] > room.depth) {
      const grown = (has: number, needs: number): number => Math.max(has, Math.ceil(needs / COVER_ROOM_CHUNKS) * COVER_ROOM_CHUNKS);
      const old = this.texture;
      this.texture = coverTexture([grown(room.width, size[0]), grown(room.height, size[1]), grown(room.depth, size[2])]);
      (this.node as unknown as { value: THREE.Texture }).value = this.texture;
      old.dispose();
    }
    uploadTextureRegion(renderer, this.texture, this.texels, { x: 0, y: 0, z: 0, width: size[0], height: size[1], depth: size[2] }, COVER_TEXEL_BYTES);
  }

  /** After a floating-origin re-base: the cover's corner again. */
  place(): void {
    const o = this.origin.origin;
    const e = this.grid.edge;
    (this.at.value as THREE.Vector3).set((this.min[0] * e - o.x) * VOXEL_SIZE_M, (this.min[1] * e - o.y) * VOXEL_SIZE_M, (this.min[2] * e - o.z) * VOXEL_SIZE_M);
    this.version++;
  }

  /**
   * Whether a world box (metres, min xyz and max xyz) lies wholly in chunks where the near field hides the far
   * field: every far fragment of a node in it would be discarded there (the CPU twin of {@link covered}).
   */
  hides(lo: ArrayLike<number>, hi: ArrayLike<number>): boolean {
    if (this.state.covered === 0) return false;
    const at = this.at.value as THREE.Vector3;
    const chunkM = this.grid.edge * VOXEL_SIZE_M;
    const size = this.state.size;
    const from = [0, 0, 0];
    const to = [0, 0, 0];
    const origin = [at.x, at.y, at.z];
    for (let a = 0; a < 3; a++) {
      from[a] = Math.floor((lo[a]! - origin[a]!) / chunkM);
      // A box ending on a chunk's face reaches no further.
      to[a] = Math.ceil((hi[a]! - origin[a]!) / chunkM) - 1;
      if (from[a]! < 0 || to[a]! >= size[a]! || to[a]! < from[a]!) return false;
    }
    for (let z = from[2]!; z <= to[2]!; z++) for (let y = from[1]!; y <= to[1]!; y++) for (let x = from[0]!; x <= to[0]!; x++) if (this.cells[x + size[0]! * (y + size[1]! * z)] !== NEAR_COVER_HIDDEN) return false;
    return true;
  }

  /**
   * The farthest the near field draws from a position in the cover's own frame (metres; its view's, which for a
   * structure grid is the grid's, not the page's): the cover's farthest corner from it; null before a cover with
   * chunks in it is sent.
   */
  reachFrom(x: number, y: number, z: number): number | null {
    if (this.state.covered === 0 && this.state.edge === 0) return null;
    const at = this.at.value as THREE.Vector3;
    const chunkM = this.grid.edge * VOXEL_SIZE_M;
    const size = this.state.size;
    const far = (p: number, lo: number, n: number): number => Math.max(Math.abs(p - lo), Math.abs(p - (lo + n * chunkM)));
    return Math.hypot(far(x, at.x, size[0]!), far(y, at.y, size[1]!), far(z, at.z, size[2]!));
  }

  /**
   * The level the near field draws the chunk at a page position (metres) at, as last sent: 0, 1, 2, …, or null where it
   * draws none (outside its box, or a chunk the far field draws). The CPU twin of what {@link drawn} reads, for what is drawn
   * instead of a chunk's cells (a stamped object's model).
   */
  levelAt(x: number, y: number, z: number): number | null {
    const at = this.at.value as THREE.Vector3;
    const chunkM = this.grid.edge * VOXEL_SIZE_M;
    const size = this.state.size;
    const cx = Math.floor((x - at.x) / chunkM);
    const cy = Math.floor((y - at.y) / chunkM);
    const cz = Math.floor((z - at.z) / chunkM);
    if (cx < 0 || cy < 0 || cz < 0 || cx >= size[0]! || cy >= size[1]! || cz >= size[2]!) return null;
    const v = this.levels[cx + size[0]! * (cy + size[1]! * cz)]!;
    return v === NEAR_LEVEL_NONE ? null : v;
  }

  /** A world position (metres) in chunks from the cover's corner. */
  private chunks(world: N): N {
    return world.sub(this.at).div(float(this.grid.edge * VOXEL_SIZE_M));
  }

  /** The cover's texel of a chunk (whole numbers from its corner), the nearest one's outside it: red ½ in the edge ring and 1 where the far field is hidden, green 1 where level 0 draws. */
  private nearest(chunk: N): N {
    const at = clamp(chunk, vec3(0), this.size.sub(1));
    return this.node.load(ivec3(int(at.x), int(at.y), int(at.z))).rg;
  }

  /** The cover's texel at a place in chunks from its corner ({@link nearest}), 0 outside it. */
  private texel(place: N): N {
    const c = floor(place).toVar();
    const inside = c.x.greaterThanEqual(0).and(c.y.greaterThanEqual(0)).and(c.z.greaterThanEqual(0)).and(c.x.lessThan(this.size.x)).and(c.y.lessThan(this.size.y)).and(c.z.lessThan(this.size.z));
    return select(inside, this.nearest(c), vec2(0));
  }

  /**
   * What the near field draws of the chunk a world position (metres) lies in, told by one read (bool nodes; called
   * inside an `Fn`, before any branch on them): its ground, at any level and in its edge ring too, and its liquid,
   * which it draws at level 0 alone.
   */
  drawn(world: N): { readonly ground: N; readonly liquid: N } {
    const texel = this.texel(this.chunks(world)).toVar();
    return { ground: texel.r.greaterThan(0.25), liquid: texel.g.greaterThan(0.75) };
  }

  /** Whether a piece of ground (metres, its corners' world x and z) reaches into the cover's box (a bool node). */
  meets(lo: N, hi: N): N {
    const chunkM = float(this.grid.edge * VOXEL_SIZE_M);
    const end = this.at.add(this.size.mul(chunkM));
    return hi.x.greaterThan(this.at.x).and(hi.y.greaterThan(this.at.z)).and(lo.x.lessThan(end.x)).and(lo.y.lessThan(end.z));
  }

  /** Whether a world position (metres) lies where the near field hides the far field (a bool node). */
  covered(world: N): N {
    return this.texel(this.chunks(world)).r.greaterThan(0.75);
  }

  /**
   * A far point's view z (negative in front) for its depth: in the near field's edge ring, as far as the pixel's ray
   * runs on among the chunks the near field draws ({@link nearRunEnd}), so every near fragment there is in front of it
   * and the far field shows only through a gap, though its coarser surface may lie above the near one. No farther than
   * that: what stands behind the near field (the open sea, water, a model) stays behind the far ground in the gap. Only
   * for a depth the near field is tested against (the frame's): a depth that sorts far hits among themselves takes a
   * hit's own, as the far ground behind the edge ring does.
   */
  behindNear(world: N, viewZ: N): N {
    const hit = this.chunks(world).toVar();
    const v = this.texel(hit).r;
    const end = nearRunEnd(this.chunks(cameraPosition), hit, this.size, (chunk) => this.nearest(chunk).r.greaterThan(0.25));
    return select(v.greaterThan(0.25).and(v.lessThan(0.75)), viewZ.mul(end), viewZ).toVar(BEHIND_NEAR_NAME);
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** A cover's texture with room for `size` chunks, made on the GPU with no data (zeros) and written a cover at a time. */
function coverTexture(size: readonly [number, number, number]): THREE.Data3DTexture {
  const t = new THREE.Data3DTexture(null, size[0], size[1], size[2]);
  t.format = THREE.RGFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.unpackAlignment = 1;
  t.generateMipmaps = false;
  t.name = 'near cover';
  t.source.dataReady = false;
  return freshTexture(t);
}
