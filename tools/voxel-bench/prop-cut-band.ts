/**
 * The stamped-prop cut against the level choice, counted (bench, not shipped): a stamped model is drawn while its
 * origin is inside the world's detail reach from the camera, across the ground (three-adapter `cutBeyondReach`); its
 * cells are drawn by levels 1 and up and left open at level 0, which is chosen a level-1 node (32 m) at a time by the
 * node's box distance to the focus (voxel `chooseLevels`). So a prop is drawn by exactly one of the two only where the
 * circle and the nodes agree: past the reach in a level-0 node it is drawn by neither (a hole), inside the reach on a
 * coarser node by both (the model in its cells). The count walks a camera across a level-1 node's edge over a stand
 * of props and asks both rules at each step, the levels chosen as the streamer chooses them (the previous choice's
 * hysteresis, level 0 held back at speed as the streamer holds it).
 */
import { chooseLevels, chunkGrid, VOXEL_SIZE_M, type DrawnLevels, type LevelNode, type LevelRings } from '@thirdlight/voxel';
import { cutBeyondReach } from '@thirdlight/three-adapter';

export interface PropBandStep {
  /** The camera's x (m) on its walk. */
  readonly x: number;
  /** Props whose model is drawn (inside the reach) and cut (past it). */
  readonly drawn: number;
  readonly cut: number;
  /** Props drawn by neither (cut, on a level-0 chunk) and by both (drawn, on a coarser node). */
  readonly neither: number;
  readonly both: number;
  /** The farthest a prop drawn by neither stands from the camera (m; 0: none). */
  readonly neitherFarM: number;
  /** The farthest a prop drawn by both stands from the reach, either way (m; 0: none). */
  readonly bothOffM: number;
}

export interface PropBandWalk {
  /** The detail reach (m) and the level rings (cells) of the world at its quality level. */
  readonly reachM: number;
  readonly rings: LevelRings;
  /** The props' places on the ground (m, x and z). */
  readonly props: readonly (readonly [number, number])[];
  /** The camera's height over the ground (m), its z, and the x of each step of its walk (m). */
  readonly eyeY: number;
  readonly eyeZ: number;
  readonly walk: readonly number[];
  /** Level 0 held back (the focus faster than the streamer's detail speed): level 0 drawn nowhere it is chosen by ring. */
  readonly detailHeld?: boolean;
}

const GRID = chunkGrid(32);
/** The levels the near rings draw: 0, the level-1 and level-2 mesh rings. */
const MAX_LEVEL = 2;

/** The level-2 nodes over the ground row round (x, z) metres, `reach` metres each way: the choice's roots. */
function roots(x: number, z: number, reachM: number): LevelNode[] {
  const span = GRID.edge * 2 ** MAX_LEVEL * VOXEL_SIZE_M;
  const out: LevelNode[] = [];
  for (let nx = Math.floor((x - reachM) / span); nx <= Math.floor((x + reachM) / span); nx++) {
    for (let nz = Math.floor((z - reachM) / span); nz <= Math.floor((z + reachM) / span); nz++) out.push({ level: MAX_LEVEL, nx, ny: 0, nz });
  }
  return out;
}

/** Whether a prop's chunk (its foot's cell, on the ground row) is drawn at level 0. */
function onLevelZero(drawn: DrawnLevels, x: number, z: number): boolean {
  return drawn.drawn(0, Math.floor(x / VOXEL_SIZE_M) >> GRID.shift, 0, Math.floor(z / VOXEL_SIZE_M) >> GRID.shift);
}

/** The walk's counts, a step each. */
export function propCutBand(w: PropBandWalk): PropBandStep[] {
  const rings: LevelRings = w.detailHeld === true ? { radii: [0, ...w.rings.radii.slice(1)], hysteresis: w.rings.hysteresis } : w.rings;
  const far = (w.rings.radii[MAX_LEVEL - 1]! * VOXEL_SIZE_M) + 128;
  let previous: DrawnLevels | null = null;
  const out: PropBandStep[] = [];
  for (const x of w.walk) {
    const focus = { x: x / VOXEL_SIZE_M, y: w.eyeY / VOXEL_SIZE_M, z: w.eyeZ / VOXEL_SIZE_M };
    const { drawn } = chooseLevels({ grid: GRID, maxLevel: MAX_LEVEL, rings, foci: [focus], roots: roots(x, w.eyeZ, far), ready: () => true, previous, standIns: true });
    previous = drawn;
    const cut = cutBeyondReach(w.props.map(([px, pz], i) => [String(i), px, pz, w.reachM] as const), x, w.eyeZ);
    let neither = 0;
    let both = 0;
    let neitherFarM = 0;
    let bothOffM = 0;
    w.props.forEach(([px, pz], i) => {
      const zero = onLevelZero(drawn, px, pz);
      const model = !cut.has(String(i));
      if (!model && zero) {
        neither++;
        neitherFarM = Math.max(neitherFarM, Math.hypot(px - x, pz - w.eyeZ));
      }
      if (model && !zero) {
        both++;
        bothOffM = Math.max(bothOffM, Math.abs(Math.hypot(px - x, pz - w.eyeZ) - w.reachM));
      }
    });
    out.push({ x, drawn: w.props.length - cut.size, cut: cut.size, neither, both, neitherFarM: Math.round(neitherFarM * 10) / 10, bothOffM });
  }
  return out;
}

/** A square stand of props `stepM` apart from (x0, z0) to (x1, z1) metres. */
export function propStand(x0: number, z0: number, x1: number, z1: number, stepM: number): [number, number][] {
  const out: [number, number][] = [];
  for (let x = x0; x <= x1 + 1e-9; x += stepM) for (let z = z0; z <= z1 + 1e-9; z += stepM) out.push([x, z]);
  return out;
}
