/**
 * The far ground in the near field's edge ring: the outermost chunks the near field draws, where the far ground is
 * drawn too and shows through any gap the near ground leaves. The depth it takes there is worked out node by node as
 * the GPU does, for rays from an eye among the near chunks: behind everything the near field draws from there on along
 * the pixel's ray (its coarser surface may lie above the near ground), and in front of all that stands past the near
 * field. Put farther back than that, it let the sea behind an islet show through the islet's side.
 */
import { mulberry32 } from '@thirdlight/shared';
import { chunkGrid, FloatingOrigin, NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, NEAR_LEVEL_NONE, VOXEL_SIZE_M, type NearCoverWire } from '@thirdlight/voxel';
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { ditherThreshold } from '../packages/three-adapter/src/dither-fade';
import type { N } from '../packages/three-adapter/src/effects-tsl';
import type { RegionUploadRenderer } from '../packages/three-adapter/src/region-texture';
import { COVER_TEXEL_BYTES, FarCover } from '../packages/three-adapter/src/voxel-far-common';
import { ChunkFades, fadeClock } from '../packages/three-adapter/src/voxel-near-fades';
import { evaluate } from './support/tsl-cpu';

const TSL: N = TSLTyped;
type Vec = [number, number, number];
const grid = chunkGrid(32);
const CHUNK_M = grid.edge * VOXEL_SIZE_M;

/** A renderer that writes a volume's texels into the texture's own image, where the evaluated read finds them. */
const renderer = {
  backend: {
    device: {
      queue: {
        writeTexture: (dst: { texture: { data: Uint8Array; width: number; height: number } }, data: Uint8Array, row: { bytesPerRow: number; rowsPerImage: number }, size: { height: number; depthOrArrayLayers: number }) => {
          const { data: to, width, height } = dst.texture;
          for (let z = 0; z < size.depthOrArrayLayers; z++) for (let y = 0; y < size.height; y++) {
            const from = row.bytesPerRow * (y + row.rowsPerImage * z);
            to.set(data.subarray(from, from + row.bytesPerRow), COVER_TEXEL_BYTES * width * (y + height * z));
          }
        },
      },
    },
    get: (t: THREE.Data3DTexture) => ({ texture: t.image.data === null ? undefined : t.image }),
  },
  initTexture: (t: THREE.Data3DTexture) => {
    const { width, height, depth } = t.image;
    // (Junk where nothing is written: what lies past the cover is never read.)
    t.image = { data: new Uint8Array(COVER_TEXEL_BYTES * width * height * depth).fill(200), width, height, depth };
  },
} as unknown as RegionUploadRenderer;

/** The near field as its streamer draws it: nodes of two chunks a side, those `drawn` keeps by their middle (chunks), and their edge ring. */
function nearField(size: Vec, drawn: (middle: Vec) => boolean): { cover: FarCover; draws: (c: readonly number[]) => boolean; edge: Vec[] } {
  const draws = (c: readonly number[]): boolean => c.every((v, a) => v >= 0 && v < size[a]!) && drawn(c.map((v) => 2 * Math.floor(v / 2) + 1) as Vec);
  const cells = new Uint8Array(size[0] * size[1] * size[2]);
  const edge: Vec[] = [];
  for (let z = 0; z < size[2]; z++) for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    if (!draws([x, y, z])) continue;
    let whole = true;
    for (let k = 0; k < 27 && whole; k++) whole = draws([x + (k % 3) - 1, y + (Math.floor(k / 3) % 3) - 1, z + Math.floor(k / 9) - 1]);
    cells[x + size[0] * (y + size[1] * z)] = whole ? NEAR_COVER_HIDDEN : NEAR_COVER_EDGE;
    if (!whole) edge.push([x, y, z]);
  }
  const cover = new FarCover(grid, new FloatingOrigin({ grid }), renderer);
  cover.set({ min: [0, 0, 0], size, cells, levels: new Uint8Array(cells.length).fill(NEAR_LEVEL_NONE) });
  return { cover, draws, edge };
}

const metres = (p: readonly number[]): Vec => p.map((v) => v * CHUNK_M) as Vec;
/** How many times as far as it is a far hit is put for the frame's depth, looked at from `eye` (both in chunks), in the GPU's 32 bits. */
function putBack(cover: FarCover, eye: Vec, hit: Vec): number {
  const [x, y, z] = metres(hit);
  const away = Math.hypot(...hit.map((v, a) => v - eye[a]!)) * CHUNK_M;
  const viewZ = evaluate(cover.behindNear(TSL.vec3(x, y, z), TSL.float(-away)), Math.fround, new Map([[TSL.cameraPosition, metres(eye)]])) as number;
  return viewZ / Math.fround(-away);
}

/** Where the ray from `eye` through `hit` leaves the drawn chunks (times the hit's distance), stepped along finely; and the chunk borders it crosses on the way. */
function leaves(draws: (c: readonly number[]) => boolean, eye: Vec, hit: Vec): { at: number; crossed: number } {
  const step = 0.002 / Math.hypot(...hit.map((v, a) => v - eye[a]!));
  let was = hit.map(Math.floor);
  let crossed = 0;
  for (let at = 1; ; at += step) {
    const c = hit.map((v, a) => Math.floor(eye[a]! + (v - eye[a]!) * at));
    crossed += c.reduce((n, v, a) => n + Math.abs(v - was[a]!), 0);
    was = c;
    if (!draws(c)) return { at, crossed };
  }
}

const EYE: Vec = [11.4, 4.9, 10.7];
/** The ring round the eye, 11 chunks out and four up and down, as a world stands loaded. */
const ring = nearField([22, 10, 22], ([x, y, z]) => Math.hypot(x - EYE[0], z - EYE[2]) < 10.6 && Math.abs(y - EYE[1]) < 4);
/** Points in the edge ring's chunks, by a generator of its own. */
function* hitsIn(edge: readonly Vec[], n: number, seed: number): Generator<Vec> {
  const random = mulberry32(seed);
  for (let i = 0; i < n; i++) yield edge[Math.floor(random() * edge.length)]!.map((v) => v + 0.01 + 0.98 * random()) as Vec;
}

describe("the far ground in the near field's edge ring", () => {
  it('is put where its ray leaves the chunks the near field draws: behind all it draws there, in front of what stands past it', () => {
    let long = 0;
    let n = 0;
    for (const hit of hitsIn(ring.edge, 1500, 7)) {
      const put = putBack(ring.cover, EYE, hit);
      const { at, crossed } = leaves(ring.draws, EYE, hit);
      const far = Math.hypot(...hit.map((v, a) => v - EYE[a]!));
      n++;
      // A ray running on along the ring is followed so far and no farther: then the cover's box ends it, never sooner.
      if (crossed > 5) long++;
      else expect(Math.abs(put - at) * far * CHUNK_M, `a hit ${far.toFixed(1)} chunks away`).toBeLessThan(0.1);
      expect(put).toBeGreaterThan(at - 0.01);
    }
    expect(long / n).toBeLessThan(0.01);
  });

  it('is put no farther than the cover reaches, and back at once, where chunks are missing in it (a world still loading)', () => {
    const random = mulberry32(3);
    const there = new Map<string, boolean>();
    const holed = nearField([22, 10, 22], (m) => {
      const k = m.join();
      if (!there.has(k)) there.set(k, random() < 0.7);
      return there.get(k)!;
    });
    for (const hit of hitsIn(holed.edge, 1000, 11)) {
      const put = putBack(holed.cover, EYE, hit);
      const { at, crossed } = leaves(holed.draws, EYE, hit);
      const far = Math.hypot(...hit.map((v, a) => v - EYE[a]!));
      if (crossed <= 5) expect(Math.abs(put - at) * far * CHUNK_M).toBeLessThan(0.1);
      const end = Math.min(...hit.map((v, a) => ((v > EYE[a]! ? [22, 10, 22][a]! : 0) - EYE[a]!) / (v - EYE[a]!)));
      expect(put).toBeLessThanOrEqual(end + 1e-4);
      expect(put).toBeGreaterThanOrEqual(1);
    }
  });

  it("keeps a hit's own depth everywhere else: where the near field hides the far one, and past it", () => {
    for (const c of [[11.2, 4.5, 6.3], [4.5, 5.5, 11.1], [11.5, 4.5, -3.2], [30.5, 4.2, 9.9], [0.4, 4.5, 0.6]] as Vec[]) expect(putBack(ring.cover, EYE, c)).toBe(1);
  });

  it('hides the sea behind an islet at the edge of the near field', () => {
    // An eye 15 m over the sea, and the islet's flank 4 m up, 2 m before the border of the last chunk drawn near ahead.
    const [x, , z] = metres(EYE);
    const sea = 4 * CHUNK_M;
    const ahead = Math.min(...ring.edge.filter((c) => c[0] === Math.floor(EYE[0]) && c[1] === 4).map((c) => c[2])) * CHUNK_M;
    const hit: Vec = [x, sea + 4, ahead + 2];
    const chunks = (p: Vec): Vec => p.map((v) => v / CHUNK_M) as Vec;
    const put = putBack(ring.cover, chunks([x, sea + 15, z]), chunks(hit));
    const away = z - hit[2];
    expect((put - 1) * away, 'put at the border').toBeCloseTo(2, 2);
    // The ray meets the sea a good way behind the islet, though nearer than the near field's farthest corner.
    const toSea = 15 / (15 - 4);
    expect(toSea * away).toBeLessThan(ring.cover.reachFrom(x, sea + 15, z)!);
    expect(put).toBeLessThan(toSea);
  });
});

describe('the far ground where a near chunk fades', () => {
  const row = (x: number, n: number): NearCoverWire => ({ min: [x, 0, 0], size: [n, 1, 1], cells: new Uint8Array(n).fill(NEAR_COVER_EDGE), levels: new Uint8Array(n) });

  it('is drawn in front of the near ground at its share of the pixels, behind it at the others: all to none as a chunk comes, none to all as one goes', () => {
    let now = 40;
    const cover = new FarCover(grid, new FloatingOrigin({ grid }), renderer, undefined, true, () => now);
    cover.set(row(0, 6));
    // The last chunk ahead comes, the first behind goes.
    cover.set(row(1, 6), [[0, 0, 0]]);
    const eye: Vec = [3.5, 0.5, 0.5];
    const depth = (hit: Vec, threshold: number, normal: Vec): number => {
      const [x, y, z] = metres(hit);
      const away = Math.hypot(...hit.map((v, a) => v - eye[a]!)) * CHUNK_M;
      const memo = new Map<unknown, never>([[TSL.cameraPosition, metres(eye)], [ditherThreshold, threshold], [(cover as unknown as { clock: N }).clock, fadeClock(now)]] as unknown as [unknown, never][]);
      return -(evaluate(cover.behindNear(TSL.vec3(x, y, z), TSL.float(-away), TSL.vec3(...normal)), Math.fround, memo) as number) - away;
    };
    const share = (hit: Vec): number => Array.from({ length: 50 }, (_, i) => depth(hit, (i + 0.5) / 50, [-1, 0, 0])).filter((d) => d < -0.5).length / 50;
    const comes: Vec = [6.4, 0.5, 0.5];
    const goes: Vec = [0.6, 0.5, 0.5];
    const { fadeS } = new ChunkFades();
    for (const part of [0, 0.25, 0.5, 0.75, 1]) {
      now = 40 + part * fadeS;
      // To within the clock's tick and a pixel of the fifty.
      expect(Math.abs(share(comes) - (1 - part)), `comes, ${part} on its way`).toBeLessThanOrEqual(0.06);
      expect(Math.abs(share(goes) - part), `goes, ${part} on its way`).toBeLessThanOrEqual(0.06);
      expect(share([3.4, 0.5, 0.9]), 'a chunk that stays').toBe(0);
    }
    now = 40;
    // A surface in the very border of the chunk that comes, its ground on the far side, is that chunk's.
    expect(depth([5.999, 0.5, 0.5], 0.5, [-1, 0, 0])).toBeLessThan(-0.5);
    // In front by a metre across the surface, more where the ray grazes it, and never by much of the way.
    expect([depth(comes, 0.5, [-1, 0, 0]), depth(comes, 0.5, [0.5, Math.sqrt(0.75), 0]), depth(comes, 0.5, [0, 1, 0])].map((d) => Math.round(d * 100) / 100)).toEqual([-1, -2, -Math.round(0.08 * 2.9 * CHUNK_M * 100) / 100]);
  });
});
