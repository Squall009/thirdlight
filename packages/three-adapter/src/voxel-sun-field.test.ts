/**
 * The sun field's frame against its slice and the camera's speed, counted (no GPU: the march's dispatch and copy go
 * to a renderer that counts them; times are given, never read from the clock):
 *
 * - with the slice spent before anything is done, a frame still does one piece of work, the march's row or (when the
 *   last frame composed none) a tile in its place, never two;
 * - while the march's program is being built no row is marched and tiles are composed all the same, and no column reads
 *   as shaded before every row was marched once;
 * - past the streamer's level-0 speed the near window stays where it was (a frame repeating the last pose does not let
 *   it go), composes nothing and reads as no window (the march skips it), and a far node drawn over far tiles already
 *   composed leaves them waiting; once the camera has stopped for the
 *   streamer's stop time it comes to the camera, composes what entered within the slice, its lines
 *   are marched again, and it holds the same tops as a field that never travelled;
 * - players near each other share a field round the middle between them; one who goes far off gets another, which goes
 *   on from what that one holds and is what lit programs read while that player's picture is drawn.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { DISTANCE_BRICK_INSIDE, SkyColumns, STREAM_DETAIL_SPEED, STREAM_STOPPED_MS, type FarBricks } from '@thirdlight/voxel';

import { computeTestRenderer } from './compute-device-fixture';
import type { N } from './effects-tsl';
import { eyesAt, moveEye } from './eyes-fixture';
import { unchangedDraw } from './reading-draw-fixture';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { registerSunField, SUN_FIELD_SOFT_COVER_KEY, SunField, sunFieldCover, SunFieldHost, SunFieldLight, type SunFieldFollow, type SunFieldRenderer } from './voxel-sun-field';

const { Fn, normalWorldGeometry, positionWorld, vec3 } = TSL as N;

const EDGE = 32;
const VOXEL_M = 0.5;
const DIR = new THREE.Vector3(0.3, -1, 0.2).normalize();

/** Sky heights over chunk columns −40 … 40 (a ground that steps from column to column). */
function skies(): SkyColumns {
  const s = new SkyColumns(EDGE);
  const wires = [];
  for (let cx = -40; cx <= 40; cx++) {
    for (let cz = -40; cz <= 40; cz++) {
      const h = new Int16Array(EDGE * EDGE);
      for (let i = 0; i < h.length; i++) h[i] = 40 + (((cx * 7 + cz * 3 + (i >> 5)) & 31) as number);
      wires.push({ cx, cz, heights: h });
    }
  }
  s.apply(wires);
  return s;
}

/** A far node solid through (its tops at its top), no samples needed. */
const SOLID_NODE = { side: 4, bricks: new Int32Array(64).fill(DISTANCE_BRICK_INSIDE), samples: new Uint8Array(0), looks: new Uint16Array(0), blocks: new Uint8Array(0) } as unknown as FarBricks;

function counting(): SunFieldRenderer & { computes: number; copies: number } {
  const r = {
    computes: 0,
    copies: 0,
    compute: () => {
      r.computes++;
    },
    copyTextureToTexture: () => {
      r.copies++;
    },
  };
  return r;
}

/** Frames, each with a slice of `tiles` readings of `more()`, until no tile waits in either window (capped). */
function settle(f: SunField, r: SunFieldRenderer, tiles: number): number {
  let frames = 0;
  while ((f.near.waiting > 0 || f.far.window.waiting > 0) && frames < 10_000) {
    let left = tiles;
    f.frame(() => left-- > 0, r);
    frames++;
  }
  return frames;
}

describe('the sun field a frame', () => {
  const sky = skies();

  it('with the slice spent, does one piece of work a frame: the row, or a tile in its place when the last frame composed none', () => {
    const f = new SunField(EDGE, VOXEL_M, () => [sky]);
    f.setSteps(12);
    const r = counting();
    f.follow(0, 0, DIR, 100, 0);
    const waiting = f.near.waiting + f.far.window.waiting;
    expect(waiting).toBe(2 * 32 * 32);
    for (let i = 0; i < 21; i++) f.frame(() => false, r);
    // Frame 1 has nothing to march yet and composes one tile; then a row and a tile frame about (never both in one).
    expect(r.computes).toBe(10);
    expect(r.copies).toBe(10);
    expect(f.stats.nearTiles + f.stats.farTiles).toBe(11);
    expect(f.near.waiting + f.far.window.waiting).toBe(waiting - 11);
  });

  it('composes tiles while the program of the march is built, and has lines to read once every row was marched', async () => {
    const f = new SunField(EDGE, VOXEL_M, () => [sky]);
    f.setSteps(12);
    const r = computeTestRenderer(false);
    const known = (): number[] => [f.nearRect, f.farRect].map((u) => (u.value as THREE.Vector4).w);
    f.follow(0, 0, DIR, 100, 0);
    expect(known()).toEqual([0, 0]);
    for (let i = 0; i < 10; i++) f.frame(() => false, r as unknown as SunFieldRenderer);
    // The slice spent, each frame composes its one tile: the pass takes none of them.
    expect([f.stats.nearTiles + f.stats.farTiles, r.ran.length]).toEqual([10, 0]);
    settle(f, r as unknown as SunFieldRenderer, 4096);
    expect([f.stats.rows, f.marching, r.ran.length]).toEqual([0, 32, 0]);
    // The tops are known, no line is.
    expect(known()).toEqual([1, 1]);
    await r.built();
    for (let i = 0; i < 31; i++) f.frame(() => true, r as unknown as SunFieldRenderer);
    expect([f.stats.rows, ...known()]).toEqual([31, 1, 1]);
    f.frame(() => true, r as unknown as SunFieldRenderer);
    expect([f.stats.rows, f.marching, ...known()]).toEqual([32, 0, 2, 2]);
    f.dispose();
  });

  it('past the level-0 speed the near window stays; after the stop it comes, composes in slices and holds what a field that never moved holds', () => {
    const f = new SunField(EDGE, VOXEL_M, () => [sky]);
    f.setSteps(12);
    const r = counting();
    let t = 0;
    let x = 0;
    f.follow(x, 0, DIR, 100, t);
    settle(f, r, 4096);
    const tileX = f.near.tileX;
    const near = f.stats.nearTiles;
    // 150 m/s at 30 frames a second, 2 s less the frames that repeat a pose: 240 m, 15 of the near window's 16 m tiles.
    expect(150).toBeGreaterThan(STREAM_DETAIL_SPEED * VOXEL_M);
    for (let i = 0; i < 60; i++) {
      t += 1000 / 30;
      // Every fifth frame shows the last frame's pose again (the simulation's step had not come): not a stop.
      if (i % 5 !== 4) x += 5;
      else x += 0;
      f.follow(x, 0, DIR, 100, t);
      // A far node drawn over far tiles composed before: they wait for the let-go.
      if (i === 10) f.farAdded('node', { level: 3, nx: 0, ny: 0, nz: 0 }, SOLID_NODE);
      f.frame(() => true, r);
      expect(f.held).toBe(true);
      // Held, the near window reads as none (the march skips its columns; lit points read the far window).
      expect((f.nearRect.value as THREE.Vector4).w).toBe(0);
    }
    expect(f.near.tileX).toBe(tileX);
    expect(f.stats.nearTiles).toBe(near);
    expect(f.far.held).toBe(1);
    expect(f.stats.heldFrames).toBe(60);
    // The far window kept following (its 128 m tiles: two columns of them entered).
    expect(f.far.window.tileX).toBe(Math.floor(x / 128) - 16);
    // Stopped: held while the camera has been still for less than the streamer's stop time, then let go.
    const stoppedAt = t;
    for (t += 1000 / 30; t - stoppedAt < STREAM_STOPPED_MS + 1000 / 30; t += 1000 / 30) {
      expect(f.held).toBe(true);
      f.follow(x, 0, DIR, 100, t);
    }
    expect(f.held).toBe(false);
    expect(f.far.held).toBe(0);
    expect(f.near.tileX).toBe(Math.floor(x / 16) - 16);
    // Read again, its lines too: every row was marched before.
    expect((f.nearRect.value as THREE.Vector4).w).toBe(2);
    expect(f.marching).toBe(32);
    const entered = f.near.waiting;
    expect(entered).toBe(15 * 32);
    // 64 tiles a frame (the slice), nearest first: done within the frames that takes.
    const frames = settle(f, r, 64);
    expect(frames).toBeLessThanOrEqual(Math.ceil(entered / 64) + 1);
    expect(f.stats.nearTiles - near).toBe(entered);
    // The same tops as a field that went straight there.
    const g = new SunField(EDGE, VOXEL_M, () => [sky]);
    g.setSteps(12);
    g.follow(x, 0, DIR, 100, 0);
    settle(g, counting(), 4096);
    expect(g.near.tileX).toBe(f.near.tileX);
    let differ = 0;
    for (let i = 0; i < f.near.data.length; i++) if (f.near.data[i] !== g.near.data[i]) differ++;
    expect(differ).toBe(0);
    expect(f.probe([x + 3, 30, 7]).near).toBe(g.probe([x + 3, 30, 7]).near);
    expect(f.near.topAt(x + 3, 7)).toBeGreaterThan(19);
  });
});

describe('the sun fields of several players', () => {
  const sky = skies();
  type Counted = ReturnType<typeof counting>;

  function hosted(r: Counted = counting()) {
    const scene = new THREE.Scene();
    const link: { sunField?: SunFieldFollow | null } = {};
    const bytes = { page: () => 0, gpu: () => 0 };
    const host = new SunFieldHost(scene, link, EDGE, VOXEL_M, () => [sky], () => r, {
      hide: () => () => undefined,
      bytes: (page, gpu) => {
        Object.assign(bytes, { page, gpu });
        return () => undefined;
      },
    });
    host.setTier(12);
    const work = (frames: number): void => {
      for (let i = 0; i < frames; i += 1) host.frame(() => true);
    };
    return { host, link, bytes, r, work };
  }

  /** What lit programs read now: where the near window lies, what is known of it, and whose lines and tops. */
  const read = (host: SunFieldHost) => {
    const { nearRect, heights, shade } = host.field as unknown as { nearRect: { value: THREE.Vector4 }; heights: { value: unknown }; shade: { value: unknown } };
    const { x, y, w } = nearRect.value;
    const of = host.fields.all.findIndex((f) => f.buffer === heights.value);
    return { at: [x, y], known: w, of, same: (host.fields.all[of] as unknown as { shadeRead: unknown }).shadeRead === shade.value };
  };

  it('are one round the middle between them, as far as its far window helps out, and two past that', () => {
    const { host, link } = hosted();
    const eyes = eyesAt([0, 0, 0], [200, 0, 0]);
    host.follow(eyes, DIR, 100, 0);
    expect(host.fields.all).toHaveLength(1);
    // The near window (32 tiles of 16 m) round (100, 0).
    expect(host.field.near.origin).toEqual([6 * 16 - 256, -256]);
    moveEye(eyes[1]!, 300);
    host.follow(eyes, DIR, 100, 10_000);
    expect(host.fields.all.map((f) => f.near.origin)).toEqual([[-256, -256], [18 * 16 - 256, -256]]);
    expect(link.sunField).toBe(host);
    host.dispose();
    expect(link.sunField).toBe(null);
  });

  it('the one who went off reads what the shared one held at once, and then what a field of their own there holds', () => {
    const { host, r, work } = hosted();
    const eyes = eyesAt([0, 0, 0], [250, 0, 0]);
    host.follow(eyes, DIR, 100, 0);
    host.field.farAdded('node', { level: 3, nx: 0, ny: 0, nz: 0 }, SOLID_NODE);
    work(40);
    expect(host.due).toBe(false);
    const { computes, copies } = r;
    const topOf = (f: SunField): number => f.near.topAt(260, 7);
    const top = topOf(host.field);
    expect(top).toBeGreaterThan(19);
    moveEye(eyes[1]!, 300);
    host.follow(eyes, DIR, 100, 10_000);
    const other = host.fields.all[1]!;
    // Its lines are copied, none is marched yet; where the shared window was, the tops are there.
    expect([r.computes - computes, r.copies - copies]).toEqual([0, 1]);
    expect([topOf(other), other.far.count]).toEqual([top, 1]);
    host.enter(eyes[1]!);
    expect(read(host)).toEqual({ at: other.near.origin, known: 2, of: 1, same: true });
    host.enter(eyes[0]!);
    expect(read(host)).toEqual({ at: host.field.near.origin, known: 2, of: 0, same: true });
    // Each marches its lines again, one row of one of them a frame (all of them once more after what entered was composed, with the first).
    const before = r.computes;
    work(10);
    expect([r.computes - before, host.field.marching, other.marching]).toEqual([10, 32 - 4, 32 - 4]);
    work(60);
    expect(host.due).toBe(false);
    // Another node, and another sky: both hear of them.
    host.field.farAdded('later', { level: 3, nx: 1, ny: 0, nz: 0 }, SOLID_NODE);
    host.skyChanged([{ cx: 8, cz: 0 }]);
    expect(host.fields.all.map((f) => f.waiting.map((n) => n > 0))).toEqual([[true, true], [true, true]]);
    work(80);
    const alone = new SunField(EDGE, VOXEL_M, () => [sky]);
    alone.setSteps(12);
    alone.follow(300, 0, DIR, 100, 0);
    alone.farAdded('node', { level: 3, nx: 0, ny: 0, nz: 0 }, SOLID_NODE);
    alone.farAdded('later', { level: 3, nx: 1, ny: 0, nz: 0 }, SOLID_NODE);
    settle(alone, counting(), 4096);
    let differ = 0;
    for (const w of ['near', 'far'] as const) {
      const [a, b] = [other, alone].map((f) => (w === 'near' ? f.near : f.far.window));
      expect(a!.origin).toEqual(b!.origin);
      for (let i = 0; i < a!.data.length; i += 1) if (a!.data[i] !== b!.data[i]) differ += 1;
    }
    expect(differ).toBe(0);
    alone.dispose();
    host.dispose();
  });

  it('a window is held for speed only where all who share it are that fast, and not where a player comes to it from far off', () => {
    const { host } = hosted();
    const eyes = eyesAt([0, 0, 0], [20, 0, 0]);
    host.follow(eyes, DIR, 100, 0);
    // The second is there at once, a hundred metres on: the middle between them moved, neither did for the first.
    moveEye(eyes[1]!, 120);
    host.follow(eyes, DIR, 100, 16);
    expect([host.field.held, host.field.near.origin[0]]).toEqual([false, 3 * 16 - 256]);
    for (const c of eyes) moveEye(c, c.position.x + 10);
    host.follow(eyes, DIR, 100, 32);
    expect(host.field.held).toBe(true);
    host.dispose();
  });

  it('count the memory of each, and the far field\'s tops once', () => {
    const { host, bytes, work } = hosted();
    const eyes = eyesAt([0, 0, 0], [300, 0, 0]);
    host.follow([eyes[0]!], DIR, 100, 0);
    host.field.farAdded('node', { level: 3, nx: 0, ny: 0, nz: 0 }, SOLID_NODE);
    work(2);
    const [page, gpu] = [bytes.page(), bytes.gpu()];
    host.follow(eyes, DIR, 100, 16);
    work(2);
    expect([bytes.page() - page, bytes.gpu()]).toEqual([host.field.buffer.array.byteLength, 2 * gpu]);
    host.dispose();
  });

  it('give a draw of a plain material the other field\'s lines once, and none is looked at while there is one field', () => {
    registerSunField();
    const { host } = hosted();
    const eyes = eyesAt([0, 0, 0], [300, 0, 0]);
    const light = new SunFieldLight(host.field);
    const draw = unchangedDraw(new THREE.MeshStandardNodeMaterial(), [light]);
    const unlit = unchangedDraw(new THREE.MeshStandardNodeMaterial());
    const { FULL } = THREE.RenderObjectRefreshType;
    const full = (): boolean[] => [draw(), unlit()].map((r) => r === FULL);
    host.follow([eyes[1]!], DIR, 100, 0);
    expect(full()).toEqual([true, true]);
    host.enter(eyes[1]!);
    expect([full(), host.field.further]).toEqual([[false, false], false]);
    // Its picture goes to a field of its own, and back.
    host.follow(eyes, DIR, 100, 16);
    host.enter(eyes[1]!);
    expect([full(), full()]).toEqual([[true, false], [false, false]]);
    moveEye(eyes[1]!, 0);
    host.follow(eyes, DIR, 100, 32);
    host.enter(eyes[1]!);
    expect([full(), full()]).toEqual([[true, false], [false, false]]);
    host.dispose();
  });
});

describe('the roof read in a program', () => {
  it('takes no slope between pixels in the vertex stage of a flat-shaded draw (a model without normals)', () => {
    registerSunField();
    const errorsOf = (flatShading: boolean): string => {
      const scene = litScene();
      scene.add(new SunFieldLight(new SunField(EDGE, VOXEL_M, () => [])));
      const material = new THREE.MeshStandardNodeMaterial({ flatShading });
      let read = false;
      material.colorNode = Fn((builder: unknown) => {
        const cover = sunFieldCover(builder, positionWorld, normalWorldGeometry, 64);
        read = cover !== null;
        return vec3(cover ?? 0);
      })();
      const logged: string[] = [];
      const error = console.error;
      console.error = (...a: unknown[]) => void logged.push(String(a[0]));
      try {
        const wgsl = wgslOf(wgslRenderer(), scene, new THREE.Mesh(new THREE.BoxGeometry(), material));
        expect(wgsl).toContain('tlSunCovered');
      } finally {
        console.error = error;
      }
      expect(read).toBe(true);
      return logged.join('\n');
    };
    expect(errorsOf(false)).toBe('');
    expect(errorsOf(true)).toBe('');
  });

  it('goes over from column to column where a draw\'s vertices stand closer than they do', () => {
    registerSunField();
    const columnsRead = (soft: boolean): number => {
      const scene = litScene();
      scene.add(new SunFieldLight(new SunField(EDGE, VOXEL_M, () => [])));
      const material = new THREE.MeshBasicNodeMaterial();
      material.lights = true;
      material.userData[SUN_FIELD_SOFT_COVER_KEY] = soft;
      material.colorNode = Fn((builder: unknown) => vec3(sunFieldCover(builder, positionWorld, normalWorldGeometry, 64)))();
      return wgslOf(wgslRenderer(), scene, new THREE.Mesh(new THREE.BoxGeometry(), material)).match(/value\[/g)?.length ?? 0;
    };
    const [hard, soft] = [columnsRead(false), columnsRead(true)];
    // The eye's two and the far window's one either way; the near window's one under the vertex, or the four round it.
    expect([hard, soft]).toEqual([4, 7]);
  });
});
