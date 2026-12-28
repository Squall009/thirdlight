/**
 * The steel bars a break leaves standing (a material whose edge is `rebar`,
 * damage-stages.ts): a net under each open face of the wall, two bars a cell
 * both ways, drawn from where they leave what is left of the concrete.
 *
 * A bar leaves the concrete only where it broke, never from a whole cell's
 * own end. It ends free, bent and sheared at a length of its own, or
 * crosses a narrow gap to the concrete on the other side. Each belongs to
 * the cell it leaves (a crossing one to the lower of its two), and all it
 * does comes from its place in the world, so every unit draws its own and
 * two that meet agree on the bars between them. Their vertices carry the
 * crack byte {@link SURFACE_BAR} and name that cell (the owner offset,
 * derived-mesh.ts): the shader draws them as rusty steel.
 */
import { latticeHash4 } from '@thirdlight/shared';
import { BREAK_OPEN, BREAK_STEPS, POINT_STEP, pointStands, pointStood, type CarvedBreak } from './carved-break';
import { POSITION_STEPS_PER_CELL, SURFACE_BAR } from './derived-mesh';
import { cutOf } from './piece-table';
import type { SurfaceWriter } from './surface-writer';

/** Half a bar's thickness, and how deep its middle lies under the wall's face (cells); the level bars lie behind the upright ones. */
const RADIUS = 0.02;
const DEPTH = 0.054;
const BEHIND = 1.7 * RADIUS;
/** The bars of a cell across the wall's face: each runs midway between two rows of the break's points, and is in the concrete where both stand (no facet is drawn between them). */
const LINES = 2;
const BETWEEN = BREAK_STEPS / LINES;
/** The share of bars sheared off in the break's own face. */
const SHEARED = 0.22;
/** A gap a bar would have reached this share of the way over by itself is crossed. */
const REACHES = 1 / 1.6;
/** Sides of a bar, and its rings along it (shares of its length from where the concrete holds it). */
const SIDES = 3;
const RINGS = [0, 0.45, 1] as const;
const TURN = 2 * Math.PI;

const seedOf = (along: number, dir: number, face: number, k: number): number => 0x2f00 + along * 24 + (dir > 0 ? 12 : 0) + (face > 0 ? 6 : 0) + k;

/** The axis through the wall at cell `i`: the one with the least wall on both sides. */
function throughWall(b: CarvedBreak, i: number): number {
  const s = b.n.side;
  let x = 0, y = 0, z = 0;
  for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) for (let d = -1; d <= 1; d++) {
    if (b.whole[i + (a * s + c) * s + d]! < 0) continue;
    if (a !== 0) x++;
    if (d !== 0) y++;
    if (c !== 0) z++;
  }
  return y <= x && y <= z ? 1 : x <= z ? 0 : 2;
}

/** One bar of `cell` (its corner in steps) from place `q` in it (cells) along an axis by `reach`, moved sideways by `lean` (across the wall's face, through it) at its free end, or where it crosses a gap at its middle. */
function drawBar(out: SurfaceWriter, cell: readonly number[], q: readonly number[], along: number, other: number, through: number, reach: number, lean: readonly [number, number], crosses: boolean): void {
  const v = [0, 0, 0], n = [0, 0, 0];
  const steps = (axis: number): number => cell[axis]! + Math.round(v[axis]! * POSITION_STEPS_PER_CELL);
  let first = -1;
  for (const t of RINGS) {
    const bend = crosses ? 4 * t * (1 - t) : t * t;
    for (let k = 0; k < SIDES; k++) {
      n[along] = 0;
      n[other] = Math.cos((k / SIDES) * TURN);
      n[through] = Math.sin((k / SIDES) * TURN);
      v[along] = q[along]! + reach * t;
      v[other] = q[other]! + lean[0] * bend + n[other]! * RADIUS;
      v[through] = q[through]! + lean[1] * bend + n[through]! * RADIUS;
      const at = out.vertex(steps(0), steps(1), steps(2), n[0]!, n[1]!, n[2]!, SURFACE_BAR, cell);
      if (first < 0) first = at;
    }
  }
  // The sides turn counter-clockwise as seen from the bar's end where (other, through, along) is right-handed.
  const right = ((other + 1) % 3 === through) === reach > 0;
  const triangle = (p: number, r: number, s: number): void => (right ? out.triangle(first + p, first + r, first + s) : out.triangle(first + p, first + s, first + r));
  for (let r = 0; r + 1 < RINGS.length; r++) for (let k = 0; k < SIDES; k++) {
    const p = r * SIDES + k, next = r * SIDES + ((k + 1) % SIDES);
    triangle(p, next, next + SIDES);
    triangle(p, next + SIDES, p + SIDES);
  }
  // A free end is closed.
  const end = (RINGS.length - 1) * SIDES;
  if (!crosses) for (let k = 1; k + 1 < SIDES; k++) triangle(end, end + k, end + k + 1);
}

/** The bars that leave the concrete in cell `i` (its place from the unit's first cell). */
function cellBars(b: CarvedBreak, i: number, cell: readonly [number, number, number], out: SurfaceWriter): void {
  const E = BREAK_STEPS;
  const s = b.n.side;
  const stride = [s * s, 1, s];
  const through = throughWall(b, i);
  const q = [0, 0, 0];
  const corner = cell.map((c) => c * POSITION_STEPS_PER_CELL);
  const world = (axis: number, point: number): number => (cell[axis]! + b.origin[axis]!) * E + point;
  for (let face = -1; face <= 1; face += 2) {
    if (b.whole[i + face * stride[through]!] !== BREAK_OPEN) continue;
    const outer = face > 0 ? E - 1 : 0;
    for (let along = 0; along < 3; along++) {
      if (along === through) continue;
      const other = 3 - through - along;
      // Of two bars across each other the upright one lies in front.
      const depth = DEPTH + (along === 1 || (through === 1 && along === 0) ? 0 : BEHIND);
      q[through] = face > 0 ? 1 - depth : depth;
      for (let line = 0; line < LINES; line++) {
        const beside = line * BETWEEN + BETWEEN / 2 - 1;
        const row = outer * POINT_STEP[through]! + beside * POINT_STEP[other]!;
        /** Whether the bar is in the concrete at point `k` along it (-{@link BREAK_STEPS} and on: of the cell before; as many past the last: of the next). */
        const held = (k: number, stands = pointStands): boolean => {
          const j = i + Math.floor(k / E) * stride[along]!;
          const m = row + ((k + E) % E) * POINT_STEP[along]!;
          return stands(b, j, m) && stands(b, j, m + POINT_STEP[other]!);
        };
        q[other] = (beside + 1) / E;
        for (let k = 0; k < E; k++) {
          if (!held(k)) continue;
          for (let dir = -1; dir <= 1; dir += 2) {
            if (held(k + dir)) continue;
            // A whole cell's own end is no break: the wall may always have ended there.
            if ((k + dir < 0 || k + dir >= E) && b.whole[i]! >= 1 && b.whole[i + dir * stride[along]!] === BREAK_OPEN) continue;
            /** A number of the bar that leaves the concrete at point `from`, toward `way`, in 0 … 1. */
            const random = (n: number, from: number, way: number): number => {
              const at = [0, 0, 0];
              at[along] = world(along, from);
              at[other] = world(other, beside);
              at[through] = world(through, outer);
              return latticeHash4(at[0]!, at[1]!, at[2]!, seedOf(along, way, face, n)) / 4294967296;
            };
            const lengthOf = (from: number, way: number): number => Math.min(1, 0.22 + 0.5 * random(1, from, way) + 0.55 * random(2, from, way) ** 2);
            // Where the concrete goes on, if it does within a cell.
            let next = 0;
            for (let t = 2; t <= E && next === 0; t++) if (held(k + dir * t, pointStood)) next = t;
            const gap = (next - 1) / E;
            const lower = dir > 0 ? k : k - next;
            const crosses = next > 0 && random(0, lower, 1) >= SHEARED && gap * REACHES < lengthOf(lower, 1);
            if (crosses ? dir < 0 : random(0, k, dir) < SHEARED) continue;
            const free = next > 0 ? Math.min(lengthOf(k, dir), 0.45 * gap) : lengthOf(k, dir);
            const turn = random(3, k, dir) * TURN;
            const lean = crosses ? 0.05 * random(4, k, dir) : free * (0.04 + 0.5 * random(4, k, dir) * random(5, k, dir));
            q[along] = (k + 0.5) / E;
            // The break lies about halfway to the next point.
            drawBar(out, corner, q, along, other, through, dir * (crosses ? next / E : 0.5 / E + free), [Math.cos(turn) * lean, Math.sin(turn) * lean], crosses);
          }
        }
      }
    }
  }
}

/** Draws the bars a break leaves standing in a unit's own cells. */
export function breakBars(b: CarvedBreak, out: SurfaceWriter): void {
  const { side: s, pad: p, edge: e, values } = b.n;
  for (const i of b.cells) {
    if (cutOf(b.table, values[i]!)?.bars !== true || b.standing[b.slots[i]! - 1] === 0) continue;
    const x = Math.floor(i / (s * s)), z = Math.floor(i / s) % s, y = i % s;
    if (x < p || y < p || z < p || x >= p + e || y >= p + e || z >= p + e) continue;
    cellBars(b, i, [x - p, y - p, z - p], out);
  }
}
