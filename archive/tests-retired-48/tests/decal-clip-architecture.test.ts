/**
 * Archived in 48.4 (generated architecture and level kits removed): cases moved out of decal-clip.test.ts, where they
 * tested generated architecture or level kits only. Kept as record; not run.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as THREE from 'three';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import { describe, expect, it } from 'vitest';
import { clipDecal, type DecalClipMesh, type DecalClipReceiver } from '../packages/project-model/src/decal-clip';
import { defaultTrimSheet } from '../packages/project-model/src/trim-sheet';

describe('decal-clip.test.ts: heightfield terrain (retired)', () => {
  it('a box over a generated wall corner and its crown moulding', () => {
    const rs = room();
    // The room's corner at (8, 0, 0), looked at from inside (toward +X +Z… the corner is at the box's back), high enough for the crown.
    const r = parity(looking([7.6, 2.7, 0.4], [1, 0.1, -1], [1.2, 1, 1.5]), rs);
    expect(r.triangles).toBeGreaterThan(30);
  });
  it('a wall corner with its moulding: faces past the fade left out, the rest faded smoothly', () => {
    const rs = room();
    const box = looking([7.6, 2.7, 0.4], [1, 0.1, -1], [1.2, 1, 1.5]);
    const all = ours(box, rs);
    const faded = ours(box, rs, {});
    expect(faded.m.stats.faded).toBeGreaterThan(0);
    expect(faded.area).toBeLessThan(all.area);
    expect(faded.area).toBeGreaterThan(0);
    for (const f of faded.m.fades) expect(f >= 0 && f <= 1).toBe(true);
    // The two walls meeting at the corner are both met at ~45°: both keep the mark.
    const n = faded.n;
    let east = 0, south = 0;
    for (let i = 0; i < n.length / 3; i++) {
      if (n[i * 3]! < -0.99) east++;
      if (n[i * 3 + 2]! > 0.99) south++;
    }
    expect(east).toBeGreaterThan(0);
    expect(south).toBeGreaterThan(0);
  });
  it('a regenerated wall clips to the same bytes', () => {
    const box = looking([7.6, 2.7, 0.4], [1, 0.1, -1], [1.2, 1, 1.5]);
    const a = ours(box, room(), {}).m;
    const b = ours(box, room(), {}).m;
    for (const k of ['positions', 'normals', 'uvs', 'tangents', 'fades', 'index'] as const) expect(Buffer.from(b[k].buffer).equals(Buffer.from(a[k].buffer))).toBe(true);
  });
});
