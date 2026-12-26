/**
 * Where a structure's opening stands in the world, four ways at once: the opening's frame (`openingFrame`, what a
 * door prop is placed by), the cells the building generator writes as openings, the runtime's point read
 * (`structureAt`, the rule `ctx.voxels` reads a structure's cell by), and the grid's colliders (each section derived,
 * given to the grid host's own bodies, which place it in the real physics port), against the rule an
 * author counts by: an opening `at` cells from its edge's start, toward its end, `width` cells wide.
 *
 * The house is authored from (0, 0) with a roof overhang, so the backend's anchor (a new structure's definition moved
 * so its grid's cell 0 is the corner of all it writes) moves its footprint by the overhang: openings on edges that
 * run forward (+x, +z) and backward (−x, −z), at a placement off the origin, unturned and turned 30°. The frame of the
 * definition as authored (before the anchor) lies the anchor's cells away from the stored one: an author computing an
 * opening from the definition they sent, not the one the structure holds, is that far off.
 */
import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import {
  anchoredDefinition,
  boxChunks,
  BUILDING_GENERATOR,
  chunkGrid,
  chunkKey,
  DEFAULT_SECTION_EDGE,
  deriveSectionFromStore,
  GridFrame,
  openingCells,
  openingFrame,
  sectionGrid,
  sectionsOfChunk,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WORLD_RULES,
  type StructureDefinition,
  type VoxelRecord,
} from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { structureAt } from '../../packages/runtime/src/voxel-grid-access';
import { SectionBodies } from '../../packages/runtime/src/voxel-bodies';
import type { VoxelGridHost } from '../../packages/runtime/src/voxel-grid-host';
import { generateStructure } from './structure-houses';

const grid = chunkGrid(32);
const sections = sectionGrid(DEFAULT_SECTION_EDGE);
const M = VOXEL_SIZE_M;
const STONE = 9;
const OVERHANG = 1;
/** A 16 × 12 cell room authored from (0, 0), anticlockwise: edges 0 (+x) and 1 (+z) run forward, 2 (−x) and 3 (−z) backward. */
const POINTS: [number, number][] = [[0, 0], [16, 0], [16, 12], [0, 12]];
const AT = 3;
const WIDTH = 2;
const HEIGHT = 4;

function authored(): StructureDefinition {
  return BUILDING_GENERATOR.canonical({
    footprint: [{ id: 'main', points: POINTS }],
    storeys: 1,
    storeyHeight: 6,
    foundationDepth: 1,
    roof: { shape: 'gable', overhang: OVERHANG, axis: 'x' },
    materials: { wall: STONE, floor: STONE, roof: STONE, foundation: STONE, stair: STONE },
    openings: [0, 1, 2, 3].map((edge) => ({ id: `e${edge}`, polygon: 'main', edge, storey: 0, at: AT, width: WIDTH, height: HEIGHT, sill: 0 })),
    stairs: [],
    generator: 1,
  });
}

/**
 * The author's count, written apart from the engine's: the opening's span along its edge in grid cells [lo, hi), the
 * wall's cell across it, and which way is out (the room lies on an anticlockwise outline's left).
 */
function countedSpan(pts: readonly (readonly [number, number])[], edge: number): { along: 'x' | 'z'; lo: number; hi: number; across: number; out: [number, number] } {
  const a = pts[edge]!;
  const b = pts[(edge + 1) % pts.length]!;
  const alongX = a[1] === b[1];
  const start = alongX ? a[0] : a[1];
  const forward = (alongX ? b[0] : b[1]) > start;
  const [lo, hi] = forward ? [start + AT, start + AT + WIDTH] : [start - AT - WIDTH, start - AT];
  // Edge 0 is the front (z min), 1 the right (x max), 2 the back, 3 the left: the wall cell is inside the outline.
  const across = alongX ? (forward ? a[1] : a[1] - 1) : forward ? a[0] - 1 : a[0];
  const out: [number, number] = alongX ? [0, forward ? -1 : 1] : [forward ? 1 : -1, 0];
  return { along: alongX ? 'x' : 'z', lo, hi, across, out };
}

const PLACES = [
  { name: 'unturned', position: [37.25, 2, -11.5] as [number, number, number], yawDeg: 0 },
  { name: 'turned 30°', position: [-20.75, 4.5, 63] as [number, number, number], yawDeg: 30 },
];

describe('a structure opening where an author counts it: frame, generated cells, point reads and colliders agree', () => {
  const sent = authored();
  const def = anchoredDefinition(sent);
  const pts = def.footprint[0]!.points;
  const store = generateStructure(def, grid);
  const box = BUILDING_GENERATOR.box(def);
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

  it('the anchor moves an overhung house by its overhang; each opening\'s cells and frame are the span the author counts on the stored outline', () => {
    expect(pts[0]).toEqual([OVERHANG, OVERHANG]);
    expect([box.minX, box.minZ]).toEqual([0, 0]);
    // Every opening cell the generator wrote, by opening.
    const written = new Set<string>();
    for (let x = box.minX; x <= box.maxX; x++) for (let z = box.minZ; z <= box.maxZ; z++) for (let y = box.minY; y <= box.maxY; y++) {
      if (store.voxelAt(x, y, z, v).role === VOXEL_ROLE.opening) written.add(`${x},${y},${z}`);
    }
    expect(written.size).toBe(4 * WIDTH * HEIGHT);
    for (const o of def.openings) {
      const s = countedSpan(pts, o.edge);
      const c = openingCells(def, o)!;
      const f = openingFrame(def, o)!;
      const want: string[] = [];
      for (let j = s.lo; j < s.hi; j++) for (let y = 1; y <= HEIGHT; y++) want.push(s.along === 'x' ? `${j},${y},${s.across}` : `${s.across},${y},${j}`);
      const cells = c.columns.flatMap(([x, z]) => Array.from({ length: c.y1 - c.y0 + 1 }, (_, k) => `${x},${c.y0 + k},${z}`));
      expect(cells.sort(), `edge ${o.edge}: openingCells`).toEqual([...want].sort());
      for (const k of want) expect(written.has(k), `edge ${o.edge}: generated ${k}`).toBe(true);
      expect(c.out, `edge ${o.edge}: out`).toEqual(s.out);
      // The frame: the span's middle along the wall, the wall cell's middle across it, at the sill.
      const mid = ((s.lo + s.hi) / 2) * M;
      const thick = (s.across + 0.5) * M;
      expect(f.position, `edge ${o.edge}: frame`).toEqual(s.along === 'x' ? [mid, M, thick] : [thick, M, mid]);
      // The definition as sent frames the opening the anchor's cells off (the overhang on x and z).
      const g = openingFrame(sent, sent.openings[o.edge]!)!;
      expect([f.position[0] - g.position[0], f.position[2] - g.position[2]]).toEqual([OVERHANG * M, OVERHANG * M]);
    }
  });

  for (const place of PLACES) {
    it(`the runtime's point reads and the grid's colliders open exactly the frame's span (${place.name}, placed off the origin)`, async () => {
      const frame = new GridFrame({ gridId: 1, position: place.position, yawRad: (place.yawDeg * Math.PI) / 180 });
      const sh = grid.shift;
      const host = {
        frame,
        extent: { min: [box.minX >> sh, box.minY >> sh, box.minZ >> sh], max: [box.maxX >> sh, box.maxY >> sh, box.maxZ >> sh] },
        streamer: { grid, isResident: () => true, voxelAt: (x: number, y: number, z: number, out: VoxelRecord) => store.voxelAt(x, y, z, out) },
      } as unknown as VoxelGridHost;
      const far = frame.toWorld(-400, 50, -400);
      const made = await createPhysicsPort3D({
        character: { position: { x: far[0], y: far[1], z: far[2] }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
        statics: [],
        solver: { hz: 60, gravityY: -9.81 },
        controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: false },
      });
      if (!made.ok) throw new Error(made.error.message);
      const port = made.port;
      // The grid's bodies, as its host makes them from each chunk's derived sections.
      const bodies = SectionBodies.ofStructure(port, grid, frame, 'house');
      for (const k of boxChunks(grid, box)) bodies.set(chunkKey(grid, k.cx, k.cy, k.cz), k.cx, k.cy, k.cz, sectionsOfChunk(grid, sections, k.cx, k.cy, k.cz).map((s) => deriveSectionFromStore(store, sections, s.sx, s.sy, s.sz, WORLD_RULES)));
      bodies.flush();
      expect(bodies.stats().bodies).toBe(port.diagnostics().worldBodyCount);
      port.step();
      try {
        for (const o of def.openings) {
          const f = openingFrame(def, o)!;
          const c = openingCells(def, o)!;
          const half = f.size[0] / 2;
          // The frame's own axes in the grid: along the wall (its +x) and out of the building (its +z).
          const along: [number, number] = c.along === 'x' ? [1, 0] : [0, 1];
          const o0 = frame.toWorld(0, 0, 0);
          const o1 = frame.toWorld(c.out[0], 0, c.out[1]);
          const outDir = { x: o1[0] - o0[0], y: 0, z: o1[2] - o0[2] };
          const y = f.position[1] + (HEIGHT * M) / 2;
          for (const t of [-0.85, -0.6, -0.4, -0.15, 0.15, 0.4, 0.6, 0.85]) {
            const open = Math.abs(t) < half;
            const gx = f.position[0] + along[0] * t;
            const gz = f.position[2] + along[1] * t;
            // The point read in the wall's middle: an opening's cell inside the span, the wall's past it.
            const p = frame.toWorld(gx, y, gz);
            const hit = structureAt([host], p[0], p[1], p[2], v);
            expect(hit === null || hit === 'unknown' ? null : v.role, `edge ${o.edge} at ${t} m: read`).toBe(open ? VOXEL_ROLE.opening : VOXEL_ROLE.wall);
            // A ray from 1 m inside the wall's inner face, outwards: through the opening, stopped at the wall's face past it.
            const start = frame.toWorld(gx - c.out[0] * (M / 2 + 1), y, gz - c.out[1] * (M / 2 + 1));
            const ray = port.raycast({ x: start[0], y: start[1], z: start[2] }, outDir, 3);
            if (open) expect(ray, `edge ${o.edge} at ${t} m: ray`).toBeNull();
            else {
              expect(ray?.entityId, `edge ${o.edge} at ${t} m: ray`).toBe('house');
              expect(ray!.distance).toBeCloseTo(1, 3);
            }
          }
        }
      } finally {
        bodies.clear();
        port.dispose();
      }
    }, 120_000);
  }
});
