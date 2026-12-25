import { mulberry32 } from '@thirdlight/shared';
import { PROBE_FILLED, PROBE_VALIDITY_THRESHOLD } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { packLiveBrick } from './live-brick-pack';
import { packProbeTexels } from './probe-artifact';
import { brickSide, PROBE_BRICK_SIDE, ProbeMarks } from './probe-bricks';
import { packProbeTile, PROBE_BRICK_HALVES } from './probe-pack';
import { PROBE_NEVER_LIT } from './probe-weights';
import { edgeWalls, LiveProbes, PROBE_AXES_AT, PROBE_FLOATS, PROBE_MOVED_AT, PROBE_UPDATES_AT, PROBE_VALIDITY_AT } from './surface-probes';

const SPACING = 1;
const POINTS = PROBE_BRICK_SIDE ** 3;
const SLICE = PROBE_BRICK_SIDE * PROBE_BRICK_SIDE * 4;
const SLICES = PROBE_BRICK_HALVES / SLICE;

/** Probes round a few bricks' marks, some of them inside a block, with records of every kind. */
function lit(): LiveProbes {
  const r = mulberry32(8);
  const side = brickSide(SPACING, 0);
  const marks = new ProbeMarks(SPACING);
  for (let x = 0; x < 3; x += 1) marks.mark([x * side + 1, 1, 1], [x * side + 1, 1, 1], 0);
  const live = new LiveProbes(SPACING, 1);
  live.place({ key: 'a', geometry: () => ({ marks: marks.finish(), solid: { solid: (p) => p[0]! > 3.5 && p[0]! < 5.5 && p[1]! < 1.5 } }) });
  for (let i = 0; i < live.count; i += 1) {
    const at = i * PROBE_FLOATS;
    for (let k = 0; k < 12; k += 1) live.state[at + k] = (r() * 2 - 0.3) * 4;
    live.state[at + PROBE_VALIDITY_AT] = r() < 0.15 ? 1 : PROBE_VALIDITY_THRESHOLD / 2;
    live.state[at + PROBE_MOVED_AT] = r() < 0.15 ? 1 : 0;
    // One never lit yet, among those that are.
    live.state[at + PROBE_UPDATES_AT] = !live.probeLit(i) || r() < 0.1 ? 0 : 3;
    for (let k = 0; k < 6; k += 1) live.state[at + PROBE_AXES_AT + k] = r() < 0.4 ? 0 : r() * 2 * brickSide(SPACING, 1);
  }
  return live;
}

/** Brick `gi`'s texels by the way a baked tile takes: its probes' light, validity and walls into a file's samples, and those packed. */
function baked(live: LiveProbes, gi: number): { data: Uint16Array; light: boolean[] } {
  const g = live.grids[gi]!;
  const probes = [...live.lattice.subarray(g.at, g.at + POINTS)];
  const rec = (i: number, k: number): number => live.state[i * PROBE_FLOATS + k]!;
  const light = probes.map((i) => rec(i, PROBE_UPDATES_AT) >= 1);
  const sh = new Float32Array(POINTS * 27);
  probes.forEach((i, l) => sh.set(live.state.subarray(i * PROBE_FLOATS, i * PROBE_FLOATS + 12), l * 27));
  const validity = Float32Array.from(probes, (i) => (rec(i, PROBE_VALIDITY_AT) > PROBE_VALIDITY_THRESHOLD ? PROBE_FILLED : rec(i, PROBE_MOVED_AT) > 0 ? 0.5 : 1));
  const along = new Float32Array(POINTS * 6);
  probes.forEach((i, l) => along.set(live.state.subarray(i * PROBE_FLOATS + PROBE_AXES_AT, i * PROBE_FLOATS + PROBE_AXES_AT + 6), l * 6));
  const walls = new Float32Array(POINTS * 6);
  edgeWalls(g, along, walls);
  return { data: packProbeTile({ resolution: [...g.resolution] }, packProbeTexels(sh, validity, walls).samples, validity).data, light };
}

describe('a brick of live probes as the probe lighting reads it', () => {
  it('is what a baked tile of the same light is, but for probes without light, which weigh nothing', () => {
    const live = lit();
    let without = 0;
    live.grids.forEach((g, gi) => {
      const out = new Uint16Array(PROBE_BRICK_HALVES).fill(0xffff);
      const validity = new Float32Array(POINTS).fill(NaN);
      expect(packLiveBrick(live, gi, out, 0, SLICE, validity)).toBe(true);
      const { data, light } = baked(live, gi);
      for (let o = 0; o < PROBE_BRICK_HALVES; o += 1) {
        const l = Math.floor((o % SLICE) / 4);
        const z = Math.floor(o / SLICE) % (PROBE_BRICK_SIDE + 2);
        const probe = l + Math.min(PROBE_BRICK_SIDE - 1, Math.max(0, z - 1)) * PROBE_BRICK_SIDE ** 2;
        const isLight = o < 4 * (PROBE_BRICK_SIDE + 2) * SLICE;
        if (isLight && !light[probe]) {
          without += 1;
          expect(out[o]! & 0x7fff).toBe(0);
        } else if (out[o] !== data[o]) expect.fail(`brick ${gi} (level ${g.level}), number ${o}: ${out[o]} where a baked one has ${data[o]}`);
      }
      // Nothing changed since: it says so.
      expect(packLiveBrick(live, gi, out, 0, SLICE, validity)).toBe(false);
      live.lattice.subarray(g.at, g.at + POINTS).forEach((i, l) => expect(validity[l] === PROBE_NEVER_LIT).toBe(!live.probeLit(i)));
    });
    expect(without).toBeGreaterThan(0);
  });

  it('beside others in one write touches only its own rows', () => {
    const live = lit();
    const alone = new Uint16Array(PROBE_BRICK_HALVES);
    const validity = new Float32Array(POINTS);
    packLiveBrick(live, 1, alone, 0, SLICE, validity);
    const three = new Uint16Array(3 * PROBE_BRICK_HALVES).fill(9);
    packLiveBrick(live, 1, three, SLICE, 3 * SLICE, validity);
    for (let z = 0; z < SLICES; z += 1) {
      const at = z * 3 * SLICE;
      expect(three.subarray(at, at + SLICE)).toEqual(new Uint16Array(SLICE).fill(9));
      expect(three.subarray(at + SLICE, at + 2 * SLICE)).toEqual(alone.subarray(z * SLICE, (z + 1) * SLICE));
      expect(three.subarray(at + 2 * SLICE, at + 3 * SLICE)).toEqual(new Uint16Array(SLICE).fill(9));
    }
  });
});
