/**
 * Opt-in (TL_PERF=1): what a run's start costs the 3D physics port on a large
 * world, without a browser. Every run, the first included, rebuilds the
 * world from the colliders the port holds (`restartWorld`), so its time is
 * paid at the first step and at every restart, and the port keeps what it
 * needs to rebuild for the life of the world.
 *
 *   TL_PERF=1 node --expose-gc node_modules/vitest/vitest.mjs run tests/perf/run-start.test.ts
 *
 * The world: 512 × 512 m of stepped hills as plain triangle meshes (1,024
 * pieces of 16 × 16 m, four 8 m boxes of 1–5 m each, every face kept) and a
 * 4 × 4 ground of 257² heights at 1 m (16 heightfields), all at once (a streamed
 * world holds only its collision ring's share), made as the runtime makes it
 * (`physics3DConfigOf`). Measured: the port's creation, the first run's start
 * (the first build), a restart (median of 5), and the JS heap the port keeps
 * once the caller let go of its colliders. The numbers go to
 * ~/.cache/thirdlight-perf/run-start.jsonl and the phase plan's progress table.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import { physics3DConfigOf } from '@thirdlight/runtime';

const ON = process.env['TL_PERF'] === '1';
function record(line: string): void {
  console.log(line);
  const dir = join(process.env['TL_PERF_ROOT'] ?? join(homedir(), '.cache', 'thirdlight-perf'));
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'run-start.jsonl'), `${new Date().toISOString()} ${line}\n`);
}
type Any = any;
const gc = (globalThis as { gc?: () => void }).gc;
const heapMiB = (): number => {
  gc?.();
  gc?.();
  return Math.round((process.memoryUsage().heapUsed / 1048576) * 10) / 10;
};

const SIDE = 512;
/** An axis-aligned box's 12 triangles, appended to `v`/`ix`. */
function pushBox(v: number[], ix: number[], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
  const b = v.length / 3;
  for (const [x, y, z] of [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] as const) v.push(x, y, z);
  for (const t of [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]) ix.push(b + t);
}

/** The stepped hills as one triangle mesh per 16 m piece (8 m columns of 1–5 m). */
function hillColliders(): Any[] {
  const out: Any[] = [];
  for (let cx = 0; cx < SIDE / 16; cx++)
    for (let cz = 0; cz < SIDE / 16; cz++) {
      const v: number[] = [];
      const ix: number[] = [];
      for (let x = cx * 16; x < cx * 16 + 16; x += 8) for (let z = cz * 16; z < cz * 16 + 16; z += 8) pushBox(v, ix, x, 0, z, x + 8, 1 + (((x * 7 + z * 13) >> 5) % 5), z + 8);
      out.push({ entityId: `hills-0001#${cx},${cz}`, shape: { type: 'mesh', vertices: new Float32Array(v), indices: new Uint32Array(ix) }, position: { x: 600, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });
    }
  return out;
}

/** Rolling ground as heightfields (the shape voxel ground collides as), 4 × 4 squares of 256 cells a metre apart. */
function groundColliders(): Any[] {
  const out: Any[] = [];
  const s = 257;
  for (let tx = 0; tx < 4; tx++)
    for (let tz = 0; tz < 4; tz++) {
      // Heights column by column (the port's order), from -64 m over a 256 m range as the old 16-bit tiles were.
      const heights = new Float32Array(s * s);
      for (let x = 0, o = 0; x < s; x++) for (let z = 0; z < s; z++, o++) heights[o] = -64 + ((20000 + 8000 * Math.sin((tx * 256 + x) / 37) * Math.cos((tz * 256 + z) / 53)) / 65535) * 256;
      out.push({ entityId: `ground-0001#${tx},${tz}`, shape: { type: 'heightfield', cellsX: s - 1, cellsZ: s - 1, cellX: 1, cellZ: 1, heights }, position: { x: tx * 256, y: 0, z: tz * 256 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });
    }
  return out;
}

describe.skipIf(!ON)('run start on a large 3D world', () => {
  it('measures the rebuild and what the port keeps for it', async () => {
    const base = heapMiB();
    let statics: Any[] | null = [...hillColliders(), ...groundColliders()];
    const triangles = statics.filter((s) => s.shape.type === 'mesh').reduce((n, s) => n + s.shape.indices.length / 3, 0);
    const withSpecs = heapMiB();
    let t0 = performance.now();
    const player = { id: 'player-0001', components: { transform: { position: [10, 40, 10], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, controller: {} } };
    const made = await createPhysicsPort3D({ ...(physics3DConfigOf([player] as Any, { gravity_y: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 }) as Any), statics });
    const create = performance.now() - t0;
    if (!made.ok) throw new Error(JSON.stringify(made.error));
    const port = made.port;
    const colliders = statics.length;
    statics = null;
    // The first run's start: a world made for a run builds its statics here, once.
    t0 = performance.now();
    port.restartWorld();
    const firstStart = performance.now() - t0;
    const kept = heapMiB();
    const rebuilds: number[] = [];
    for (let i = 0; i < 5; i++) {
      t0 = performance.now();
      port.restartWorld();
      rebuilds.push(performance.now() - t0);
    }
    rebuilds.sort((a, b) => a - b);
    const afterRebuilds = heapMiB();
    const line = JSON.stringify({ colliders, triangles, specsMiB: Math.round((withSpecs - base) * 10) / 10, createMs: Math.round(create), firstStartMs: Math.round(firstStart), restartMs: Math.round(rebuilds[2]!), restartMinMs: Math.round(rebuilds[0]!), portKeepsMiB: Math.round((kept - base) * 10) / 10, afterRestartsMiB: Math.round((afterRebuilds - base) * 10) / 10, gc: gc !== undefined });
    record(line);
    expect(rebuilds.length).toBe(5);
    port.dispose();
  }, 600_000);
});
