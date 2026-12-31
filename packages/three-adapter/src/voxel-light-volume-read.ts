/**
 * The light volume's read: a light of the scene whose node every lit draw builds after the lights the volume does not
 * hold (probe-lighting.ts orders them), reading the volume's cells round its pixel in place of the held ambient and
 * hemisphere light and the environment's diffuse light. The CPU reference is `volumeReadLevels` (voxel-light-volume-
 * layout.ts); the store, its update and its windows are voxel-light-volume.ts.
 *
 * What a pixel loads: the eight cells round its point half a cell off the surface (on an axis face the far four have
 * weight 0 by the leak rule and are skipped), for each the slot of its brick from the index and its three faces toward
 * the normal; a level whose window holds none of the cells' bricks is not read. Of the eight a surface counts only
 * those on its own side (reached a face step at a time through cells holding light).
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import type { N } from './effects-tsl';
import { addRefreshRule, asksInputs, refreshOnShown } from './observer-refresh';
import { KEPT_IRRADIANCE } from './probe-lighting';
import { ProgramFunctionNode } from './program-function';
import { deviceGpuInfoOf } from './quality-control';
import { texelTexture } from './texel-texture-node';
import { ambientCubeSteps, towardEyeSteps, VOLUME_BRICK_CELLS, VOLUME_BRICK_SHIFT, VOLUME_BRICK_TEXELS, VOLUME_BRICKS_PER_ROW, VOLUME_FACES, VOLUME_FULL_WEIGHT, VOLUME_INDEX_ROW_BASE, VOLUME_LEFT_MIN, VOLUME_LEVEL_WINDOWS, VOLUME_LEVELS, VOLUME_POOL_WIDTH, VOLUME_WINDOW_BRICKS, VOLUME_PARTICLE_CENTRE_KEY, VOLUME_READ_KEY, VOLUME_READ_KIND_KEY, VOLUME_READ_KINDS, VOLUME_READ_MIN_WEIGHT, VOLUME_READ_OFF_SURFACE, VOLUME_READ_OFFSET_CELLS, VOLUME_STAND_IN_REACH_M, VOLUME_WORD, volumeCellM, volumeCoarseCap, volumeReadFlag, volumeStandInShare, type VolumeReadFlag, type VolumeReadKind } from './voxel-light-volume-layout';
import { TSL_SCALAR_OPS } from './field-ops';
import { VOXEL_KIT_PIECE_KEY } from './voxel-piece-draw';
import { sunFieldCover } from './voxel-sun-field';

const TSL: N = TSLTyped;
const { Break, Fn, If, Loop, cameraPosition, float, int, ivec2, ivec3, luminance, max, mix, normalWorld, normalWorldGeometry, positionWorld, renderGroup, select, smoothstep, uint, uintBitsToFloat, uniform, uvec2, uvec3, vec3, vec4, vertexStage } = TSL;

/** What the read reads of the store: its pool and index textures and each level's window corner (uniforms). */
export interface VolumeReadSource {
  readonly pool: THREE.Texture;
  readonly indexTex: THREE.Texture;
  readonly originNodes: readonly N[];
}

/** The windows programs find bricks through: their number (0: the seat's), each level's corner brick and its size in bricks. */
export interface VolumeReadWindows {
  readonly number: number;
  readonly origins: readonly (readonly number[])[];
  readonly dims: readonly (readonly number[])[];
}

/** The cells round a point a level's read weighs. */
const CELLS = 8;

/** Where the loops of the read over the levels (int) and over eight cells (uint; null: a call a cell) end. */
export interface ReadLoops {
  readonly levels: N;
  readonly cells: N | null;
  /** All eight cells of a level are asked for at once ({@link cellsAtOnce}), not one after another. */
  readonly atOnce: boolean;
}

/** The volume as a light of the scene: lit programs find its node among their lights (and are built again when it comes). */
export class VoxelVolumeLight extends THREE.Light {
  readonly isVoxelLightVolume = true;
  /** The eye of the last frame drawn (world metres; NaN before one) and the way it looks (unit). */
  readonly eye = [NaN, NaN, NaN];
  readonly forward = [0, 0, -1];
  /** The flat term's share under a roof where the volume holds no light (the tier's `indoorShare`; set each frame). */
  readonly indoorShare: N = uniform(1).setGroup(renderGroup);
  /**
   * The pool and the index every program loads, each level's window corner, and how many bricks level 0's is wide: one
   * set of nodes for all of them. The pool's node is this light's alone: the read's functions are kept by it
   * (program-function.ts), so what they depend on beside their arguments and names is this light's too, and fixed.
   */
  readonly pool: N;
  readonly index: N;
  readonly originNodes: readonly N[];
  /** Where the read's loops over the levels and over a level's cells end: numbers the shader's compiler does not know, so it writes a loop's body once. */
  readonly ends: { readonly levels: N; readonly cells: N };
  private readonly across: N = uniform(VOLUME_WINDOW_BRICKS[0]).setGroup(renderGroup);
  /** The number of the windows programs find bricks through (0: the seat's own), and whether others ever were: what a draw binds goes by it. */
  shown = 0;
  further = false;
  private numbers = 0;
  constructor(
    source: VolumeReadSource,
    readonly flag: VolumeReadFlag = volumeReadFlag(null),
  ) {
    super(0xffffff, 0);
    this.name = 'voxel light volume';
    this.pool = texelTexture(source.pool);
    this.index = texelTexture(source.indexTex);
    this.originNodes = source.originNodes;
    this.ends = { levels: uniform(flag.levels === 'level0' ? 1 : VOLUME_LEVELS, 'int').setGroup(renderGroup), cells: uniform(CELLS, 'uint').setGroup(renderGroup) };
  }

  /** False: the volume is lit but no surface reads it (a comparison of what reading costs and changes). */
  get read(): boolean {
    return this.flag.read;
  }

  /** A number for windows of their own index: none that this light ever showed has it. */
  another(): number {
    this.further = true;
    return (this.numbers += 1);
  }

  /**
   * Programs find bricks through `windows` and their `index` from here on (one set of windows for players near each
   * other: voxel-light-volume-windows.ts). The nodes stay, so no program is built for it; each draw is given the other
   * index once ({@link shown}).
   */
  show(windows: VolumeReadWindows, index: THREE.Texture): void {
    this.shown = windows.number;
    this.index.value = index;
    windows.origins.forEach((o, level) => (this.originNodes[level]!.value as THREE.Vector3).set(o[0]!, o[1]!, o[2]!));
    this.across.value = windows.dims[0]![0]!;
  }

  /** 1 where point `p` lies in level 0's window, else 0 (TSL). */
  near(p: N): N {
    const b = p.div(volumeCellM(0) * VOLUME_BRICK_CELLS).floor();
    const size = vec3(this.across, this.across.mul(0.5), this.across);
    const origin = this.originNodes[0]!;
    return select(b.greaterThanEqual(origin).all().and(b.lessThan(origin.add(size)).all()), float(1), float(0));
  }
}

/** Whether `o` is a voxel light volume's light that the scene's lit draws read. */
export function readVolumeLight(o: THREE.Object3D): boolean {
  return (o as Partial<VoxelVolumeLight>).isVoxelLightVolume === true && (o as VoxelVolumeLight).read;
}

/** The light node of {@link VoxelVolumeLight}: the surfaces' read, built after every light the volume does not hold. */
class VoxelVolumeLightNode extends (THREE.Node as unknown as new () => { updateType: string; [k: string]: unknown }) {
  static get type(): string {
    return 'VoxelVolumeLightNode';
  }
  readonly isVoxelLightVolumeNode = true;

  constructor(readonly light: VoxelVolumeLight) {
    super();
    this.updateType = TSL.NodeUpdateType.RENDER;
  }

  update(frame: { camera?: THREE.Camera | null }): void {
    const c = frame.camera;
    if (c === null || c === undefined) return;
    const e = this.light.eye;
    const m = c.matrixWorld.elements;
    e[0] = m[12]!;
    e[1] = m[13]!;
    e[2] = m[14]!;
    const len = Math.hypot(m[8]!, m[9]!, m[10]!) || 1;
    this.light.forward[0] = -m[8]! / len;
    this.light.forward[1] = -m[9]! / len;
    this.light.forward[2] = -m[10]! / len;
  }

  setup(builder: N): void {
    const m = builder.material as { userData?: Record<string, unknown> } | undefined;
    const flag = this.light.flag;
    // Every lit draw reads it (voxel surfaces, kit pieces, props, moving objects, lit particles: one light for all) but
    // one that says not to: a screen-space shade whose pixel is not its geometry's (the far field's).
    if (!flag.read || m?.userData?.[VOLUME_READ_KEY] === false || builder.renderer?.backend?.isWebGPUBackend !== true) return;
    const own = m?.userData?.[VOLUME_READ_KIND_KEY];
    const kind: VolumeReadKind = own === 'surface' || own === 'particle' ? own : (builder.object as THREE.Object3D | undefined)?.userData?.[VOXEL_KIT_PIECE_KEY] === true ? 'kit' : 'prop';
    if ((flag.kinds & VOLUME_READ_KINDS[kind]) === 0) return;
    const ctx = builder.context;
    // The flat terms the volume replaces, and their share under a roof where it holds no light (particles read at their
    // centres and keep the plain term).
    const replaced = ctx.irradiance.sub(KEPT_IRRADIANCE).add(ctx.iblIrradiance).toVar('tlVolumeReplaced');
    const covered = kind === 'particle' ? null : sunFieldCover(builder, positionWorld, normalWorldGeometry, VOLUME_STAND_IN_REACH_M);
    const k = covered === null ? float(1) : volumeStandInShare(TSL_SCALAR_OPS, covered, this.light.indoorShare);
    // A voxel surface or kit piece under a roof inside the level-0 window reads its coarse levels at most as bright as
    // the stand-in (volumeCoarseCap): its level-0 bricks are not lit yet there.
    const loops = readLoopsOf(this.light, builder.renderer);
    const cap = covered === null || (kind !== 'surface' && kind !== 'kit') ? null : { limit: replaced.x.add(replaced.y).add(replaced.z).mul(k), on: covered.mul(this.light.near(positionWorld)) };
    let r: { light: N; weight: N };
    if (kind === 'particle' && !flag.particlePixel) {
      // A lit particle reads once a vertex at its centre, facing the eye, and its pixels take that (particles overdraw:
      // a read a pixel would be paid many times over; across a particle the light changes little).
      const centre = (m?.userData?.[VOLUME_PARTICLE_CENTRE_KEY] as N | undefined) ?? positionWorld;
      const read = Fn(() => {
        const v = volumeReadLevels(this.light, centre, vec3(0), towardEye(cameraPosition, centre), true, null, loops);
        return vec4(v.light, v.weight);
      });
      const at = vertexStage(read());
      r = { light: at.xyz, weight: at.w };
    } else {
      r = volumeReadLevels(this.light, positionWorld, normalWorldGeometry.normalize(), normalWorld, false, cap, loops);
    }
    const w = r.weight;
    if (flag.probe === 'cover' || flag.probe === 'weight' || flag.probe === 'share') {
      // The read's decision drawn in place of the light (a comparison; the flag's comment).
      const c = covered ?? float(0);
      const got = luminance(mix(replaced.mul(k), r.light, w)).div(max(luminance(replaced), float(1e-4)));
      const shown = flag.probe === 'weight' ? vec3(w) : flag.probe === 'share' ? shareBands(got, c) : covered === null ? vec3(1, 0, 1) : vec3(covered.oneMinus(), covered, cap === null ? float(0) : cap.on);
      ctx.radiance.mulAssign(0);
      ctx.iblIrradiance.mulAssign(0);
      ctx.irradiance.assign(shown.mul(2));
      return;
    }
    const darker = luminance(r.light).div(max(luminance(replaced), float(1e-4))).clamp(0, 1);
    // What the volume leaves (1 − w) keeps the flat term; under a roof only its indoor share of it (a surface lit by the
    // volume is not changed: w is 1 there).
    ctx.radiance.mulAssign(mix(k, darker, w));
    ctx.irradiance.assign(mix(KEPT_IRRADIANCE.add(ctx.irradiance.sub(KEPT_IRRADIANCE).mul(k)), KEPT_IRRADIANCE.add(r.light), w));
    ctx.iblIrradiance.mulAssign(w.oneMinus().mul(k));
  }
}

/**
 * The `share` probe's colour for the ambient light a surface gets as a share of the flat term outdoors (`got`): under
 * 0.1 blue, under 0.25 green, under 0.5 yellow, else red; darkened by half where the cover reads open (`covered` 0).
 */
function shareBands(got: N, covered: N): N {
  const band = select(got.lessThan(0.1), vec3(0, 0, 1), select(got.lessThan(0.25), vec3(0, 1, 0), select(got.lessThan(0.5), vec3(1, 1, 0), vec3(1, 0, 0))));
  return band.mul(covered.mul(0.5).add(0.5));
}

/** A pool word's light (TSL; the CPU twin is `volumeDecode`). */
function decodeNode(w: N): N {
  const scale = TSL.exp2(float(w.shiftRight(uint(27))).sub(VOLUME_WORD.expBias + VOLUME_WORD.mantissaBits));
  return vec3(float(w.bitAnd(uint(511))), float(w.shiftRight(uint(9)).bitAnd(uint(511))), float(w.shiftRight(uint(18)).bitAnd(uint(511)))).mul(scale);
}

/** A word's light for the read's probe: decoded, or (`nodecode`, a comparison) its low bits as a plain number. */
function wordLight(w: N, probe: VolumeReadFlag['probe']): N {
  return probe === 'nodecode' ? vec3(float(w.bitAnd(uint(511))).mul(1 / 511)) : decodeNode(w);
}

/** What one level's read takes: the volume's textures, the level's window, the point, its normals, and the read's options. */
interface LevelRead {
  readonly pool: N;
  readonly index: N;
  /** The level's window: its corner and its size in bricks (vec3 each), and its first row in the index (int). */
  readonly origin: N;
  readonly dims: N;
  readonly row: N;
  /** The level's cell side (metres). */
  readonly cellM: N;
  readonly p: N;
  readonly ng: N;
  readonly n: N;
  /** A surface's read (cells across a solid one from it are not counted); false: a particle's, read at its centre. */
  readonly surface: boolean;
  readonly probe: VolumeReadFlag['probe'];
  /** Where a loop over the eight cells ends (uint; null: a call a cell), and whether they are read at once instead ({@link ReadLoops}). */
  readonly cells: ReadLoops['cells'];
  readonly atOnce: boolean;
}

/** What {@link cellRead} puts beside a cell's light: the level does not know the cell, knows it dark, or holds its light. */
const CELL_KNOWN = 1;
const CELL_HELD = 2;

/** The name's part for what a read's function depends on beside its arguments. */
const probeName = (probe: VolumeReadFlag['probe']): string => (probe === 'index' || probe === 'nodecode' ? `_${probe}` : '');

/**
 * One cell's light toward `n` (vec4: the light, and 0, {@link CELL_KNOWN} or {@link CELL_HELD}): `c` in the level's
 * world cell coordinates (float), its brick's slot from the index (none outside the window), its three faces toward the
 * normal; it holds light when its words are not 0 (all or none).
 */
function cellRead(r: LevelRead, c: N): N {
  const { pool, index, probe } = r;
  const node = new ProgramFunctionNode('vec4', `tlVolumeCell${probeName(probe)}`, { c: ['vec3', c], origin: ['vec3', r.origin], dims: ['vec3', r.dims], row: ['int', r.row], n: ['vec3', r.n] }, ({ c, origin, dims, row, n }) => {
    const out = vec4(0).toVar('tlCell');
    const word = (base: N, faceIndex: N): N => {
      const i = base.add(faceIndex);
      return pool.load(ivec2(int(i.mod(uint(VOLUME_POOL_WIDTH))), int(i.div(uint(VOLUME_POOL_WIDTH))))).x;
    };
    const b = c.div(VOLUME_BRICK_CELLS).floor().toVar('tlCellBrick');
    If(b.greaterThanEqual(origin).all().and(b.lessThan(origin.add(dims)).all()), () => {
      const s = b.sub(dims.mul(b.div(dims).floor())).toVar('tlCellWrapped');
      const slot = index.load(ivec2(int(s.x.add(s.z.mul(dims.x))), int(s.y).add(row))).x.toVar('tlCellSlot');
      If(slot.greaterThan(uint(0)), () => {
        out.w.assign(CELL_KNOWN);
        if (probe === 'index') {
          out.assign(vec4(vec3(0.3), CELL_HELD));
          return;
        }
        const l = c.sub(b.mul(VOLUME_BRICK_CELLS));
        const local = uint(l.x.add(l.y.mul(VOLUME_BRICK_CELLS)).add(l.z.mul(VOLUME_BRICK_CELLS * VOLUME_BRICK_CELLS)));
        const base = slot.sub(uint(1)).mul(uint(VOLUME_BRICK_TEXELS)).add(local.mul(uint(VOLUME_FACES))).toVar('tlCellBase');
        const wx = word(base, select(n.x.lessThan(0), uint(1), uint(0))).toVar('tlCellX');
        If(wx.notEqual(uint(0)), () => {
          const wy = word(base, select(n.y.lessThan(0), uint(3), uint(2))).toVar('tlCellY');
          const wz = word(base, select(n.z.lessThan(0), uint(5), uint(4))).toVar('tlCellZ');
          const [lx, ly, lz] = [wordLight(wx, probe), wordLight(wy, probe), wordLight(wz, probe)];
          out.assign(vec4(ambientCubeSteps(TSL_SCALAR_OPS, n.x, n.y, n.z, [lx, lx, ly, ly, lz, lz]), CELL_HELD));
        });
      });
    });
    return out;
  }, pool);
  return TSL.nodeObject(node);
}

/**
 * The surfaces' read of one level (TSL; the CPU reference is `volumeReadAt`): the light at `p` facing `n` from the
 * eight cells of the level round the point half a cell off it along `ng`, weighted trilinearly, only those holding
 * light counted, and (`w`) the weight the level's share goes by: for a surface the weight of the cells the level knows
 * where it reads some light, for a particle the weight of the light. A level whose window holds none of the bricks the
 * eight cells lie in is not read at all (its weight is 0 there anyway).
 *
 * Each cell has its own index load and all three faces toward the normal, at every distance, and on an Intel GPU
 * ({@link readLoopsOf}) its own call. A shorter program (the eight cells as one loop sharing the first cell's index
 * load, only the faces with a weight loaded, and one cell alone past a distance) drew white, green, magenta and black
 * pixels on roofs, gables and the ground by walls on the integrated GPU, while every value it computed, tested in the
 * same program, was finite and in range and the cells it read held sane light; a call a cell draws none.
 */
function levelRead(r: LevelRead): N {
  const node = new ProgramFunctionNode('vec4', `tlVolumeLevel${r.surface ? '' : 'Air'}${probeName(r.probe)}`, { p: ['vec3', r.p], ng: ['vec3', r.ng], n: ['vec3', r.n], origin: ['vec3', r.origin], dims: ['vec3', r.dims], row: ['int', r.row], cellM: ['float', r.cellM] }, ({ p, ng, n, origin, dims, row, cellM }) => {
    const own = { ...r, p, ng, n, origin, dims, row, cellM };
    const g = p.add(ng.mul(cellM.mul(VOLUME_READ_OFFSET_CELLS))).div(cellM).sub(0.5).toVar('tlVolumeAt');
    const i0 = g.floor().toVar('tlVolumeCell0');
    const f = g.sub(i0).toVar('tlVolumeFrac');
    const sum = vec3(0).toVar('tlVolumeSum');
    const ws = float(0).toVar('tlVolumeWeights');
    // A bit a cell holding light (k = x + 2y + 4z of the eight): counted once the cells a surface may read are known
    // (volumeReadReach).
    const held = uint(0).toVar('tlVolumeHeld');
    // The weight of the cells the level knows (in its window, in a kept brick), whether they hold light or not.
    const known = float(0).toVar('tlVolumeKnown');
    const b0 = i0.div(VOLUME_BRICK_CELLS).floor();
    const b1 = i0.add(1).div(VOLUME_BRICK_CELLS).floor();
    // The level's window holds one of the bricks the eight cells lie in.
    If(b1.greaterThanEqual(origin).all().and(b0.lessThan(origin.add(dims)).all()), () => {
      if (r.atOnce) cellsAtOnce(own, { i0, f, sum, ws, held, known });
      else if (r.cells !== null) cellsInLoop(own, r.cells, { i0, f, sum, ws, held, known });
      else cellsByCall(own, { i0, f, sum, ws, held, known });
    });
    return vec4(sum.div(max(ws, float(1e-4))), r.surface ? select(ws.greaterThan(0), known, float(0)) : ws);
  }, r.pool);
  return TSL.nodeObject(node);
}

/** What the eight cells of a level's read are gathered into: the first one, the point between them, and the sums. */
interface CellsSum {
  readonly i0: N;
  readonly f: N;
  readonly sum: N;
  readonly ws: N;
  readonly held: N;
  readonly known: N;
}

/** A cell's part of the bits and of the known weight (`light`: {@link cellRead}'s, `w`: the cell's weight, `bit`: its own). */
function takeCell({ held, known }: CellsSum, light: N, w: N, bit: N): void {
  If(light.w.greaterThan(CELL_KNOWN - 0.5), () => {
    known.addAssign(w);
  });
  If(light.w.greaterThan(CELL_HELD - 0.5), () => {
    held.bitOrAssign(bit);
  });
}

/** The eight cells, a call each. */
function cellsByCall(r: LevelRead, s: CellsSum): void {
  const { i0, f, sum, ws } = s;
  const lights = Array.from({ length: CELLS }, (_, k) => vec4(0).toVar(`tlVolumeLight${k}`));
  const weights = Array.from({ length: CELLS }, (_, k) => float(0).toVar(`tlVolumeW${k}`));
  for (let k = 0; k < CELLS; k++) {
    const pick = (a: 'x' | 'y' | 'z', bit: number): N => (((k >> bit) & 1) === 1 ? f[a] : f[a].oneMinus());
    const w = weights[k]!;
    w.assign(pick('x', 0).mul(pick('y', 1)).mul(pick('z', 2)));
    If(w.greaterThan(VOLUME_READ_MIN_WEIGHT), () => {
      const light = lights[k]!;
      light.assign(cellRead(r, i0.add(vec3((k >> 0) & 1, (k >> 1) & 1, (k >> 2) & 1))));
      takeCell(s, light, w, uint(1 << k));
    });
  }
  const m = r.surface ? reach(s.held, f, r.ng, 'tlVolume', null) : s.held;
  for (let k = 0; k < CELLS; k++) {
    const w = weights[k]!.mul(float(m.shiftRight(uint(k)).bitAnd(uint(1))));
    sum.addAssign(lights[k]!.xyz.mul(w));
    ws.addAssign(w);
  }
}

/** What a word's exponent bits are raised by to be a float's own: the power of two its three parts are of. */
const WORD_TO_FLOAT_EXPONENT = 127 - VOLUME_WORD.expBias - VOLUME_WORD.mantissaBits;

/** A word's light times `share`, its power of two made of the word's own bits. */
function wordShare(word: N, share: N): N {
  const scale = uintBitsToFloat(word.shiftRight(uint(27)).add(uint(WORD_TO_FLOAT_EXPONENT)).shiftLeft(uint(23)));
  return vec3(float(word.bitAnd(uint(511))), float(word.shiftRight(uint(9)).bitAnd(uint(511))), float(word.shiftRight(uint(18)).bitAnd(uint(511)))).mul(scale.mul(share));
}

/** The three faces toward `n`, and what each counts (the ambient cube's: the normal's square along its axis). */
const facesToward = (n: N): { readonly faces: N; readonly by: N } => ({
  faces: uvec3(select(n.x.lessThan(0), uint(1), uint(0)), select(n.y.lessThan(0), uint(3), uint(2)), select(n.z.lessThan(0), uint(5), uint(4))).toVar('tlCellFaces'),
  by: n.mul(n).toVar('tlCellBy'),
});

/**
 * The eight cells at once: the slots of all their bricks are asked for before any is waited for, and then all their
 * faces, whether they count or not. A lit surface's program holds so much that a graphics card keeps few pixels of it
 * under way, so what a pixel waits for is what it costs: cell after cell that is sixteen waits, this way two. The words
 * stay as they were read until the cells that count are known, so the light is added up once.
 */
function cellsAtOnce(r: LevelRead, s: CellsSum): void {
  const { n, index, pool } = r;
  const { i0, f, sum, ws, held, known } = s;
  const first = ivec3(i0).toVar('tlCellFirst');
  const brick = first.shiftRight(uvec3(VOLUME_BRICK_SHIFT)).toVar('tlCellBrick');
  const dims = ivec3(r.dims).toVar('tlCellDims');
  const inWindow = brick.sub(ivec3(r.origin)).toVar('tlCellInWindow');
  const wrapped = brick.sub(dims.mul(ivec3(vec3(brick).div(r.dims).floor()))).toVar('tlCellWrapped');
  // On each axis the nearer cell (the first one's) and the further one: their places in their bricks, whether the
  // further one's brick is the next, and what each weighs.
  const near = first.bitAnd(ivec3(VOLUME_BRICK_CELLS - 1)).toVar('tlCellNear');
  const past = near.add(1).toVar('tlCellPast');
  const over = past.shiftRight(uvec3(VOLUME_BRICK_SHIFT)).toVar('tlCellOver');
  const further = past.bitAnd(ivec3(VOLUME_BRICK_CELLS - 1)).toVar('tlCellFurther');
  const next = wrapped.add(over).toVar('tlCellNext');
  const nextAt = next.mul(ivec3(next.notEqual(dims))).toVar('tlCellNextAt');
  const beyond = inWindow.add(over).toVar('tlCellBeyond');
  const inside = (at: N): N => ivec3(at.greaterThanEqual(ivec3(0))).mul(ivec3(at.lessThan(dims)));
  const holds = [inside(inWindow).toVar('tlCellHolds0'), inside(beyond).toVar('tlCellHolds1')];
  const [place, column, share] = [[near, further], [wrapped, nextAt], [f.oneMinus().toVar('tlCellShare0'), f]];
  const { faces, by } = facesToward(n);
  const cells = Array.from({ length: CELLS }, (_, k) => {
    const pick = (of: readonly N[], a: 'x' | 'y' | 'z', bit: number): N => of[(k >> bit) & 1]![a];
    const slot = index.load(ivec2(pick(column!, 'x', 0).add(pick(column!, 'z', 2).mul(dims.x)), pick(column!, 'y', 1).add(r.row))).x;
    return { pick, slot: slot.mul(uint(pick(holds, 'x', 0).mul(pick(holds, 'y', 1)).mul(pick(holds, 'z', 2)))).toVar(`tlCellSlot${k}`) };
  });
  // (A cell without a brick reads the first one's words, which do not count.)
  const words = cells.map(({ pick, slot }, k) => {
    const b = max(slot, uint(1)).sub(uint(1));
    const cell = uint(pick(place!, 'x', 0)).add(uint(pick(place!, 'y', 1)).mul(uint(VOLUME_BRICK_CELLS))).add(uint(pick(place!, 'z', 2)).mul(uint(VOLUME_BRICK_CELLS ** 2)));
    const x = b.mod(uint(VOLUME_BRICKS_PER_ROW)).mul(uint(VOLUME_BRICK_TEXELS)).add(cell.mul(uint(VOLUME_FACES))).toVar(`tlCellAtX${k}`);
    const y = int(b.div(uint(VOLUME_BRICKS_PER_ROW))).toVar(`tlCellAtY${k}`);
    return (['x', 'y', 'z'] as const).map((a) => pool.load(ivec2(int(x.add(faces[a])), y)).x.toVar(`tlCell${a.toUpperCase()}${k}`));
  });
  // Of the cells with a weight: the known ones' weight, and a bit for each that holds light.
  const met = uint(0).toVar('tlCellMet');
  const weights = cells.map(({ pick, slot }, k) => {
    const w = pick(share!, 'x', 0).mul(pick(share!, 'y', 1)).mul(pick(share!, 'z', 2)).toVar(`tlCellWeight${k}`);
    const counts = w.greaterThan(VOLUME_READ_MIN_WEIGHT);
    const knows = counts.and(slot.notEqual(uint(0)));
    known.addAssign(select(knows, w, float(0)));
    met.bitOrAssign(select(counts, uint(1 << k), uint(0)));
    held.bitOrAssign(select(knows.and(words[k]![0]!.notEqual(uint(0))), uint(1 << k), uint(0)));
    return w;
  });
  const taken = held.toVar('tlCellTaken');
  if (r.surface) {
    If(held.notEqual(met), () => {
      taken.assign(reach(held, f, r.ng, 'tlVolume', r.cells));
    });
  }
  words.forEach(([wx, wy, wz], k) => {
    const w = weights[k]!.mul(float(taken.shiftRight(uint(k)).bitAnd(uint(1)))).toVar(`tlCellTakes${k}`);
    sum.addAssign(wordShare(wx!, by.x.mul(w)).add(wordShare(wy!, by.y.mul(w))).add(wordShare(wz!, by.z.mul(w))));
    ws.addAssign(w);
  });
}

/**
 * The eight cells in one loop, which ends at `end`. A cell takes over the slot of the one before it where both lie in
 * one brick, and its light is added as it comes: that is the light of the cells that count wherever each cell with a
 * weight holds some (a wall, a floor, most of a picture). Elsewhere the cells a surface may read are worked out then
 * ({@link reach}), and only where one that holds light is not among them does the loop run again, for those that are.
 * (The eight lights kept until the cells that count were known were an array gone through by number in every pixel,
 * which a graphics card keeps in its memory and not beside what it works with.)
 */
function cellsInLoop(r: LevelRead, end: N, s: CellsSum): void {
  const { n, probe, index, pool } = r;
  const { i0, f, sum, ws, held, known } = s;
  const ALL = uint((1 << CELLS) - 1);
  // The first cell's brick and its place in it; the brick's place in the window, and in the index (wrapped).
  const first = ivec3(i0).toVar('tlCellFirst');
  const brick = first.shiftRight(uvec3(VOLUME_BRICK_SHIFT)).toVar('tlCellBrick');
  const inBrick = first.bitAnd(ivec3(VOLUME_BRICK_CELLS - 1)).toVar('tlCellInBrick');
  const dims = ivec3(r.dims).toVar('tlCellDims');
  const inWindow = brick.sub(ivec3(r.origin)).toVar('tlCellInWindow');
  const wrapped = brick.sub(dims.mul(ivec3(vec3(brick).div(r.dims).floor()))).toVar('tlCellWrapped');
  const { faces, by } = facesToward(n);
  const wanted = ALL.toVar('tlCellWanted');
  // The brick the slot is of (a bit an axis: the first cell's or the next one along it).
  const of = uint(CELLS).toVar('tlCellSlotOf');
  const at = uvec2(0).toVar('tlCellSlotAt');
  const known1 = uint(0).toVar('tlCellSlotKnown');
  const light = (word: N, share: N): N => (probe === 'nodecode' ? vec3(float(word.bitAnd(uint(511))).mul(1 / 511)).mul(share) : wordShare(word, share));
  const add = (w: N, k: N, cell: N): void => {
    If(known1.notEqual(uint(0)), () => {
      known.addAssign(select(wanted.equal(ALL), w, float(0)));
      if (probe === 'index') {
        held.bitOrAssign(uint(1).shiftLeft(k));
        sum.addAssign(vec3(w.mul(0.3)));
        ws.addAssign(w);
        return;
      }
      const l = uvec3(cell.bitAnd(ivec3(VOLUME_BRICK_CELLS - 1)));
      const x = at.x.add(l.x.add(l.y.mul(uint(VOLUME_BRICK_CELLS))).add(l.z.mul(uint(VOLUME_BRICK_CELLS ** 2))).mul(uint(VOLUME_FACES))).toVar('tlCellAtX');
      const word = (face: N): N => pool.load(ivec2(int(x.add(face)), int(at.y))).x;
      const wx = word(faces.x).toVar('tlCellX');
      If(wx.notEqual(uint(0)), () => {
        const wy = word(faces.y).toVar('tlCellY');
        const wz = word(faces.z).toVar('tlCellZ');
        held.bitOrAssign(uint(1).shiftLeft(k));
        sum.addAssign(light(wx, by.x.mul(w)).add(light(wy, by.y.mul(w))).add(light(wz, by.z.mul(w))));
        ws.addAssign(w);
      });
    });
  };
  Loop(wanted.notEqual(uint(0)), () => {
    sum.assign(vec3(0));
    ws.assign(0);
    const met = uint(0).toVar('tlCellMet');
    Loop({ start: uint(0), end, type: 'uint', condition: '<', name: 'tlCellAt' }, ({ tlCellAt: k }: { tlCellAt: N }) => {
      const step = ivec3(int(k.bitAnd(uint(1))), int(k.shiftRight(uint(1)).bitAnd(uint(1))), int(k.shiftRight(uint(2)).bitAnd(uint(1)))).toVar('tlCellStep');
      const share = select(step.x.equal(int(1)), f.x, f.x.oneMinus()).mul(select(step.y.equal(int(1)), f.y, f.y.oneMinus())).mul(select(step.z.equal(int(1)), f.z, f.z.oneMinus())).toVar('tlCellWeight');
      If(share.greaterThan(VOLUME_READ_MIN_WEIGHT).and(wanted.shiftRight(k).bitAnd(uint(1)).equal(uint(1))), () => {
        met.bitOrAssign(uint(1).shiftLeft(k));
        const cell = inBrick.add(step).toVar('tlCellPlace');
        const next = cell.shiftRight(uvec3(VOLUME_BRICK_SHIFT)).toVar('tlCellNext');
        const which = uint(next.x.bitOr(next.y.shiftLeft(uint(1))).bitOr(next.z.shiftLeft(uint(2)))).toVar('tlCellWhich');
        If(which.notEqual(of), () => {
          of.assign(which);
          known1.assign(uint(0));
          const w = inWindow.add(next).toVar('tlCellWindow');
          If(w.greaterThanEqual(ivec3(0)).all().and(w.lessThan(dims).all()), () => {
            const i = wrapped.add(next).toVar('tlCellIndex');
            i.mulAssign(ivec3(i.notEqual(dims)));
            const slot = index.load(ivec2(i.x.add(i.z.mul(dims.x)), i.y.add(r.row))).x.toVar('tlCellSlot');
            If(slot.greaterThan(uint(0)), () => {
              known1.assign(uint(1));
              const b = slot.sub(uint(1)).toVar('tlCellSlotNumber');
              at.assign(uvec2(b.mod(uint(VOLUME_BRICKS_PER_ROW)).mul(uint(VOLUME_BRICK_TEXELS)), b.div(uint(VOLUME_BRICKS_PER_ROW))));
            });
          });
        });
        add(share, k, cell);
      });
    });
    const left = uint(0).toVar('tlCellLeft');
    if (r.surface) {
      If(wanted.equal(ALL).and(held.notEqual(met)), () => {
        const m = reach(held, f, r.ng, 'tlVolume', end);
        If(m.notEqual(held), () => {
          left.assign(m);
        });
      });
    }
    wanted.assign(left);
  });
}

/**
 * The cells of the eight a surface counts (TSL; the CPU twin is `volumeReadReach`): those a face step at a time from the
 * cell its point lies in through cells holding light (`held`: a bit a cell, k = x + 2y + 4z), or, where that cell holds
 * none, from another holding light: first one reached by steps off the surface alone, most toward the normal less the
 * point's distance to it, else the nearest; so a cell across a solid one (a roof's step, a turned wall's staircase, a
 * room's inner corner) is never read from the other side.
 */
function reach(held: N, f: N, ng: N, tag: string, end: N | null): N {
  const b = vec3(select(f.x.greaterThanEqual(0.5), float(1), float(0)), select(f.y.greaterThanEqual(0.5), float(1), float(0)), select(f.z.greaterThanEqual(0.5), float(1), float(0)));
  const k0 = uint(b.x).add(uint(b.y).mul(uint(2))).add(uint(b.z).mul(uint(4))).toVar(`${tag}K0`);
  const has = (m: N, k: N): N => m.shiftRight(k).bitAnd(uint(1)).equal(uint(1));
  const seed = uint(0).toVar(`${tag}Seed`);
  If(has(held, k0), () => {
    seed.assign(uint(1).shiftLeft(k0));
  }).Else(() => {
    const axes = ['x', 'y', 'z'] as const;
    // Per axis: a step's move along the normal (a cell's middle, toward the box's other half), the point's distance to
    // that half, and whether the normal has a part on the axis (a step off the surface).
    const toward = axes.map((a) => ng[a].mul(b[a].mul(-2).add(1)));
    const away = axes.map((a) => f[a].sub(0.5).abs());
    const along = axes.map((a) => select(ng[a].abs().lessThan(VOLUME_READ_OFF_SURFACE), float(1), float(0)));
    const best = float(-1e9).toVar(`${tag}Best`);
    const rankCell = (k: N): void => {
      const j = k.bitXor(k0);
      const step = axes.map((_, a) => float(j.shiftRight(uint(a)).bitAnd(uint(1))));
      const sum = (v: N[]): N => v[0]!.mul(step[0]!).add(v[1]!.mul(step[1]!)).add(v[2]!.mul(step[2]!));
      const far = sum(away);
      // Off the surface first (ranks above −4), then by nearness alone (below it).
      const rank = select(sum(along).greaterThan(0), far.add(4).negate(), sum(toward).sub(far));
      If(j.notEqual(uint(0)).and(has(held, k)).and(rank.greaterThan(best)), () => {
        best.assign(rank);
        seed.assign(uint(1).shiftLeft(k));
      });
    };
    if (end === null) for (let k = 0; k < CELLS; k++) rankCell(uint(k));
    else Loop({ start: uint(0), end, type: 'uint', condition: '<', name: 'tlCellRank' }, ({ tlCellRank: k }: { tlCellRank: N }) => rankCell(k));
  });
  const m = seed.toVar(`${tag}Reach`);
  // A shortest way between two of the eight through some of them is at most four steps (the longest path of a cube's
  // corners that never passes beside itself).
  for (let step = 0; step < 4; step++) {
    const spread = m.bitAnd(uint(0x55)).shiftLeft(uint(1)).bitOr(m.bitAnd(uint(0xaa)).shiftRight(uint(1)))
      .bitOr(m.bitAnd(uint(0x33)).shiftLeft(uint(2))).bitOr(m.bitAnd(uint(0xcc)).shiftRight(uint(2)))
      .bitOr(m.bitAnd(uint(0x0f)).shiftLeft(uint(4))).bitOr(m.bitAnd(uint(0xf0)).shiftRight(uint(4)));
    m.assign(held.bitAnd(m.bitOr(spread)));
  }
  return m;
}

/**
 * The read's loops in programs of the renderer's GPU: over the levels, and over a level's cells (null: a call each). A
 * shader's compiler puts every call's body in its place: eight cells of four levels each were most of what it had to
 * compile of a lit material, and that most of a level's loading time on a discrete GPU. An Intel GPU keeps the calls
 * (it drew wrong pixels with a loop: {@link levelRead}), and so does one that does not say what it is. `calls` and
 * `cellcalls` in the page's flag: all calls, and those of the cells alone.
 */
export function readLoopsOf(light: VoxelVolumeLight, renderer: unknown): ReadLoops | null {
  const vendor = deviceGpuInfoOf(renderer, 'webgpu').vendor?.toLowerCase();
  if (vendor === undefined || vendor === 'intel' || light.flag.calls === 'all') return null;
  const { levels, cells } = light.ends;
  if (light.flag.calls === 'cells') return { levels, cells: null, atOnce: false };
  // (The probes that leave a part of a cell's read out are the loop's.)
  return { levels, cells, atOnce: !light.flag.loop && light.flag.probe !== 'index' && light.flag.probe !== 'nodecode' };
}

/** What a level's read adds: the light so far and what is left for the next level. */
interface LevelsSum {
  readonly acc: N;
  readonly left: N;
}

/** Level's read `r`, its share by the weight `by`, held to `kept` of its light, added to `sum`. */
function takeLevel(sum: LevelsSum, r: N, by: N, kept: N): void {
  const a = smoothstep(float(0), float(VOLUME_FULL_WEIGHT), by);
  sum.acc.addAssign(r.xyz.mul(a.mul(sum.left).mul(kept)));
  sum.left.mulAssign(a.oneMinus());
}

/** The value of `values` for `level` (int; TSL): one number or vector a level. */
function ofLevel(level: N, values: readonly N[]): N {
  return values.slice(0, -1).reduceRight<N>((rest, v, l) => select(level.equal(int(l)), v, rest), values.at(-1));
}

/**
 * The read over the levels (TSL; the CPU reference is `volumeReadLevels`): level 0, then each coarser level for what the
 * finer ones left (a level takes the smooth step to {@link VOLUME_FULL_WEIGHT} of what is left: a surface's of the
 * weight of the cells the level knows where it reads some light, a particle's of its weight; a coarse level is not read
 * once less than {@link VOLUME_LEFT_MIN} is left, so a surface beside its 0.5 m cells reads only them).
 * `cap`: the coarse levels' light held to the stand-in's (`volumeCoarseCap`; null: none). `loops`: the levels, and the
 * cells of each, in a loop ({@link readLoopsOf}); null: a call each.
 * Returns the light and the weight it holds (0: no level holds light here; the flat term stays).
 */
function volumeReadLevels(light: VoxelVolumeLight, p: N, ng: N, n: N, nearest: boolean, cap: { limit: N; on: N } | null, loops: ReadLoops | null): { light: N; weight: N } {
  const { flag, pool, index, originNodes: origins } = light;
  const read = { pool, index, surface: !nearest, probe: flag.probe, cells: loops?.cells ?? null, atOnce: loops?.atOnce ?? false };
  const first = flag.levels === 'coarse' ? 1 : 0;
  // A particle's level 0 is the one cell its centre lies in, alone.
  const oneCell = (at: { p: N; ng: N; n: N }, sum: LevelsSum): void => {
    const r = cellRead({ ...read, ...at, ...levelAt(origins, 0) }, at.p.div(volumeCellM(0)).floor()).toVar('tlVolume0');
    takeLevel(sum, r, r.w.greaterThan(CELL_HELD - 0.5).select(float(1), float(0)), float(1));
  };
  if (loops !== null) {
    const inputs: Record<string, readonly [string, N]> = { p: ['vec3', p], ng: ['vec3', ng], n: ['vec3', n], ...(cap !== null ? { limit: ['float', cap.limit], on: ['float', cap.on] } : {}) };
    const node = new ProgramFunctionNode('vec4', `tlVolumeLevels${nearest ? 'Air' : ''}${cap !== null ? 'Capped' : ''}`, inputs, ({ p, ng, n, limit, on }) => {
      const sum: LevelsSum = { acc: vec3(0).toVar('tlVolumeLight'), left: float(1).toVar('tlVolumeLeft') };
      if (nearest && first === 0) oneCell({ p, ng, n }, sum);
      Loop({ start: int(nearest ? 1 : first), end: loops.levels, type: 'int', condition: '<', name: 'tlLevel' }, ({ tlLevel: level }: { tlLevel: N }) => {
        If(sum.left.lessThanEqual(VOLUME_LEFT_MIN), () => {
          Break();
        });
        const at = Array.from({ length: VOLUME_LEVELS }, (_, l) => levelAt(origins, l));
        const r = levelRead({ ...read, p, ng, n, origin: ofLevel(level, at.map((a) => a.origin)), dims: ofLevel(level, at.map((a) => a.dims)), row: ofLevel(level, at.map((a) => a.row)), cellM: ofLevel(level, at.map((a) => a.cellM)) }).toVar('tlVolumeOfLevel');
        takeLevel(sum, r, r.w, limit === undefined ? float(1) : volumeCoarseCap(TSL_SCALAR_OPS, [r.x, r.y, r.z], limit, select(level.greaterThan(int(0)), on, float(0))));
      });
      const weight = sum.left.oneMinus();
      return vec4(sum.acc.div(max(weight, float(1e-4))), weight);
    }, pool);
    const r = TSL.nodeObject(node).toVar('tlVolumeRead');
    return { light: r.xyz, weight: r.w };
  }
  const sum: LevelsSum = { acc: vec3(0).toVar('tlVolumeLight'), left: float(1).toVar('tlVolumeLeft') };
  const last = flag.levels === 'level0' ? 1 : VOLUME_LEVELS;
  for (let level = first; level < last; level++) {
    const take = (): void => {
      if (nearest && level === 0) return oneCell({ p, ng, n }, sum);
      const r = levelRead({ ...read, p, ng, n, ...levelAt(origins, level) }).toVar(`tlVolume${level}`);
      takeLevel(sum, r, r.w, level > 0 && cap !== null ? volumeCoarseCap(TSL_SCALAR_OPS, [r.x, r.y, r.z], cap.limit, cap.on) : float(1));
    };
    if (level === first) take();
    else If(sum.left.greaterThan(VOLUME_LEFT_MIN), take);
  }
  const weight = sum.left.oneMinus().toVar('tlVolumeWeight');
  return { light: sum.acc.div(max(weight, float(1e-4))), weight };
}

/** Where level `level` lies in the volume's textures and in the world. */
function levelAt(origins: readonly N[], level: number): Pick<LevelRead, 'origin' | 'dims' | 'row' | 'cellM'> {
  return { origin: origins[level]!, dims: vec3(...VOLUME_LEVEL_WINDOWS[level]!), row: int(VOLUME_INDEX_ROW_BASE[level]!), cellM: float(volumeCellM(level)) };
}

/**
 * The volume's light at a point in open air (fog: no surface to step off), read as a lit particle's centre is: facing
 * the eye `eye`, level 0 from the one cell the point lies in, the coarse levels from their eight cells round it (TSL;
 * the CPU reference is `volumeParticleRead`). Null where the page reads no volume (`?surfaceRead=0`, or a flag that
 * leaves particles out): the caller keeps its flat term. Binds the pool and the index (two textures) in its stage.
 * `renderer`: whose programs it is built for (null: not known, a call a level).
 */
export function volumeOpenAirRead(light: VoxelVolumeLight, p: N, eye: N, renderer: unknown): { light: N; weight: N } | null {
  const flag = light.flag;
  if (!flag.read || (flag.kinds & VOLUME_READ_KINDS.particle) === 0) return null;
  return volumeReadLevels(light, p, vec3(0), towardEye(eye, p), true, null, readLoopsOf(light, renderer));
}

/** The direction from `p` to the eye (in a function's own statements). */
function towardEye(eye: N, p: N): N {
  const way = eye.sub(p).toVar();
  return vec3(...towardEyeSteps(TSL_SCALAR_OPS, way.x, way.y, way.z));
}

/** The volume's light among a build's lights (null: none). */
function volumeLightOf(builder: N): VoxelVolumeLight | null {
  const lights = (builder.lightsNode?.getLights?.() ?? []) as THREE.Object3D[];
  return (lights.find(readVolumeLight) as VoxelVolumeLight | undefined) ?? null;
}

let refreshed = false;

/** Teach a renderer the volume's light, and the draws that read it to bind the index of the windows shown. */
export function registerVoxelLightVolume(): void {
  VoxelVolumeLight.registerNode(VoxelVolumeLightNode as never);
  if (refreshed) return;
  refreshed = true;
  addRefreshRule('light-volume', (needs, builder) => {
    // (A draw that is asked what it reads finds the other index by itself.)
    const light = asksInputs(builder) ? null : volumeLightOf(builder);
    return light === null ? null : refreshOnShown(needs, light);
  });
}
