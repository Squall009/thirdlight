/**
 * Stored copies drawn on the GPU: rule scatter's baked copies (trees, rocks)
 * and the instance brush's hand-placed sets. One draw per mesh of the model
 * and level; their places come from the data (a copy texture), not from a
 * hash.
 *
 * - **WebGPU: rows of the culled-instance table.** At its first draw a set
 *   asks the scene's table (`occlusion-instances.ts`) to take it: its copies
 *   are then picked in compute every frame (level with hysteresis and a
 *   cross-fade, thinning, frustum, and the depth pyramid where occlusion
 *   culling runs; `copy-rows.ts`, `copy-rows-select.ts`) and its draws read
 *   their lists through indirect draws (`copy-rows-draw.ts`). The page only
 *   hides the draws no copy can reach now, and picks the blocks' levels of a
 *   set whose blocks draw one level each.
 * - **WebGL 2 (no compute): the vertex stage.** Per frame (when the view or
 *   the set changed) the page lists, per draw, the blocks of copies
 *   (`copies-prepare.ts`) whose levels it may draw, and the vertex stage
 *   places each instance, chooses the copy's level by its own distance and
 *   size (the shared screen-size rule, without hysteresis) and thins it by
 *   its rank (`cover-gpu.ts`'s placement hook applies it). Each list holds the
 *   blocks the view sees first, then the other candidates (a shadow map needs
 *   casters off screen), then, for the most detailed level, every other block
 *   (a cached static shadow map draws every copy at that level). Which part a
 *   pass draws is chosen right before it (`onBeforeRender`).
 *
 * A rule's `shadowDistance` draws its copies near the eye again into the
 * moving shadow map only (shadow-only draws, culled past the distance).
 *
 * Every draw of every set shares one vertex stage per path: what differs per
 * draw (its textures or rows, eye, level, distances) is bound per object, so
 * the sets of a scene build one program per material and vertex layout.
 *
 * Copies keep an identity only where something asks for one: a ray picks a
 * copy, an editor writes one (`setCopies`), the diagnostics count them. Those
 * walk the copies on the page when asked, never per frame.
 *
 * A set with nothing of its own (`shareKey`) may draw through its model's
 * shared draws (`copy-share.ts`): its own meshes then stay hidden in its
 * entity, culled as ever, and what its cull wants drawn the share draws.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { RenderObjectRefreshType } from 'three';
import { NodeMaterial, type NodeBuilder } from 'three/webgpu';
import { INTERACTOR_DEFAULTS, INSTANCE_FLOATS } from '@thirdlight/project-model';
import { lodLevelOf, lodLevelStep } from '@thirdlight/shared';

import { CULLED_COPIES_KEY, INSTANCE_CULLER_KEY, PAINT_SLOT_ATTRIBUTE, setGpuCopyColumns, showForStaticPass } from './attribute-instancing';
import { reportsOwnCasts, setCasterBoundsTest, type StaticShadowRevision } from './shadow-casters';
import { SetStaticCast, type SetCasterCounts } from './set-static-cast';
import { addStaticDrawScope, markStaticDraw } from './static-draws';
import { buildDrawsCopyRows, COPY_ROW_KEY, COPY_ROWS_ATTRIBUTE, installCopyRows, rowsColumn, rowsIndex, rowsPlacement, TableRowDraw, type CopyRowDraw } from './copy-rows-draw';
import { LiveRowsSource, type RowsKept } from './copy-rows-source';
import type { CopyRowsMesh, CopyRowsSource } from './copy-rows';
import { type CopyCamera, type CopyRowBinding, type InstanceOcclusion } from './occlusion-instances';
import { vertexReachOf } from './vertex-reach';
import { CUTAWAY_LAYER } from './cutaway-layer';
import { CopyBlocksCull, litWithin, NEEDS_LIT, NEEDS_SEEN } from './copies-cull';
import { BLOCK_FLOATS, COPY_ROW, COPY_TEXEL_FLOATS, COPY_TEXELS, copyDensityAt, copyDensitySteps, copyRank, meanScale, measureBlock, prepareCopies, writeCopyTexels, type PreparedCopies } from './copies-prepare';
import { COVER_DRAW_KEY, installCoverPlacement, type CoverPlacement } from './cover-gpu';
import { COPY_ROW_FLOATS, modelSphereOf, type CopyDrawEnd } from './copy-rows-rule';
import { rigidUniformScale } from './copy-rows-share';
import { ownDrawKeys, SHARED_ROWS_KEY, type ModelShare, type ShareMember } from './copy-share';
import { OVERRIDES_KEY, RUNTIME_VALUES_KEY } from './material-graph';
import { disposeSharingGeometry } from './dispose';
import { BEFORE_PROGRAM_KEY, choosesWhatIsDrawn, type BeforeProgram } from './draw-hooks';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { INSTANCE_SET_KEY, instanceSetPlan, type BuiltInstanceSet, type InstancePlanOptions, type InstanceSetOptions, type InstanceSetPlan, type InstanceSetStats } from './instancing';
import { TAN_HALF_REFERENCE } from './instance-lod';
import { lodSwitchesOf, LodTuning, pickLodLevel, type LodSwitch } from './lod-switch';
import { KEEP_MATERIAL_KEY } from './material-keys';
import { setCopyBend, setCopyRoot } from './node-materials';
import { PAINT_COPIES_KEY, PAINT_MESH_KEY, PAINT_STREAM_KEY } from './vertex-paint-draw';
import { CulledWithGroup, maxScaleOf, nextGuardPart, SphereSide, STATIC_SHADOW_CAMERA_KEY, VIEW_CULL_KEY, type CullView, type ViewCullable, type ViewCullRest } from './view-cull';
import { measurePreparedCopies, TEXTURE_NEEDS_MEASURE_KEY, type TextureNeedsCoverage, type TextureNeedsView } from './texture-needs';
import { EyeNodes } from './view-eyes';
import { addRefreshRule, watched, type NeedsRefresh } from './observer-refresh';
import { texelTexture } from './texel-texture-node';
import type { ModelInstance } from './visual';
import { DRAWN_ELSEWHERE_KEY, programKeyOf, type WarmDraw } from './program-warmer';
import { dropMark } from './user-marks';
import { levelNearestMetres, syncWindStill, windKeyOf } from './wind-reach';

const TSL: N = TSLTyped;
const { Fn, Loop, abs, float, instanceIndex, int, ivec2, length, max, modelWorldMatrix, normalLocal, normalize, positionLocal, positionPrevious, select, tangentLocal, uint, uniform, vec3, vec4 } = TSL;

/** `mesh.userData[GPU_COPIES_KEY]`: the draw's state its vertex stage binds ({@link CopyDraw}). */
export const GPU_COPIES_KEY = '__tlGpuCopies';
/** The marker attribute of a copies draw's geometry: its program is its own (the source's position, never read under this name). */
const GPU_COPIES_ATTRIBUTE = 'tlGpuCopies';
/** Entries a row of a draw's list texture holds. */
const LIST_ROW = 1024;
/**
 * Texels a list's header starts with: copies per block, reach (m), world
 * scale and how readily the copies give way to subjects; the level it
 * draws, the group's level count, whether the last level culls and how the
 * level is decided; the density falloff. The group's switch distances
 * follow, four a texel, as many as its model has levels; then the entries.
 */
const LIST_FIXED_HEADER = 3;
/** How much larger the bounds of copies that come and go are made than what they have to hold. */
const BOUNDS_AHEAD = 1.25;
/** Texels before a list's entries for a LOD group of `levels` levels. */
const listHeaderTexels = (levels: number): number => LIST_FIXED_HEADER + Math.ceil(levels / 4);
/**
 * How long a row draw stays shown after no block could reach its level (ms): longer than a level's cross-fade and
 * than the table's read-back of its lists' counts, which keeps it shown while the GPU still counts copies there.
 */
const COPY_ROW_SHOWN_MS = 1500;
/** A switch distance never reached (a slot past the model's levels). */
const NEVER = 3.4e38;

const floatTexture = (data: Float32Array, width: number, height: number): THREE.DataTexture => {
  const t = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
};

/**
 * What a draw binds before it has data (never read: its list is empty). One
 * each: three keys a texture uniform by its texture, so two nodes built with
 * the same one would share one binding.
 */
const NO_COPIES = floatTexture(new Float32Array(4), 1, 1);
const NO_LIST = floatTexture(new Float32Array(4), 1, 1);

/** One draw's per-object inputs (vec4s, so a draw updates a handful of uniforms). */
interface CopyDraw {
  readonly set: GpuCopySet;
  readonly list: CopyList;
  readonly local: THREE.Matrix4;
}

const drawOf = (object: THREE.Object3D | null | undefined): CopyDraw | undefined => object?.userData[GPU_COPIES_KEY] as CopyDraw | undefined;
const copiesTexture: N = texelTexture(NO_COPIES);
const listTexture: N = texelTexture(NO_LIST);
const ZERO4 = new THREE.Vector4(0, 0, 0, 0);
const IDENTITY = new THREE.Matrix4();
/**
 * The view's eyes and metres → level units (over its zoom and the project's
 * bias): one value for every draw of the frame, so a moving view refreshes no
 * draw's own bindings.
 */
const viewEyes = new EyeNodes();
const uToDistance: N = uniform(1);

/**
 * Whether the pass is a cached static shadow map's (1) or not (0); and on the
 * way the draw's textures are bound (its set's copies, its list). Everything
 * else a draw reads is its list's header: a draw updates two uniforms.
 */
const uStatic: N = uniform(0).onObjectUpdate(({ object, camera }: { object: THREE.Object3D; camera?: THREE.Camera | null }) => {
  const d = drawOf(object);
  copiesTexture.value = d?.set.texture ?? NO_COPIES;
  listTexture.value = d?.list.texture ?? NO_LIST;
  return camera?.userData[STATIC_SHADOW_CAMERA_KEY] === true ? 1 : 0;
});
const uLocal: N = uniform(new THREE.Matrix4()).onObjectUpdate(({ object }: { object: THREE.Object3D }) => drawOf(object)?.local ?? IDENTITY);

/** This instance's copy: its texels, slot and whether it is drawn by this draw (vertex stage). */
function copyNodes(): { kept: N; pos: N; quat: N; scale: N; paint: N; slot: N; bend: N } {
  // The list's header (its first row's first texels): see `writeHeader`.
  const head = (i: number): N => listTexture.load(ivec2(i, 0));
  const h0 = head(0);
  const uLevel = head(1);
  const uDensity = head(2);
  const distanceTexels = uint(uLevel.y).add(3).div(4);
  const B = uint(h0.x);
  const idx = uint(instanceIndex);
  const b = idx.div(B);
  const k = idx.sub(b.mul(B));
  const e = b.add(uint(LIST_FIXED_HEADER)).add(distanceTexels);
  const entry = listTexture.load(ivec2(int(e.mod(uint(LIST_ROW))), int(e.div(uint(LIST_ROW)))));
  const slot = uint(entry.x).add(k);
  const col = int(slot.mod(uint(COPY_ROW))).mul(COPY_TEXELS);
  const row = int(slot.div(uint(COPY_ROW)));
  const t0 = copiesTexture.load(ivec2(col, row));
  const t1 = copiesTexture.load(ivec2(col.add(1), row));
  const t2 = copiesTexture.load(ivec2(col.add(2), row));
  const world = modelWorldMatrix.mul(vec4(t0.xyz, 1)).xyz.toVar();
  const metres = length(world.sub(viewEyes.nearest(world))).toVar();
  // Vars, so the copy's reads are made once before the level loop rather than in it.
  const d = metres.mul(uToDistance).toVar();
  const s = max(max(abs(t2.x), abs(t2.y)), abs(t2.z)).mul(h0.z).toVar();
  const isStatic = uStatic.greaterThan(0.5);
  // The shared screen-size rule (`lodLevelStep`), switch by switch; this path keeps no level per copy (no hysteresis).
  const reached = float(0).toVar();
  const open = float(1).toVar();
  Loop({ start: uint(1), end: uint(uLevel.y), type: 'uint', condition: '<' }, ({ i }: { i: N }) => {
    const at = listTexture.load(ivec2(int(i.div(4)).add(LIST_FIXED_HEADER), 0));
    const m = i.mod(4);
    const switchAt = select(m.equal(0), at.x, select(m.equal(1), at.y, select(m.equal(2), at.z, at.w)));
    const acc = lodLevelStep(TSL_SCALAR_OPS, { level: reached, open }, d, switchAt.mul(s), float(0));
    reached.assign(acc.level);
    open.assign(acc.open);
  });
  const level = select(isStatic, float(0), reached);
  const last = uLevel.y.sub(1);
  const culled = uLevel.z.greaterThan(0.5).and(level.greaterThanEqual(last));
  // Mode 0: the copy's own level is the draw's; 1: every listed copy not past its cull size (a mesh outside the levels, or
  // the list's blocks are at its level).
  const mine = select(uLevel.w.greaterThan(0.5), culled.not(), abs(level.sub(uLevel.x)).lessThan(0.5).and(culled.not()));
  // The rule of `copyDensityAt` (a static map keeps every copy).
  const share = copyDensitySteps(TSL_SCALAR_OPS, d, uDensity.x.mul(s), uDensity.y.mul(s), uDensity.z);
  const thins = uDensity.w.greaterThan(0.5).and(isStatic.not());
  const keep = select(thins, t0.w.lessThan(share), float(1).greaterThan(0));
  const kept = float(k).lessThan(entry.y).and(mine).and(keep).and(metres.lessThanEqual(h0.y)).and(s.greaterThan(0));
  return { kept, pos: t0.xyz, quat: t1, scale: t2.xyz, paint: t2.w, slot, bend: h0.w };
}

/** `v` turned by unit quaternion `q`. */
const rotate = (q: N, v: N): N => {
  const t = TSL.cross(q.xyz, v).mul(2);
  return v.add(t.mul(q.w)).add(TSL.cross(q.xyz, t));
};

/** A scale safe to divide by (a copy shrunk to nothing is not drawn anyway). */
const safeScale = (s: N): N => select(abs(s).lessThan(1e-6), vec3(1), s);

/** The placement every copies draw shares: the copy's matrix times the mesh's place in the model, or nothing when not kept. */
const copiesPlacement: CoverPlacement = {
  place: Fn((builder: NodeBuilder) => {
    const c = copyNodes();
    const point = (p: N): N => rotate(c.quat, uLocal.mul(vec4(p, 1)).xyz.mul(c.scale)).add(c.pos);
    setCopyRoot(builder, c.pos, point);
    setCopyBend(builder, c.bend);
    positionLocal.assign(select(c.kept, point(positionLocal), c.pos));
    const b = builder as unknown as { needsPreviousData?: () => boolean; hasGeometryAttribute?: (name: string) => boolean };
    // Velocity passes: the copies stand still (their previous place is this one).
    if (b.needsPreviousData?.() === true) positionPrevious.assign(select(c.kept, point(positionPrevious), c.pos));
    if (b.hasGeometryAttribute?.('normal') !== false) normalLocal.assign(normalize(rotate(c.quat, normalize(uLocal.mul(vec4(normalLocal, 0)).xyz).div(safeScale(c.scale)))));
    // A normal map's own frame turns with the copy.
    if (b.hasGeometryAttribute?.('tangent') === true) tangentLocal.assign(rotate(c.quat, uLocal.mul(vec4(tangentLocal, 0)).xyz.mul(c.scale)));
  }, 'void') as unknown as () => void,
};

/** Column `i` of the copy's matrix as an instance set's columns hold it (column 0's w: the paint slot); zero when not kept. */
function copyColumn(i: number): N {
  const c = copyNodes();
  if (i === 3) return vec4(c.pos, 1);
  const axis = i === 0 ? vec3(c.scale.x, 0, 0) : i === 1 ? vec3(0, c.scale.y, 0) : vec3(0, 0, c.scale.z);
  const col = select(c.kept, rotate(c.quat, axis), vec3(0));
  return vec4(col, i === 0 ? c.paint : float(0));
}

/** What a copies draw binds: its set, the set's revision and its textures' versions. */
interface CopiesBound {
  readonly set: GpuCopySet;
  readonly revision: number;
  readonly copies: number;
  readonly list: THREE.Texture;
  readonly listVersion: number;
}
type CopiesDraw = NonNullable<ReturnType<typeof drawOf>>;
const takeBound = (d: CopiesDraw): CopiesBound => ({ set: d.set, revision: d.set.revision, copies: d.set.texture.version, list: d.list.texture, listVersion: d.list.texture.version });
const bindsAs = (was: CopiesBound, d: CopiesDraw): boolean => was.set === d.set && was.revision === d.set.revision && was.copies === d.set.texture.version && was.list === d.list.texture && was.listVersion === d.list.texture.version;

/** What a copies draw's render object last bound. */
const boundSeen = new WeakMap<object, CopiesBound>();

/**
 * A full refresh whenever what a copies draw binds changed since its last
 * draw, else three's own answer: three updates an object's uniforms and
 * bindings only when its observer sees a change it knows of, and a draw's
 * eye, lists and copies are none of those.
 */
function refreshOnCopiesChange(base: NeedsRefresh): NeedsRefresh {
  const refreshed: NeedsRefresh = (renderObject, frame) => {
    const refresh = base(renderObject, frame);
    const d = drawOf(renderObject.object);
    if (d === undefined) return refresh;
    const was = boundSeen.get(renderObject);
    if (was !== undefined && bindsAs(was, d)) return refresh;
    boundSeen.set(renderObject, takeBound(d));
    return RenderObjectRefreshType.FULL;
  };
  return watched(refreshed, {
    own: ({ object }) => {
      const d = drawOf(object);
      if (d === undefined) return () => drawOf(object) === undefined;
      const was = takeBound(d);
      return () => {
        const now = drawOf(object);
        return now !== undefined && bindsAs(was, now);
      };
    },
  });
}

/** A set's own draw or a model's shared draw of its sets. */
function isSetDraw(o: THREE.Object3D | null | undefined): boolean {
  return drawOf(o) !== undefined || o?.userData[SHARED_ROWS_KEY] === true;
}

let installed = false;

/** Teach the node materials to draw copies sets (idempotent). */
export function installGpuCopies(): void {
  if (installed) return;
  installed = true;
  installCoverPlacement();
  installCopyRows();
  // A set's draws are three-static (unless the set moves by itself): their compare is the static draws' rule. Asked of
  // every row build too, since a build is shared by the draws of one program key (a cover's row may have made it).
  addStaticDrawScope((builder) => isSetDraw((builder as unknown as { object?: THREE.Object3D | null }).object) || buildDrawsCopyRows(builder));
  addRefreshRule('gpu-copies', (needs, builder) => (drawOf((builder as unknown as { object?: THREE.Object3D | null }).object) !== undefined && !buildDrawsCopyRows(builder) ? refreshOnCopiesChange(needs) : null));
  // A set adopted by the culled-instance table reads its copies as the table's rows (WebGPU); else from its texture.
  setGpuCopyColumns({
    has: (builder) => isSetDraw((builder as unknown as { object?: THREE.Object3D | null }).object),
    column: (i) => Fn((builder: NodeBuilder) => (buildDrawsCopyRows(builder) ? rowsColumn(i, builder) : copyColumn(i)))(),
    index: () => Fn((builder: NodeBuilder) => (buildDrawsCopyRows(builder) ? rowsIndex(builder) : copyNodes().slot))(),
  });
}

/** A list of blocks one or more draws (meshes of one level) share. */
interface CopyList {
  /** The LOD group and level it draws (group -1: the meshes outside every group, drawn unless the copy is culled). */
  readonly group: number;
  readonly level: number;
  /** Copies past this many metres are not listed or drawn (a near-shadow list; else infinite). */
  readonly reach: number;
  /** A cached static shadow map draws every block from it (the most detailed level of a set's own draws). */
  readonly staticAll: boolean;
  /** How its vertex stage decides a copy's level: 0 its own is the list's, 1 every listed copy drawn unless past its cull size (the list holds its blocks). */
  readonly mode: number;
  /** Texels before its entries (`listHeaderTexels`). */
  readonly header: number;
  data: Float32Array;
  texture: THREE.DataTexture;
  /** Blocks the view sees, candidates (seen or not), and all listed (with the rest for a static map). */
  nView: number;
  nCand: number;
  nAll: number;
  /** Copies in the blocks the view sees (diagnostics). */
  copiesInView: number;
  /** Index of the first draw in `this.draws` referencing this list (-1 until created). */
  firstDrawIndex: number;
  /** Drawn as table rows: shown to the view, and to shadow cameras, until then (ms; a fade out of its level may still be running). */
  shownUntil: number;
  castUntil: number;
  /** Scratch flag for whether any draw using this list still needs dynamic shadow coverage. */
  needLit: boolean;
}

/** One of a set's draws (a mesh of one level), and what its mark past the wind's reach was last worked out from (`windKeyOf`; '': not yet). */
interface SetDraw {
  readonly index: number;
  readonly mesh: THREE.Mesh;
  readonly list: CopyList;
  readonly part: InstanceSetPlan['parts'][number];
  readonly near: boolean;
  readonly geometry: THREE.InstancedBufferGeometry;
  readonly binding: CopyRowBinding;
  readonly row: CopyRowDraw;
  windKey: string;
  /** Its cull wants it drawn (shown, or drawn by its share while the set shares). */
  wanted: boolean;
  /** Whether {@link setWanted} has applied {@link wanted} to the mesh/share at least once. */
  wantedSet: boolean;
  /** Whether it cast into the frame's own shadow maps, not from the static one, when the set was last culled. */
  live: boolean;
}

/** How a copies set is made: an instance set's options, its copies prepared ahead (a worker's), and a shadow-only draw near the eye. */
export interface GpuCopySetOptions extends InstanceSetOptions, InstancePlanOptions {
  /**
   * Each copy takes its own level by its own distance and size (else each
   * block of copies one level, picked at its centre for its copies' mean
   * size: a block across a switch point is listed once, not in two draws).
   */
  readonly lodPerCopy?: boolean;
  readonly preparedCopies?: PreparedCopies;
  /** Also draw the copies within this many metres of the eye into the moving shadow maps only (shadow-only draws). */
  readonly shadowDistance?: number;
  /** How readily a foliage material's copies give way to the view's subjects (a scatter rule's `bendAway`; absent: 1). */
  readonly bendAway?: number;
  /**
   * Where the copies end by their model's size (the culled table's path): metres of end a metre of the model's size
   * (at scale 1, times each copy's scale), within `min`…`max`, the last `share` dithered out. Absent: no end.
   */
  readonly end?: CopyBandEnd;
  /**
   * Where the copies end, asked at each cull (over `end`): a world's draw distances, which change with the quality
   * level the page draws at; null: no end.
   */
  readonly endOf?: () => CopyBandEnd | null;
  /**
   * What `endOf`'s answer depends on, as a number that changes whenever it may answer otherwise (its scene's worlds, the
   * quality level): `endOf` is asked only when it changed. Absent: asked at every cull.
   */
  readonly endStamp?: () => number;
  /** Each copy's presence word (`copyPresenceWord`, by the copies' order as given; absent: every copy simply there). */
  readonly presence?: Float32Array;
  /**
   * Its copies come and go in place (`copy-places.ts`): one shrunk to nothing is not there, so nothing is looked for or
   * counted where only such lie, and what is told of where its copies are (its draws' bounds) grows ahead of them.
   */
  readonly comesAndGoes?: boolean;
  /** Told when its draws' bounds, which hold all of its copies, are others than they were. */
  readonly bounded?: () => void;
  /**
   * The scene's static shadow casters' revision: the set casts into the key light's cached static map unless it moves
   * (`set-static-cast.ts`), and reports its arrivals and changes there. Absent or null: it casts as its marks say.
   */
  readonly staticShadows?: StaticShadowRevision | null;
  /** It or an entity above it moves by itself (the residency's rule): never a static caster. */
  readonly movesByItself?: boolean;
}

/** A copy written where it is: its transform (position, quaternion, scale; scale 0: nothing there), its presence word, or both. */
export interface CopyWrite {
  readonly index: number;
  readonly transform?: readonly number[];
  readonly presence?: number;
}

/** A set's end by its model's size before the model is known (`GpuCopySetOptions.end`). */
export interface CopyBandEnd {
  readonly metresPerSize: number;
  readonly min: number;
  readonly max: number;
  readonly share: number;
  /** Seconds a copy's presence word fades over (its world's draw block's). */
  readonly fadeS: number;
}

/**
 * An instance set's far levels by its `impostorSize`: below that screen size its model's impostor quad (once baked),
 * and, when its scene's world gives the copies an end, its last level kept out to that end instead of the model's cull
 * level (the quad; the model's last level while the quad is baked or when it is past the impostors' budget), so a
 * copy shows as far as it is drawn and never past it. Without `impostorSize`: nothing changes.
 */
export function setImpostorLevels(quad: THREE.Mesh | null, size: number | undefined, end: CopyBandEnd | null): Pick<GpuCopySetOptions, 'impostor' | 'keepLastLevel'> {
  if (size === undefined) return {};
  return { ...(quad !== null ? { impostor: { mesh: quad, size } } : {}), ...(end !== null ? { keepLastLevel: true } : {}) };
}

/** A built copies set: an instance set's surface, culled once a frame through its draws. */
export interface GpuCopySetHandle extends BuiltInstanceSet {
  /** Bytes of the copies' rows (their transforms and paint slots as the draws read them). */
  readonly rowBytes: number;
  /** The shadow-only draws near the eye (empty without a `shadowDistance`). */
  readonly nearShadows: readonly THREE.Mesh[];
  /** The draws its own (not the near shadows'). */
  readonly drawMeshes: readonly THREE.Mesh[];
  /**
   * Its own draws held for a precompile (program-warmer.ts): a level no copy draws at yet has its program built
   * too. `built` holds the keys of the programs built so far (a set's draws share theirs with every set of the
   * same material and layout).
   */
  warmDraw(built: Set<string>): WarmDraw;
  /** What it must share with another set to draw through one model's shared draws (null: it keeps its own rows). */
  shareKey(): string | null;
  /** Draw through `share` from now on. */
  joinShare(share: ModelShare): void;
  /** The set as a share's member. */
  readonly member: ShareMember;
  /** One that only has another presence word stays where it is. */
  setCopies(writes: readonly CopyWrite[]): void;
  /** Its casting draws by where they cast (added to `out`). */
  casterCounts(out: SetCasterCounts): void;
}

const scratchV = new THREE.Vector3();
const scratchM = new THREE.Matrix4();
const scratchQ = new THREE.Quaternion();
const scratchS = new THREE.Vector3();
const scratchP = new THREE.Vector3();
const scratchSphere = new THREE.Sphere();

/** Whether a set may be left to rest by the view's culler: never while something of it changed. */
class SetRest implements ViewCullRest {
  still = false;
  visited = false;
  news = 0;
  /** Its own part, or that of the share it draws through: a share's sets are culled again in one picture. */
  part = nextGuardPart();
  private changed = true;

  /** Something of the set changed: its lists are made again at the next cull. */
  get dirty(): boolean {
    return this.changed;
  }

  set dirty(on: boolean) {
    this.changed = on;
    if (!on) return;
    this.still = false;
    this.news += 1;
  }
}

/** What is needed of a set hangs on its copies' levels, and so on how far each is from the eye (beside `NEEDS_…`, copies-cull.ts). */
const BY_LEVEL = -1;

/**
 * Whether a set's lists only say which of its draws may be needed: it draws as the table's rows, or through a share the
 * table has not taken yet (its own meshes draw nothing). Else its lists are what the view sees, made with every view.
 */
function listsMayHoldTooMuch(table: InstanceOcclusion | null, share: ModelShare | null): boolean {
  return table !== null || share !== null;
}

/** When the static map that may hold a set's draws was last drawn. */
function staticStampOf(share: ModelShare | null, cast: SetStaticCast | null): number {
  return share !== null ? share.staticDrawnStamp() : (cast?.drawnStamp ?? 0);
}

/** Copies drawn on the GPU (see the module's header). */
export class GpuCopySet {
  readonly group = new THREE.Group();
  readonly texture: THREE.DataTexture;
  /** Metres → level units; the density factors; copies per block; the world scale. */
  private toDistance = 1;
  readonly density = new THREE.Vector4(0, 0, 1, 0);
  readonly block: number;
  worldScale = 1;
  /** Bumped whenever what its draws bind changed (the eye, a copy, the world scale): their render objects refresh. */
  revision = 0;
  /** Each copy's presence word (null: every one is simply there), and how often some were written since: only the culled table reads them. */
  private readonly presence: { words: Float32Array | null; written: number };
  private readonly plan: InstanceSetPlan;
  private readonly prepared: PreparedCopies;
  private readonly slotOf: Int32Array;
  /** Each slot's block. */
  private readonly blockOf: Int32Array;
  /** Whether each copy picks its own level; else each block's level per LOD group (-1: none yet) and its copies' mean scale. */
  private readonly perCopy: boolean;
  private readonly blockLevels: Int16Array;
  /** Each LOD group's switches as the block picks read them. */
  private readonly switches: readonly (readonly LodSwitch[])[];
  private readonly blockMean: Float32Array;
  private readonly lists: CopyList[] = [];
  private readonly draws: SetDraw[] = [];
  /**
   * The culled-instance table drawing this set's copies as its rows (WebGPU: picked in compute, every copy at its
   * own level), asked at the first draw; null: drawn by the vertex stage from the lists below (WebGL 2, or no table).
   */
  private table: InstanceOcclusion | null = null;
  private adoptTried = false;
  /** What the table reads of this set (its source). */
  private readonly rowsSource: CopyRowsSource;
  /** The farthest a model's point lies from its origin at scale 1 (most detailed level). */
  private readonly reach: number;
  /** The sphere round all of its blocks (the set's frame). */
  private readonly bounds = new THREE.Sphere();
  /** The model's sphere around its centre (scale 1), which the culled-instance table tests each copy with. */
  private readonly sphere: ReturnType<typeof modelSphereOf>;
  /** Where its copies end by the model's size, the band it was worked out from, and the last seen end stamp. */
  private readonly drawEnd: { end: CopyDrawEnd | null; band: CopyBandEnd | null; seen: number } = { end: null, band: null, seen: Number.NaN };
  /** The model's largest extent at scale 1 (m; 0: an empty model, which never ends). */
  private readonly size: number;
  private readonly tuning: LodTuning;
  private view: CullView | null = null;
  private stamp = -1;
  /** The frame's exact view as last culled for ({@link view}: that one, or its guarded twin). */
  private exact: CullView | null = null;
  private tuningRevision = -1;
  private readonly world = new Float64Array(16).fill(Number.NaN);
  private disposed = false;
  private statsCache: { key: string; stats: InstanceSetStats } | null = null;
  /**
   * Culls that worked the lists out again (the diagnostics' counts follow them), whether none were needed, the last
   * static-map state seen, how many draws are currently wanted, and what the last cull found that another view may find
   * again: whether a draw casts live, and what is needed of it. `timed`: a draw is shown only for a while longer.
   */
  private readonly culled = { count: 0, unneeded: false, rows: false, staticStamp: 0, shareStatic: false, castStatic: false, wantedCount: 0, casts: false, localShadows: false, needs: BY_LEVEL, timed: false };
  /** Its blocks as the cull reads them between frames (copies-cull.ts). */
  private readonly blocksCull: CopyBlocksCull;
  /** What the view culler calls once a frame for all of the set's draws. */
  private readonly rest = new SetRest();
  private readonly culler: ViewCullable = {
    cull: (view) => {
      const changed = this.cull(view);
      this.rest.still = listsMayHoldTooMuch(this.table, this.share) && !this.rest.dirty;
      return changed;
    },
    // Most sets are out of view or past their end and stay it: that is read off their spheres alone.
    asBefore: (exact) => {
      const { culled, blocksCull: blocks } = this;
      const view = exact.guardFor(this.rest.part);
      if (view === null || view !== this.view || culled.needs === BY_LEVEL || view.hasLocalShadows !== culled.localShadows) return false;
      if (this.cast !== null) {
        if ((this.share?.castsStaticNow() ?? false) !== culled.shareStatic) return false;
        // The static map was drawn again, and may hold more or less of the set: what it no longer holds casts live.
        const drawn = staticStampOf(this.share, this.cast);
        if (drawn !== culled.staticStamp) {
          if (!this.castsAsBefore(this.table !== null, view.hasLocalShadows)) return false;
          culled.staticStamp = drawn;
        }
      }
      const { end } = this.drawEnd;
      const side = blocks.wholeSide(view, this.bounds, this.world);
      const needs = blocks.unneeded(view, side, end, culled.casts) ? 0 : blocks.needs(view, side, end, culled.casts, this.world);
      if (needs !== culled.needs) return false;
      this.exact = exact;
      this.stamp = view.stamp;
      this.share?.culled(view);
      return true;
    },
    rest: this.rest,
  };
  /** The model's shared draws it draws through (null: its own). */
  private share: ModelShare | null = null;
  /** Whether it casts into the cached static shadow map now (null: no such map in its scene, or not asked). */
  readonly cast: SetStaticCast | null;
  /** The set as its share sees it (`copy-share.ts`). */
  readonly member: ShareMember = {
    group: this.group,
    sourceForShare: () => this.rowsSource,
    shareDraws: () => this.draws.map((d) => ({ mesh: d.mesh, group: d.part.lod, level: d.part.lod >= 0 ? d.part.level : 0, near: d.near, staticAll: d.list.staticAll, local: d.row.local, bend: d.row.bend })),
    adoptForShare: (table) => {
      this.adoptTried = true;
      if (!table.adoptCopies(this.rowsSource)) return false;
      this.table = table;
      this.rest.dirty = true;
      return true;
    },
    leaveShare: () => this.leaveShare(),
    raycastShared: (raycaster, hits) => {
      const first = this.draws[0]?.mesh;
      if (first !== undefined) this.raycastCopies(first.matrixWorld, this.group, raycaster, hits);
    },
    windNearest: (i) => {
      const d = this.draws[i];
      return d === undefined ? 0 : this.nearestOf(d);
    },
    worldSphere: (out) => {
      const first = this.draws[0]?.mesh;
      return first === undefined || this.bounds.isEmpty() ? null : out.copy(this.bounds).applyMatrix4(first.matrixWorld);
    },
    meetsRegion: (meets, out) => {
      const first = this.draws[0]?.mesh;
      if (first === undefined || this.bounds.isEmpty() || this.prepared.count === 0) return false;
      if (!meets(out.copy(this.bounds).applyMatrix4(first.matrixWorld))) return false;
      const bl = this.prepared.blocks;
      const e = first.matrixWorld.elements;
      const ws = maxScaleOf(e);
      const reach = this.reach;
      for (let o = 0; o < bl.length; o += BLOCK_FLOATS) {
        if (bl[o + 5] === 0) continue;
        const lx = bl[o]!;
        const ly = bl[o + 1]!;
        const lz = bl[o + 2]!;
        out.center.set(
          e[0]! * lx + e[4]! * ly + e[8]! * lz + e[12]!,
          e[1]! * lx + e[5]! * ly + e[9]! * lz + e[13]!,
          e[2]! * lx + e[6]! * ly + e[10]! * lz + e[14]!,
        );
        out.radius = (bl[o + 3]! + reach * bl[o + 5]!) * ws;
        if (meets(out)) return true;
      }
      return false;
    },
    castsStatic: () => this.cast?.eligible === true,
    measureTextureNeeds: (views, localScale, out) => {
      const first = this.draws[0]?.mesh;
      if (first === undefined || this.bounds.isEmpty() || this.prepared.count === 0) return false;
      return measurePreparedCopies(this.prepared.blocks, this.prepared.texels, this.reach, localScale, first.matrixWorld, views, out);
    },
  };

  constructor(
    template: ModelInstance,
    count: number,
    floats: Float32Array,
    readonly name: string,
    private readonly options: GpuCopySetOptions,
  ) {
    installGpuCopies();
    this.presence = { words: options.presence ?? null, written: 0 };
    this.cast = options.staticShadows != null ? new SetStaticCast(options.staticShadows, options.movesByItself === true, this.draws) : null;
    this.plan = instanceSetPlan(template, options);
    this.tuning = options.tuning ?? new LodTuning();
    const paint = options.paint;
    const chunking = { ...(options.chunkSize !== undefined ? { chunkSize: options.chunkSize } : {}), ...(options.copiesPerChunk !== undefined ? { copiesPerChunk: options.copiesPerChunk } : {}) };
    this.prepared = options.preparedCopies ?? prepareCopies(floats, count, chunking, paint !== undefined ? (copy) => paint.slotOf(copy) + 1 : undefined);
    const p = this.prepared;
    this.block = p.block;
    this.slotOf = new Int32Array(p.count);
    p.order.forEach((copy, slot) => (this.slotOf[copy] = slot));
    this.perCopy = options.lodPerCopy === true;
    const nb = p.blocks.length / BLOCK_FLOATS;
    this.blockMean = new Float32Array(nb);
    for (let b = 0; b < nb; b += 1) this.blockMean[b] = meanScale(p, b);
    this.blockLevels = new Int16Array(nb * Math.max(1, this.plan.groups.length)).fill(
      !this.perCopy && this.plan.groups.every((g) => g.distances.length <= 1) ? 0 : -1,
    );
    this.switches = this.plan.groups.map((g) => lodSwitchesOf(g.distances));
    this.blockOf = new Int32Array(p.count);
    for (let b = 0; b < p.blocks.length / BLOCK_FLOATS; b++) this.blockOf.fill(b, p.blocks[b * BLOCK_FLOATS + 6]!, p.blocks[b * BLOCK_FLOATS + 6]! + p.blocks[b * BLOCK_FLOATS + 7]!);
    this.texture = floatTexture(p.texels, COPY_ROW * COPY_TEXELS, p.texels.length / (COPY_ROW * COPY_TEXEL_FLOATS));
    this.group.name = name;
    // The model's reach from its origin (its blocks' spheres grow by it, times each copy's scale).
    const box = new THREE.Box3();
    const b = new THREE.Box3();
    for (const part of this.plan.parts) {
      if (part.level !== 0) continue;
      const g = part.mesh.geometry;
      if (g.boundingBox === null) g.computeBoundingBox();
      box.union(b.copy(g.boundingBox!).applyMatrix4(part.local));
    }
    this.reach = box.isEmpty() ? 0 : Math.max(box.min.length(), box.max.length(), Math.hypot(box.max.x, box.min.y, box.min.z), Math.hypot(box.min.x, box.max.y, box.max.z), Math.hypot(box.min.x, box.min.y, box.max.z), Math.hypot(box.max.x, box.max.y, box.min.z), Math.hypot(box.max.x, box.min.y, box.max.z), Math.hypot(box.min.x, box.max.y, box.min.z));
    this.sphere = modelSphereOf(box);
    this.blocksCull = new CopyBlocksCull(p, this.reach);
    this.size = box.isEmpty() ? 0 : Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
    this.drawEnd.end = null;
    this.setEnd(options.end ?? null);
    const dens = this.plan.density;
    if (dens !== null && this.plan.radius > 0) this.density.set(this.plan.radius / (TAN_HALF_REFERENCE * dens.start), this.plan.radius / (TAN_HALF_REFERENCE * dens.end), dens.min, 1);
    const blocks = p.blocks.length / BLOCK_FLOATS;
    const listOf = (group: number, level: number, reach: number, staticAll: boolean, mode: number): CopyList => {
      let l = this.lists.find((x) => x.group === group && x.level === level && x.reach === reach);
      if (l === undefined) {
        const header = listHeaderTexels(groupOfPlan(this.plan, group)?.distances.length ?? 1);
        const rows = Math.max(1, Math.ceil((header + blocks) / LIST_ROW));
        const data = new Float32Array(rows * LIST_ROW * 4);
        this.lists.push((l = { group, level, reach, staticAll, mode, header, data, texture: floatTexture(data, LIST_ROW, rows), nView: 0, nCand: 0, nAll: 0, copiesInView: 0, firstDrawIndex: -1, shownUntil: 0, castUntil: 0, needLit: false }));
        this.writeHeader(l);
      }
      return l;
    };
    const makeDraw = (part: InstanceSetPlan['parts'][number], near: boolean): void => {
      const group = part.lod;
      const level = group >= 0 ? part.level : 0;
      const reach = near ? options.shadowDistance! : Number.POSITIVE_INFINITY;
      // Near shadows draw every copy in reach at the most detailed level (a shadow-only pass: no level to pick).
      const mode = near || !this.perCopy || group < 0 ? 1 : 0;
      const list = listOf(group, level, reach, !near && (group < 0 || level === 0), mode);
      const source = part.mesh.geometry;
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.name = source.name;
      for (const [n, a] of Object.entries(source.attributes)) geometry.setAttribute(n, a);
      if (source.index !== null) geometry.setIndex(source.index);
      for (const gr of source.groups) geometry.addGroup(gr.start, gr.count, gr.materialIndex);
      geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
      const position = source.getAttribute('position');
      geometry.setAttribute(GPU_COPIES_ATTRIBUTE, position);
      // A painted mesh's draw reads its stream (a program of its own, as the CPU sets' painted draws).
      const meshKey = part.mesh.userData[PAINT_MESH_KEY] as string | undefined;
      const stream = meshKey === undefined ? undefined : paint?.stream(meshKey);
      if (stream !== undefined) geometry.setAttribute(PAINT_SLOT_ATTRIBUTE, position);
      geometry.instanceCount = 0;
      const mesh = new THREE.Mesh(geometry, part.mesh.material);
      mesh.name = part.mesh.name;
      mesh.frustumCulled = false;
      markStaticDraw(mesh, options.movesByItself !== true);
      mesh.castShadow = near;
      mesh.receiveShadow = !near;
      if (near) mesh.layers.set(CUTAWAY_LAYER);
      if (part.mesh.userData[KEEP_MATERIAL_KEY] === true) mesh.userData[KEEP_MATERIAL_KEY] = true;
      if (stream !== undefined) {
        mesh.userData[PAINT_STREAM_KEY] = stream;
        // Its slot marker is the mesh's position (it only keys the program): the painted copies are read from their texels.
        mesh.userData[PAINT_COPIES_KEY] = (): number => this.paintedCopies();
      }
      const draw: CopyDraw = { set: this, list, local: part.local.clone() };
      mesh.userData[GPU_COPIES_KEY] = draw;
      mesh.userData[COVER_DRAW_KEY] = copiesPlacement;
      // Culled through the set (one listing a frame for all its draws); the frame probe reads the copies the view sees once per list.
      const firstOfList = !this.draws.some((x) => x.list === list);
      const firstOfSet = this.draws.length === 0;
      mesh.userData[VIEW_CULL_KEY] = new CulledWithGroup(this.culler, () => (this.table !== null ? (firstOfSet ? this.table.copySets.inViewOf(this.rowsSource) : 0) : firstOfList ? list.copiesInView : 0));
      mesh.userData[INSTANCE_SET_KEY] = true;
      const localScale = Math.max(1e-6, part.local.getMaxScaleOnAxis());
      mesh.userData[TEXTURE_NEEDS_MEASURE_KEY] = near
        ? () => false
        : (views: readonly TextureNeedsView[], out: TextureNeedsCoverage): boolean =>
            measurePreparedCopies(this.prepared.blocks, this.prepared.texels, this.reach, localScale, mesh.matrixWorld, views, out);
      const binding: CopyRowBinding = { mode: 0, list: 0, row: null };
      const row = new TableRowDraw(binding, draw.local, options.bendAway ?? INTERACTOR_DEFAULTS.ruleBend, () => this.table);
      // The marks on its geometry key its program (past the wind's reach; read from the table's pools), and three takes
      // the key when the program is first looked for: marked after that, no program built ahead would be its own.
      const beforeItsProgram: BeforeProgram = (scene) => {
        if (this.share !== null) return;
        this.syncWind(entry);
        if (this.table === null && !this.adoptTried && scene.userData[INSTANCE_CULLER_KEY] !== undefined) this.adopt(scene as THREE.Scene);
      };
      mesh.userData[BEFORE_PROGRAM_KEY] = beforeItsProgram;
      mesh.onBeforeRender = choosesWhatIsDrawn((_r, scene, camera) => {
        // Drawn through its model's shared draws: its own meshes draw nothing (a precompile's draw of them included).
        if (this.share !== null) {
          geometry.instanceCount = 0;
          return;
        }
        this.syncWind(entry);
        if (this.table === null && !this.adoptTried) this.adopt(scene);
        if (this.table !== null && binding.row !== null) {
          this.table.drawCopies(binding.row, geometry, this.cameraKind(camera), binding);
          return;
        }
        geometry.instanceCount = this.blocksFor(list, camera, mesh) * this.block;
      });
      // A ray picks the copies of the most detailed level's meshes (one hit per copy and mesh).
      // A ray picks a copy once, through whichever of the set's own draws is shown (the most detailed level's meshes test it).
      mesh.raycast = near ? () => undefined : (raycaster, hits) => this.raycastFrom(mesh, raycaster, hits);
      this.group.add(mesh);
      const index = this.draws.length;
      const entry: SetDraw = { index, mesh, list, part, near, geometry, binding, row, windKey: '', wanted: false, wantedSet: false, live: false };
      this.draws.push(entry);
      if (list.firstDrawIndex < 0) list.firstDrawIndex = index;
      // Its set reports what changes under the static map; the map reaches it while any block sphere meets the map.
      if (!near && this.cast !== null) {
        reportsOwnCasts(mesh, (out) => this.member.worldSphere(out));
        setCasterBoundsTest(mesh, (meets, out) => this.member.meetsRegion!(meets, out));
      }
    };
    for (const part of this.plan.parts) makeDraw(part, false);
    if (options.shadowDistance !== undefined) for (const part of this.plan.parts) if (part.mesh.userData[KEEP_MATERIAL_KEY] !== true && (part.lod < 0 || part.level === 0)) makeDraw(part, true);
    this.updateBounds();
    this.rowsSource = this.makeRowsSource();
  }

  /** What the culled-instance table reads of this set (copy-rows.ts). */
  private makeRowsSource(): CopyRowsSource {
    const p = this.prepared;
    const groups = this.plan.groups.map((g) => ({ distances: g.distances, culls: g.culls }));
    const meshes: CopyRowsMesh[] = this.draws.map((d) => ({ mesh: d.mesh, group: d.part.lod, level: d.part.lod >= 0 ? d.part.level : 0, near: d.near, staticAll: d.list.staticAll, local: d.row.local, bend: d.row.bend }));
    const kept: RowsKept = {
      count: p.count,
      groups,
      meshes,
      writeCopies: (target, at) => {
        const presence = this.presence.words;
        for (let slot = 0; slot < p.count; slot += 1) {
          const t = slot * COPY_TEXEL_FLOATS;
          const o = (at + slot) * COPY_ROW_FLOATS;
          for (let k = 0; k < 12; k += 1) target[o + k] = p.texels[t + k]!;
          target[o + 12] = Math.max(Math.abs(p.texels[t + 8]!), Math.abs(p.texels[t + 9]!), Math.abs(p.texels[t + 10]!));
          // Its block's place among the blocks' levels (block-major, a level per group), where blocks pick for their copies.
          target[o + 13] = this.blockOf[slot]! * Math.max(1, groups.length);
          target[o + 14] = presence?.[p.order[slot]!] ?? 0;
          target[o + 15] = 1;
        }
        return null;
      },
      modelReach: this.sphere.radius,
      modelCentre: this.sphere.centre,
      nearReach: this.options.shadowDistance ?? null,
      blockLevels: () => (this.perCopy ? null : this.blockLevels),
      told: this.rest,
      tuning: this.tuning,
      vertexReach: () => {
        // The largest copy (its block's), for a draw whose vertices move by the copy's size (an impostor's quad).
        const largest = p.largestScale;
        let r = 0;
        for (const d of this.draws) {
          const v = vertexReachOf(d.mesh, largest);
          if (v === null) return null;
          r = Math.max(r, v);
        }
        return r;
      },
      // In the scene this frame: the view culler (which hears what the render graph attaches) culled it since asked.
      shown: () => {
        const was = this.rest.visited;
        this.rest.visited = false;
        // Out of the scene: what it wanted of its share is withdrawn (its own meshes left with it).
        if (!was && this.share !== null) for (const d of this.draws) this.setWanted(d, false);
        return !this.disposed && was;
      },
      // A set none of whose draws any pass needs now keeps its places but is not listed (its copies are not picked).
      drawn: () => this.culled.wantedCount > 0,
      // A static caster's copies stay placed for the static shadow map's pass, needed by the view or not.
      castsStatic: () => this.cast?.wantsPlaces() === true,
      released: () => this.unadopt(),
    };
    return new LiveRowsSource(kept, {
      copiesVersion: () => this.revision + this.presence.written,
      share: () => this.share?.rows ?? null,
      world: () => this.draws[0]!.mesh.matrixWorld,
      density: () => {
        const d = this.density;
        return d.w > 0.5 ? { from: d.x, to: d.y, min: d.z } : null;
      },
      end: () => this.drawEnd.end,
      // Its levels are picked, and its end taken, by a cull that lists its blocks anew; its falloff never changes.
      changes: () => this.culled.count,
    });
  }

  /** The scene's culled-instance table takes the set's draws as its rows, if there is one that can (asked before their first program and their first draw). */
  private adopt(scene: THREE.Scene | null): void {
    this.adoptTried = true;
    const host = scene?.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    if (typeof host?.adoptCopies !== 'function' || !host.adoptCopies(this.rowsSource)) return;
    const table = host as InstanceOcclusion;
    this.table = table;
    for (const d of this.draws) {
      d.binding.row = table.copySets.rowOf(this.rowsSource, d.mesh);
      // Its own program (the marker keys it) reads the table's pools.
      d.geometry.setAttribute(COPY_ROWS_ATTRIBUTE, d.geometry.getAttribute('position'));
      d.mesh.userData[COVER_DRAW_KEY] = rowsPlacement;
      d.mesh.userData[COPY_ROW_KEY] = d.row;
      d.mesh.userData[CULLED_COPIES_KEY] = d.binding.row;
    }
    this.rest.dirty = true;
  }

  /** The table let the set go (disposed): its draws draw from its lists again (their programs built again). */
  private unadopt(): void {
    if (this.table === null) return;
    if (this.share !== null) {
      // Taken through its share: nothing of its own draws was made a row; it draws its own meshes from now on.
      this.leaveShare(false);
      return;
    }
    this.table = null;
    this.adoptTried = false;
    for (const d of this.draws) {
      d.binding.row = null;
      d.geometry.deleteAttribute(COPY_ROWS_ATTRIBUTE);
      d.geometry.indirect = null;
      d.mesh.userData[COVER_DRAW_KEY] = copiesPlacement;
      dropMark(d.mesh.userData, COPY_ROW_KEY);
      dropMark(d.mesh.userData, CULLED_COPIES_KEY);
      for (const m of Array.isArray(d.mesh.material) ? d.mesh.material : [d.mesh.material]) m.needsUpdate = true;
    }
    this.rest.dirty = true;
  }

  /** Where the copies end from now on (`band`: by the model's size; null: no end); unchanged bands change nothing. */
  private setEnd(band: CopyBandEnd | null): void {
    const was = this.drawEnd.band;
    if (was === band || (was !== null && band !== null && was.metresPerSize === band.metresPerSize && was.min === band.min && was.max === band.max && was.share === band.share && was.fadeS === band.fadeS)) return;
    this.drawEnd.band = band;
    this.drawEnd.end = band === null || this.size <= 0 ? null : { perScale: this.size * band.metresPerSize, min: band.min, max: band.max, share: band.share, fadeS: band.fadeS };
    this.rest.dirty = true;
  }

  /** Which kind of camera a pass draws a row with: a cached static shadow map's, the view's (as culled), another's. */
  private cameraKind(camera: THREE.Camera): CopyCamera {
    if (camera.userData[STATIC_SHADOW_CAMERA_KEY] === true) return 'static';
    return this.view !== null && this.view.stamp === this.stamp && this.view.is(camera) ? 'view' : 'other';
  }

  /** The copies with paint (their texels' paint slot is set): diagnostics. */
  paintedCopies(): number {
    const p = this.prepared;
    let n = 0;
    for (let slot = 0; slot < p.count; slot += 1) if (p.texels[slot * COPY_TEXEL_FLOATS + 11]! > 0) n += 1;
    return n;
  }

  /**
   * Every draw's bounds are the set's (its blocks' spheres grown by the
   * model): what frames, fits and tests a draw as a whole (an editor framing
   * the set, a box round the scene) sees all of its copies. Where copies come
   * and go the draws' bounds stay while they hold them all, and grow by more
   * than they must: who keeps something by them is not told with every copy.
   */
  private updateBounds(): void {
    const bl = this.prepared.blocks;
    const box = new THREE.Box3();
    for (let o = 0; o < bl.length; o += BLOCK_FLOATS) {
      if (bl[o + 5] === 0) continue;
      const r = bl[o + 3]! + this.reach * bl[o + 5]!;
      box.expandByPoint(scratchV.set(bl[o]! - r, bl[o + 1]! - r, bl[o + 2]! - r));
      box.expandByPoint(scratchV.set(bl[o]! + r, bl[o + 1]! + r, bl[o + 2]! + r));
    }
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.bounds.copy(sphere);
    const held = this.draws[0]?.geometry.boundingSphere ?? null;
    if (this.options.comesAndGoes === true) {
      if (held !== null) {
        if (sphere.radius === 0 || held.center.distanceTo(sphere.center) + sphere.radius <= held.radius) return;
        sphere.union(held);
      }
      sphere.radius *= BOUNDS_AHEAD;
      sphere.getBoundingBox(box);
    }
    for (const d of this.draws) {
      d.geometry.boundingBox = box.clone();
      d.geometry.boundingSphere = sphere.clone();
    }
    if (held !== null) this.options.bounded?.();
  }

  get count(): number {
    return this.prepared.count;
  }

  /** The chunks its copies were cut into (their blocks culled on their own). */
  get chunks(): number {
    return this.prepared.chunks;
  }

  get meshes(): THREE.Mesh[] {
    return this.draws.filter((d) => !d.near).map((d) => d.mesh);
  }

  get nearShadows(): THREE.Mesh[] {
    return this.draws.filter((d) => d.near).map((d) => d.mesh);
  }

  /** Its hidden own draws shown for a precompile (their instance count is worked out per draw: an empty list draws none); released, culled again. */
  warmDraw(built: Set<string>): WarmDraw {
    const keyOf = programKeyOf;
    // Drawn ones built their programs in the frame they were first drawn.
    const waiting = (): THREE.Mesh[] => this.draws.filter((d) => !d.near && !d.mesh.visible && !built.has(keyOf(d.mesh))).map((d) => d.mesh);
    let held: THREE.Mesh[] = [];
    return {
      kind: 'copies',
      objects: () => held,
      wanted: () => {
        // Marked past the wind's reach before the precompile sees them (the mark keys their programs).
        for (const d of this.draws) this.syncWind(d);
        for (const d of this.draws) if (!d.near && d.mesh.visible) built.add(keyOf(d.mesh));
        held = waiting();
        return held.length > 0;
      },
      hold: () => {
        for (const m of held) m.visible = true;
      },
      release: () => {
        for (const m of held) built.add(keyOf(m));
        // Shown for the precompile alone: as wanted again (the cull only touches what it wants otherwise than before).
        for (const d of this.draws) if (d.wantedSet && held.includes(d.mesh)) this.setWanted(d, d.wanted, true);
        held = [];
        this.rest.dirty = true;
        if (this.exact !== null) this.cull(this.exact);
      },
      alive: () => !this.disposed,
    };
  }

  /** The blocks a pass of `camera` draws from `list`. */
  private blocksFor(list: CopyList, camera: THREE.Camera, mesh: THREE.Mesh): number {
    if (camera.userData[STATIC_SHADOW_CAMERA_KEY] === true) return list.staticAll && mesh.castShadow ? list.nAll : 0;
    // Another camera (a shadow map's) or the view moved since it was culled: every candidate (never too little).
    return this.view !== null && this.view.is(camera) ? list.nView : list.nCand;
  }

  /**
   * List each draw's blocks for `exact` (when the view, the set's place, the tuning or a copy changed). As the
   * table's rows the lists only say which draws may be needed (the GPU picks the copies), so they are made for the
   * view's guarded twin and hold while the camera stays in its band.
   */
  cull(exact: CullView): boolean {
    if (this.disposed) return false;
    const view = listsMayHoldTooMuch(this.table, this.share) ? (exact.guardFor(this.rest.part) ?? exact) : exact;
    this.exact = exact;
    const grow = view.guardM;
    this.rest.visited = true;
    this.rest.news += 1;
    if (this.options.endOf !== undefined) {
      const stamp = this.options.endStamp?.() ?? Number.NaN;
      if (stamp !== this.drawEnd.seen || Number.isNaN(stamp)) {
        this.drawEnd.seen = stamp;
        this.setEnd(this.options.endOf());
      }
    }
    const first = this.draws[0]?.mesh;
    if (first === undefined) return false;
    const w = first.matrixWorld.elements;
    let moved = false;
    for (let k = 0; k < 16 && !moved; k += 1) if (this.world[k] !== w[k]) moved = true;
    if (this.share !== null) {
      this.share.culled(view);
      // Values of its own now (a script's, a material copy), or a holder no longer rigid with one scale: its own rows.
      if (ownValuesOf(this.draws, this.share) || (moved && rigidUniformScale(w) === null)) this.leaveShare();
      else if (moved) this.share.touched();
    }
    if (moved || this.rest.dirty) this.blocksCull.forget();
    if (this.cast !== null) {
      // Taken by the table now, not at its first draw: a static caster no pass of the view needs is still drawn by
      // the static shadow map's pass, from the table's pools.
      const scene = this.table === null && !this.adoptTried && this.share === null ? sceneOf(this.group) : null;
      if (scene !== null) this.adopt(scene);
      // Whether it casts into the static map now (`set-static-cast.ts`): a change shows or hides its draws for that
      // map's pass, and its share hears of it.
      const placed = this.table !== null ? this.table.copySets.placedOf(this.rowsSource) : this.adoptTried && this.share === null;
      // Placed for the static pass only where the key light's maps take casters (the static map lies within the cover).
      const reached = this.blocksCull.sized() && this.blocksCull.reached(view, this.bounds, w);
      if (this.cast.sync(moved, placed, reached, this.member.worldSphere)) {
        this.rest.dirty = true;
        this.share?.memberCastChanged();
        for (let i = 0; i < this.draws.length; i += 1) {
          const d = this.draws[i]!;
          this.setWanted(d, d.wanted, true);
        }
      }
    }
    // Drawn as the table's rows, every copy picks its own level (in compute): the page only hides the draws no copy
    // can reach now (a level and its neighbours, for the project's hysteresis and a fade under way).
    const rows = this.table !== null;
    const staticStamp = staticStampOf(this.share, this.cast);
    const shareStatic = this.share !== null && this.share.castsStaticNow();
    const castStatic = this.cast?.static === true;
    // The eyes the programs read are this frame's, whichever view the lists were made for.
    this.toDistance = 1 / (exact.zoom * this.tuning.bias);
    viewEyes.set({ eyes: exact.eyes, count: exact.eyeCount });
    uToDistance.value = this.toDistance;
    const same =
      !moved &&
      !this.rest.dirty &&
      view === this.view &&
      view.stamp === this.stamp &&
      this.tuning.revision === this.tuningRevision &&
      rows === this.culled.rows &&
      shareStatic === this.culled.shareStatic &&
      castStatic === this.culled.castStatic &&
      // The static map is drawn again a piece at a time, many times a second: most of that is of others.
      (staticStamp === this.culled.staticStamp || (!this.culled.timed && this.castsAsBefore(rows, view.hasLocalShadows)));
    if (same) {
      this.culled.staticStamp = staticStamp;
      return false;
    }
    const wasUnneeded = this.culled.unneeded;
    const wasDirty = this.rest.dirty;
    const staticStateChanged =
      rows !== this.culled.rows ||
      staticStamp !== this.culled.staticStamp ||
      shareStatic !== this.culled.shareStatic ||
      castStatic !== this.culled.castStatic;
    this.culled.count += 1;
    this.culled.rows = rows;
    this.culled.staticStamp = staticStamp;
    this.culled.shareStatic = shareStatic;
    this.culled.castStatic = castStatic;
    this.view = view;
    this.stamp = view.stamp;
    this.tuningRevision = this.tuning.revision;
    // A copy written in place moves its block (the set is marked dirty): the blocks' spheres are worked out again.
    this.rest.dirty = false;
    for (let k = 0; k < 16; k += 1) this.world[k] = w[k]!;
    const toDistance = 1 / (view.zoom * this.tuning.bias);
    const bl = this.prepared.blocks;
    const nb = bl.length / BLOCK_FLOATS;
    const groups = this.plan.groups;
    const G = Math.max(1, groups.length);
    let changed = false;
    const side = this.blocksCull.wholeSide(view, this.bounds, w);
    const ws = this.blocksCull.wholeScale;
    let casts = false;
    for (const d of this.draws) {
      d.live = this.castsLive(d, rows, view.hasLocalShadows);
      casts ||= d.live;
    }
    this.culled.casts = casts;
    this.culled.timed = false;
    this.culled.localShadows = view.hasLocalShadows;
    this.culled.unneeded = !this.blocksCull.sized() || this.blocksCull.unneeded(view, side, this.drawEnd.end, casts);
    if (this.culled.unneeded) {
      this.culled.needs = 0;
      if (wasUnneeded && !moved && !wasDirty && !staticStateChanged) return false;
      // No pass can need any of it (the view sees none of it, no cast of it reaches the key light's maps, or it lies
      // wholly past its end): its draws hidden at the cost of one sphere, whatever its blocks.
      for (const list of this.lists) {
        list.nView = list.nCand = list.nAll = 0;
        list.copiesInView = 0;
      }
      for (const d of this.draws) this.setWanted(d, false);
      return false;
    }
    const perCopy = this.perCopy;
    // Each block once: its nearest and farthest metres from the eye, whether the view sees it, whether it lies wholly
    // past the end of its largest copy (across the ground, as the selection ends copies), its level (a block's own) or
    // (per copy) the levels its copies may take in each group; the lists then only compare. What holds for the set's
    // whole sphere holds for every block in it: a set wholly in view, wholly where the key light's maps take casters or
    // wholly short of its end tests none of its blocks for it.
    const sc = this.blocksCull.scratchFor(nb, G);
    const end = this.drawEnd.end;
    const cover = view.shadowCover;
    const bs = this.blocksCull.spheresFor(w, ws);
    const whole = this.blocksCull.whole;
    const sr = whole[3]! + grow;
    const allSeen = view.camera === null || side === SphereSide.Inside;
    const allLit = cover === null || (cover.across >= sr && view.nearSq(whole[0]!, whole[1]!, whole[2]!) <= (cover.across - sr) * (cover.across - sr));
    const endMin = end === null ? 0 : Math.min(end.max, end.min);
    const noneEnded = end === null || !(end.perScale > 0) || (endMin >= sr && view.acrossSq(whole[0]!, whole[2]!) <= (endMin - sr) * (endMin - sr));
    const fades = this.density.w > 0.5 && this.density.z <= 0;
    const singleRows =
      rows &&
      this.lists.length === 1 &&
      groups.length <= 1 &&
      (groups.length === 0 || (groups[0]!.distances.length <= 1 && !groups[0]!.culls)) &&
      !fades &&
      this.lists[0]!.reach === Number.POSITIVE_INFINITY;
    let now: number | undefined;
    if (singleRows) {
      const list = this.lists[0]!;
      const needs = this.blocksCull.needs(view, side, end, casts, w);
      list.nView = (needs & NEEDS_SEEN) !== 0 ? 1 : 0;
      list.nCand = (needs & NEEDS_LIT) !== 0 ? 1 : 0;
      list.nAll = list.staticAll ? nb : list.nCand;
      this.culled.needs = needs;
    } else {
      let anyListNeedsLit = false;
      for (let li = 0; li < this.lists.length; li += 1) this.lists[li]!.needLit = false;
      for (let i = 0; i < this.draws.length; i += 1) {
        const d = this.draws[i]!;
        if (d.live) {
          d.list.needLit = true;
          anyListNeedsLit = true;
        }
      }
      // Square roots, not `Math.hypot` (several times slower, and this runs for every block of every set a moving frame).
      for (let b = 0; b < nb; b += 1) {
        const o = b * BLOCK_FLOATS;
        // (Nothing of it is drawn: no copy of it has a size.)
        if (bl[o + 5]! <= 0) {
          sc.seen[b] = sc.lit[b] = 0;
          sc.ended[b] = 1;
          continue;
        }
        const wx = bs[b * 4]!, wy = bs[b * 4 + 1]!, wz = bs[b * 4 + 2]!, own = bs[b * 4 + 3]!, r = own + grow;
        const seen = allSeen || view.side(wx, wy, wz, own) !== SphereSide.Outside ? 1 : 0;
        sc.seen[b] = seen;
        if (rows && seen === 0 && !anyListNeedsLit) {
          sc.lit[b] = 0;
          continue;
        }
        const dc = Math.sqrt(view.nearSq(wx, wy, wz));
        const near = Math.max(0, dc - r);
        sc.near[b] = near;
        const lit = anyListNeedsLit && (allLit || litWithin(view, wx, wy, wz, r)) ? 1 : 0;
        sc.lit[b] = lit;
        if (rows && seen === 0 && lit === 0) continue;
        sc.ended[b] = !noneEnded && Math.sqrt(view.acrossSq(wx, wz)) - r > Math.min(end!.max, Math.max(end!.min, end!.perScale * bl[o + 5]! * ws)) ? 1 : 0;
        if (!perCopy) {
          this.pickBlockLevel(b, dc * toDistance, ws);
          continue;
        }
        for (let g = 0; g < groups.length; g += 1) {
          const dist = groups[g]!.distances;
          if (dist.length <= 1) {
            sc.lo[b * G + g] = 0;
            sc.hi[b * G + g] = 0;
          } else {
            sc.lo[b * G + g] = lodLevelOf(dist, near * toDistance, bl[o + 5]! * ws);
            sc.hi[b * G + g] = lodLevelOf(dist, (dc + r) * toDistance, bl[o + 4]! * ws);
          }
        }
      }
      for (let li = 0; li < this.lists.length; li += 1) {
        const list = this.lists[li]!;
        const gi = Math.max(0, list.group);
        const g = groups[gi];
        const last = (g?.distances.length ?? 1) - 1;
        const culls = g?.culls === true;
        // A near-shadow list (a finite reach) takes every block in reach: its draws are the most detailed level's.
        const levelled = g !== undefined && list.reach === Number.POSITIVE_INFINITY;
        if (rows) {
          // Needed while some block may hold a copy it draws (the selection pass lists the copies themselves), for a while
          // after (a copy fading out of the level, the counts' read-back catching up), and while the GPU last counted
          // copies in its list (a copy the project's hysteresis holds at a coarser level than its distance says). The
          // view needs it only while it sees one of the set's blocks (not past its end, within the list's reach); the
          // shadow cameras (casting draws) only while such a block lies where the key light's maps take casters.
          const needLit = list.needLit;
          let anySeen = false;
          let anyLit = false;
          let seenAny = false;
          let litAny = false;
          for (let b = 0; b < nb && !(anySeen && (!needLit || anyLit)); b += 1) {
            if (sc.ended[b] === 1 || bl[b * BLOCK_FLOATS + 5]! <= 0 || sc.near[b]! > list.reach) continue;
            const seen = sc.seen[b] === 1;
            const lit = needLit && sc.lit[b] === 1;
            seenAny ||= seen;
            litAny ||= lit;
            if ((seen && !anySeen) || (lit && !anyLit)) {
              if (!this.isBlockCandidate(list, gi, groups.length, G, last, culls, levelled, perCopy, fades, sc, bl, b, ws, toDistance)) continue;
              anySeen ||= seen;
              anyLit ||= lit;
            }
          }
          now ??= view.now > 0 ? view.now : performance.now();
          if (anySeen) list.shownUntil = now + COPY_ROW_SHOWN_MS;
          if (anyLit) list.castUntil = now + COPY_ROW_SHOWN_MS;
          let counted = false;
          const firstIdx = list.firstDrawIndex;
          if (firstIdx >= 0) {
            const d = this.draws[firstIdx]!;
            const r = this.share !== null ? this.share.rowFor(firstIdx) : d.binding.row;
            counted = r !== null && r.output.front + r.output.back > 0;
          }
          list.nView = seenAny && (anySeen || counted || now < list.shownUntil) ? 1 : 0;
          list.nCand = litAny && (anyLit || counted || now < list.castUntil) ? 1 : 0;
          this.culled.timed ||= (list.nView === 1 && !anySeen) || (list.nCand === 1 && !anyLit);
          list.nAll = list.staticAll ? nb : list.nCand;
          continue;
        }
        // Seen candidates from the front, unseen ones after them, the rest (a static map's) last.
        let n = 0;
        let inView = 0;
        for (let b = 0; b < nb; b += 1) {
          if (sc.seen[b] !== 1 || !this.isBlockCandidate(list, gi, groups.length, G, last, culls, levelled, perCopy, fades, sc, bl, b, ws, toDistance)) continue;
          n = this.writeEntry(list, n, b);
          inView += bl[b * BLOCK_FLOATS + 7]!;
        }
        const nView = n;
        for (let b = 0; b < nb; b += 1) if (sc.seen[b] !== 1 && this.isBlockCandidate(list, gi, groups.length, G, last, culls, levelled, perCopy, fades, sc, bl, b, ws, toDistance)) n = this.writeEntry(list, n, b);
        const nCand = n;
        if (list.staticAll) for (let b = 0; b < nb; b += 1) if (!this.isBlockCandidate(list, gi, groups.length, G, last, culls, levelled, perCopy, fades, sc, bl, b, ws, toDistance)) n = this.writeEntry(list, n, b);
        if (list.texture.needsUpdate || n !== list.nAll || nView !== list.nView || nCand !== list.nCand) changed = true;
        list.nView = nView;
        list.nCand = nCand;
        list.nAll = n;
        list.copiesInView = inView;
      }
    }
    if (!singleRows) this.culled.needs = rows && this.lists.every((list) => list.nView === 0 && list.nCand === 0) ? 0 : BY_LEVEL;
    if (ws !== this.worldScale) {
      this.worldScale = ws;
      for (const list of this.lists) this.writeHeader(list);
    }
    // A draw no pass needs leaves three's walks: the view needs it while it sees one of its blocks; one that casts is
    // needed by the shadow cameras too (they draw casters off screen: as table rows, those where the key light's maps
    // take casters; drawn by the vertex stage, every candidate, and every block for a cached static map).
    for (const d of this.draws) this.setWanted(d, d.list.nView > 0 || (d.live && (d.list.nCand > 0 || (!rows && d.list.staticAll && d.list.nAll > 0))));
    return changed;
  }

  private isBlockCandidate(
    list: CopyList,
    gi: number,
    groupCount: number,
    G: number,
    last: number,
    culls: boolean,
    levelled: boolean,
    perCopy: boolean,
    fades: boolean,
    sc: { readonly near: Float32Array; readonly ended: Uint8Array; readonly lo: Int16Array; readonly hi: Int16Array },
    bl: Float32Array,
    b: number,
    ws: number,
    toDistance: number,
  ): boolean {
    if (sc.near[b]! > list.reach || bl[b * BLOCK_FLOATS + 5]! <= 0 || sc.ended[b] === 1) return false;
    // A falloff down to no copies (a blob disc's) ends the set: a block wholly past it draws nothing.
    if (fades && sc.near[b]! * toDistance >= this.density.y * bl[b * BLOCK_FLOATS + 5]! * ws) return false;
    if (!levelled) return true;
    if (!perCopy) {
      const at = this.blockLevels[b * groupCount + gi]!;
      return list.group < 0 ? !(culls && at === last) : at === list.level && !(culls && at === last);
    }
    const lo = sc.lo[b * G + gi]!;
    const hi = sc.hi[b * G + gi]!;
    return list.group < 0 ? !(culls && lo === last) : lo <= list.level && list.level <= hi && !(culls && list.level === last);
  }

  /** Whether draw `d` is wanted: shown itself, or (sharing) drawn by its share. */
  private setWanted(d: SetDraw, on: boolean, force = false): void {
    if (!force && d.wantedSet && d.wanted === on) return;
    const wasWanted = d.wantedSet && d.wanted;
    d.wantedSet = true;
    d.wanted = on;
    if (wasWanted !== on) this.culled.wantedCount += on ? 1 : -1;
    if (this.share === null) {
      d.mesh.visible = on;
      showForStaticPass(d.mesh, !on && this.cast?.castsNow(d) === true);
      return;
    }
    d.mesh.visible = false;
    showForStaticPass(d.mesh, false);
    this.share.want(this.member, d.index, on);
  }

  /**
   * What it must have in common with another set to draw through the same shared draws (null: it has something of
   * its own and keeps its own rows). A set that moves by itself is one: a shared draw stands at the origin and holds
   * its sets' copies where they are, so theirs would be written again every frame and their motion never reported.
   * Asked once its entity's flags are on its meshes.
   */
  shareKey(): string | null {
    return this.options.paint !== undefined || this.options.movesByItself === true ? null : shareKeyOf(this.draws, [JSON.stringify(this.plan.groups.map((g) => [g.distances, g.culls])), String(this.options.bendAway ?? INTERACTOR_DEFAULTS.ruleBend), String(this.options.shadowDistance ?? ''), JSON.stringify(this.drawEnd.band), String(idOf(this.tuning))]);
  }

  /** Draw through `share` from now on (its own meshes stay hidden in its entity). */
  joinShare(share: ModelShare): void {
    if (this.share !== null || this.disposed) return;
    // Taken as rows of its own already: let go first (it is taken again through the share).
    if (this.table !== null) {
      this.table.forgetCopies(this.rowsSource);
      this.unadopt();
    }
    this.share = share;
    this.rest.part = share.part;
    share.add(this.member);
    for (let i = 0; i < this.draws.length; i += 1) {
      const d = this.draws[i]!;
      d.mesh.userData[DRAWN_ELSEWHERE_KEY] = true;
      this.setWanted(d, d.wanted, true);
    }
    this.rest.dirty = true;
  }

  /** It leaves its share and draws its own meshes (taken as rows of its own at its next draw); `forget`: the table still holds it. */
  leaveShare(forget = true): void {
    const s = this.share;
    if (s === null) return;
    if (forget) this.table?.forgetCopies(this.rowsSource);
    this.table = null;
    this.share = null;
    this.rest.part = nextGuardPart();
    this.adoptTried = false;
    for (const d of this.draws) {
      dropMark(d.mesh.userData, DRAWN_ELSEWHERE_KEY);
      d.mesh.visible = d.wanted;
      showForStaticPass(d.mesh, !d.wanted && this.cast?.castsNow(d) === true);
    }
    this.rest.dirty = true;
    s.remove(this.member);
  }

  /** Whether draw `d` casts into the frame's own shadow maps: the cached static one does not hold it, or local lights cast shadows. */
  private castsLive(d: SetDraw, rows: boolean, hasLocalShadows: boolean): boolean {
    if (!d.mesh.castShadow) return false;
    if (!rows || hasLocalShadows || d.near) return true;
    return !(this.share !== null ? this.share.drawHeldInStatic(d.index) : this.cast?.heldInStatic(d) === true);
  }

  /** Whether each of its draws casts live as it did when the set was last culled. */
  private castsAsBefore(rows: boolean, hasLocalShadows: boolean): boolean {
    for (let i = 0; i < this.draws.length; i += 1) if (this.castsLive(this.draws[i]!, rows, hasLocalShadows) !== this.draws[i]!.live) return false;
    return true;
  }

  /** Write a list's header (its draws' constants: `LIST_FIXED_HEADER`, then its group's switch distances). */
  private writeHeader(list: CopyList): void {
    const g = groupOfPlan(this.plan, list.group);
    const distances = g?.distances ?? [0];
    const out = list.data;
    out.set([this.block, Math.min(list.reach, NEVER), this.worldScale, this.options.bendAway ?? INTERACTOR_DEFAULTS.ruleBend, list.level, distances.length, g?.culls === true ? 1 : 0, list.mode, this.density.x, this.density.y, this.density.z, this.density.w], 0);
    for (let k = 0; k < (list.header - LIST_FIXED_HEADER) * 4; k += 1) out[LIST_FIXED_HEADER * 4 + k] = k < distances.length ? distances[k]! : NEVER;
    list.texture.needsUpdate = true;
  }

  /**
   * Block `b`'s level in every LOD group, picked at its centre (`d`: its distance in level units) for its copies' mean
   * size with the project's hysteresis, as a chunk of a CPU instance set picks.
   */
  private pickBlockLevel(b: number, d: number, ws: number): void {
    const groups = this.plan.groups;
    const hys = this.tuning.hysteresis;
    // Switch distances scale with the copies' size.
    const at = d / (this.blockMean[b]! * ws);
    for (let g = 0; g < groups.length; g += 1) {
      const i = b * groups.length + g;
      this.blockLevels[i] = pickLodLevel(this.switches[g]!, at, this.blockLevels[i]!, hys);
    }
  }

  /** Write block `b` as entry `n` of `list` (only when it differs: the texture is uploaded only then). */
  private writeEntry(list: CopyList, n: number, b: number): number {
    const o = b * BLOCK_FLOATS;
    const at = (list.header + n) * 4;
    const out = list.data;
    const bl = this.prepared.blocks;
    if (out[at] !== bl[o + 6] || out[at + 1] !== bl[o + 7]) {
      out[at] = bl[o + 6]!;
      out[at + 1] = bl[o + 7]!;
      list.texture.needsUpdate = true;
    }
    return n + 1;
  }

  /**
   * Redraw copies at new transforms (a copy scaled to 0 is drawn as nothing), one that only has another presence word
   * where it is; tells `moved` where the blocks of those that were placed were and are.
   */
  setCopies(writes: readonly CopyWrite[]): void {
    const p = this.prepared;
    const touched = new Set<number>();
    const spheres: number[] = [];
    let faded = false;
    for (const { index, transform: t, presence } of writes) {
      if (index < 0 || index >= p.count) continue;
      if (presence !== undefined && presence !== (this.presence.words?.[index] ?? 0)) {
        (this.presence.words ??= new Float32Array(p.count))[index] = presence;
        faded = true;
      }
      if (t === undefined || t.length < INSTANCE_FLOATS) continue;
      const slot = this.slotOf[index]!;
      const block = this.blockOf[slot]!;
      if (!touched.has(block)) {
        touched.add(block);
        this.blockSphere(block, spheres);
      }
      const paintSlot = p.texels[slot * COPY_TEXEL_FLOATS + 11]!;
      writeCopyTexels(t, 0, copyRank(index), p.texels, slot, paintSlot);
    }
    if (faded) {
      this.presence.written += 1;
      this.rest.news += 1;
    }
    if (touched.size === 0) return;
    const { comesAndGoes = false } = this.options;
    for (const b of touched) {
      // A block keeps its sphere round every copy it drew (a copy shrunk to nothing leaves it as it was), but where
      // copies come and go: nothing is there then.
      const o = b * BLOCK_FLOATS;
      const was = p.blocks.slice(o, o + 6);
      measureBlock(p.texels, p.blocks, b);
      if (p.blocks[o + 5] === 0 && !comesAndGoes) p.blocks.set(was, o);
      this.blockSphere(b, spheres);
      if (comesAndGoes) this.blockMean[b] = meanScale(p, b);
    }
    let largest = 0;
    for (let o = 5; o < p.blocks.length; o += BLOCK_FLOATS) largest = Math.max(largest, p.blocks[o]!);
    p.largestScale = largest;
    this.texture.needsUpdate = true;
    this.rest.dirty = true;
    this.revision += 1;
    // A copy's new scale may bring a level nearer than the wind's reach.
    for (const d of this.draws) d.windKey = '';
    this.updateBounds();
    this.share?.touched();
    if (this.options.moved !== undefined && spheres.length > 0) this.options.moved(spheres);
  }

  /**
   * Mark a level's draw whose every vertex is drawn past its foliage's wind reach (`wind-reach.ts`), worked out again
   * when its materials, the project's LOD tuning, the set's world scale or its copies changed.
   */
  private syncWind(d: SetDraw): void {
    const ws = maxScaleOf(d.mesh.matrixWorld.elements);
    const key = windKeyOf(d.mesh, this.tuning.revision, ws);
    if (d.windKey === key) return;
    d.windKey = key;
    if (syncWindStill(d.mesh, this.nearestOf(d)) && d.binding.row !== null) {
      this.table?.copySets.relocateRowPool?.(d.binding.row);
    }
  }

  /** How near the eye a copy drawn by `d` comes at its level (m; 0: no switch distance, always within the wind's reach). */
  private nearestOf(d: SetDraw): number {
    const ws = maxScaleOf(d.mesh.matrixWorld.elements);
    const group = d.near ? -1 : d.part.lod;
    const switchAt = group >= 0 ? (this.plan.groups[group]?.distances[d.part.level] ?? 0) : 0;
    let nearest = 0;
    if (switchAt > 0) {
      // The smallest and largest copy that draws (a copy shrunk to nothing, a hidden one, draws no vertex).
      const p = this.prepared;
      let lo = Infinity;
      let hi = 0;
      for (let slot = 0; slot < p.count; slot += 1) {
        const t = slot * COPY_TEXEL_FLOATS;
        const sc = Math.max(Math.abs(p.texels[t + 8]!), Math.abs(p.texels[t + 9]!), Math.abs(p.texels[t + 10]!));
        if (sc <= 0) continue;
        lo = Math.min(lo, sc);
        hi = Math.max(hi, sc);
      }
      let radius = 0;
      if (!this.perCopy) for (let o = 0; o < p.blocks.length; o += BLOCK_FLOATS) radius = Math.max(radius, p.blocks[o + 3]!);
      if (Number.isFinite(lo)) nearest = levelNearestMetres({ switchAt, smallestScale: lo * ws, largestScale: hi * ws, modelReach: this.reach, slack: radius * ws }, this.tuning.bias, this.tuning.hysteresis);
    }
    return nearest;
  }

  /** Block `b`'s world sphere (with the model's reach) pushed onto `out`. */
  private blockSphere(b: number, out: number[]): void {
    const bl = this.prepared.blocks;
    const o = b * BLOCK_FLOATS;
    if (this.options.comesAndGoes === true && bl[o + 5] === 0) return;
    this.group.updateWorldMatrix(true, false);
    const w = this.group.matrixWorld;
    scratchSphere.center.set(bl[o]!, bl[o + 1]!, bl[o + 2]!);
    scratchSphere.radius = bl[o + 3]! + this.reach * bl[o + 5]!;
    scratchSphere.applyMatrix4(w);
    out.push(scratchSphere.center.x, scratchSphere.center.y, scratchSphere.center.z, scratchSphere.radius);
  }

  /** Copy `copy`'s matrix (in the set's frame) into `out`. */
  private copyMatrix(copy: number, out: THREE.Matrix4): THREE.Matrix4 {
    const t = this.slotOf[copy]! * COPY_TEXEL_FLOATS;
    const x = this.prepared.texels;
    return out.compose(scratchP.set(x[t]!, x[t + 1]!, x[t + 2]!), scratchQ.set(x[t + 4]!, x[t + 5]!, x[t + 6]!, x[t + 7]!), scratchS.set(x[t + 8]!, x[t + 9]!, x[t + 10]!));
  }

  /** Copy `index` as drawn now (position, quaternion, scale; in the set's frame), or null. */
  copyTransform(index: number): number[] | null {
    if (index < 0 || index >= this.prepared.count) return null;
    const t = this.slotOf[index]! * COPY_TEXEL_FLOATS;
    const x = this.prepared.texels;
    return [x[t]!, x[t + 1]!, x[t + 2]!, x[t + 4]!, x[t + 5]!, x[t + 6]!, x[t + 7]!, x[t + 8]!, x[t + 9]!, x[t + 10]!];
  }

  copyOf(mesh: THREE.Object3D, instanceId: number): number | null {
    // A hit through its model's shared draws carries its group.
    return (mesh === this.group || this.draws.some((d) => d.mesh === mesh)) && instanceId >= 0 && instanceId < this.prepared.count ? instanceId : null;
  }

  copyBox(index: number): THREE.Box3 | null {
    if (index < 0 || index >= this.prepared.count) return null;
    this.group.updateWorldMatrix(true, false);
    const m = this.copyMatrix(index, new THREE.Matrix4()).premultiply(this.group.matrixWorld);
    const out = new THREE.Box3();
    const box = new THREE.Box3();
    for (const part of this.plan.parts) {
      if (part.lod >= 0 && part.level !== 0) continue;
      const g = part.mesh.geometry;
      if (g.boundingBox === null) g.computeBoundingBox();
      out.union(box.copy(g.boundingBox!).applyMatrix4(scratchM.multiplyMatrices(m, part.local)));
    }
    return out.isEmpty() ? null : out;
  }

  /**
   * A ray against every copy shown (the most detailed level's meshes; a
   * sphere test first; the copy's index as `instanceId`), answered by the
   * first of the set's own draws that is shown (else its first), so a copy
   * is hit once whatever level it draws at now.
   */
  private raycastFrom(mesh: THREE.Mesh, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const own = this.draws.filter((d) => !d.near);
    const answer = own.find((d) => d.mesh.visible)?.mesh ?? own[0]?.mesh;
    if (mesh !== answer) return;
    this.raycastCopies(mesh.matrixWorld, mesh, raycaster, hits);
  }

  /** Every copy (placed by `world`) the ray hits, as hits on `object` with the copy's index. */
  private raycastCopies(world: THREE.Matrix4, object: THREE.Object3D, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const p = this.prepared;
    const found: THREE.Intersection[] = [];
    const ws = maxScaleOf(world.elements);
    const parts = this.plan.parts.filter((part) => part.lod < 0 || part.level === 0);
    const probes = parts.map((part) => new THREE.Mesh(part.mesh.geometry, part.mesh.material));
    for (let copy = 0; copy < p.count; copy += 1) {
      const t = this.slotOf[copy]! * COPY_TEXEL_FLOATS;
      const s = Math.max(Math.abs(p.texels[t + 8]!), Math.abs(p.texels[t + 9]!), Math.abs(p.texels[t + 10]!));
      if (s === 0) continue;
      scratchV.set(p.texels[t]!, p.texels[t + 1]!, p.texels[t + 2]!).applyMatrix4(world);
      const r = this.reach * s * ws;
      if (raycaster.ray.distanceSqToPoint(scratchV) > r * r) continue;
      this.copyMatrix(copy, scratchM);
      parts.forEach((part, k) => {
        const probe = probes[k]!;
        probe.matrixWorld.multiplyMatrices(world, scratchM).multiply(part.local);
        found.length = 0;
        probe.raycast(raycaster, found);
        for (const h of found) hits.push({ ...h, object, instanceId: copy });
      });
    }
  }

  /**
   * What the copies draw now for the view last culled (diagnostics only): a
   * block whose copies all take one level and none thins is counted whole,
   * the others copy by copy; kept until the view or a copy changes, or the
   * set is culled again (taken by the table, moved, its end changed).
   */
  stats(): InstanceSetStats {
    const from = this.exact;
    if (from !== null) this.toDistance = 1 / (from.zoom * this.tuning.bias);
    const nearOf = (x: number, y: number, z: number): number => Math.sqrt(from === null ? x * x + y * y + z * z : from.nearSq(x, y, z));
    const key = `${this.culled.count}|${this.revision}|${this.texture.version}|${this.tuningRevision}|${from?.eyes.join() ?? ''}|${this.toDistance}|${from?.stamp ?? 0}`;
    if (this.statsCache !== null && this.statsCache.key === key) return this.statsCache.stats;
    const p = this.prepared;
    const g0 = this.plan.groups[0];
    const byLevel = new Array<number>(g0 !== undefined ? g0.distances.length : 1).fill(0);
    let culled = 0;
    let thinned = 0;
    let inView = 0;
    const bl = p.blocks;
    // Where copies come and go, those with no size are places nobody has.
    const { comesAndGoes = false } = this.options;
    let copies = p.count;
    if (comesAndGoes) for (let o = 0; o < bl.length; o += BLOCK_FLOATS) if (bl[o + 5] === 0) copies -= bl[o + 7]!;
    if (this.view === null) {
      byLevel[0] = copies;
      return { copies, inView: 0, byLevel, culled: 0, thinned: 0 };
    }
    const w = this.world;
    const ws = this.worldScale;
    const { toDistance } = this;
    const d = this.density;
    const thins = d.w > 0.5;
    const dist = g0?.distances ?? [0];
    const last = dist.length - 1;
    const cullsAt = g0?.culls === true ? last : -1;
    const seen = new Uint8Array(p.blocks.length / BLOCK_FLOATS);
    // The blocks the view saw: as listed, or (drawn as the table's rows or waiting for them, its lists
    // made for the guarded view) tested against the exact one, those past their end or of copies shrunk to nothing left out.
    if (listsMayHoldTooMuch(this.table, this.share)) {
      const view = this.exact!;
      const e = this.drawEnd.end;
      const bs = this.blocksCull.spheresFor(w, ws);
      for (let b = 0; b < seen.length; b += 1) {
        const size = p.blocks[b * BLOCK_FLOATS + 5]!;
        const x = bs[b * 4]!, y = bs[b * 4 + 1]!, z = bs[b * 4 + 2]!, r = bs[b * 4 + 3]!;
        const ended = e !== null && e.perScale > 0 && Math.sqrt(view.acrossSq(x, z)) - r > Math.min(e.max, Math.max(e.min, e.perScale * size * ws));
        seen[b] = size > 0 && !ended && (view.camera === null || view.side(x, y, z, r) !== SphereSide.Outside) ? 1 : 0;
      }
    } else
      for (const list of this.lists) {
        if (list.reach !== Number.POSITIVE_INFINITY) continue;
        for (let n = 0; n < list.nView; n += 1) seen[this.blockOf[list.data[(list.header + n) * 4]!]!] = 1;
      }
    const count = (level: number, n: number, b: number): void => {
      if (level === cullsAt) culled += n;
      else {
        byLevel[level] = (byLevel[level] ?? 0) + n;
        if (seen[b] === 1) inView += n;
      }
    };
    for (let b = 0; b < bl.length / BLOCK_FLOATS; b += 1) {
      const o = b * BLOCK_FLOATS;
      if (comesAndGoes && bl[o + 5] === 0) continue;
      const cx = bl[o]!, cy = bl[o + 1]!, cz = bl[o + 2]!;
      const dc = nearOf(w[0]! * cx + w[4]! * cy + w[8]! * cz + w[12]!, w[1]! * cx + w[5]! * cy + w[9]! * cz + w[13]!, w[2]! * cx + w[6]! * cy + w[10]! * cz + w[14]!);
      const r = bl[o + 3]! * ws;
      const sLo = bl[o + 4]! * ws;
      const sHi = bl[o + 5]! * ws;
      // A block's own level (picked whole), else the range its copies' levels lie in.
      const own = !this.perCopy && g0 !== undefined ? Math.max(0, this.blockLevels[b * this.plan.groups.length]!) : -1;
      const lo = own >= 0 ? own : lodLevelOf(dist, Math.max(0, dc - r) * toDistance, sHi);
      const hi = own >= 0 ? own : lodLevelOf(dist, (dc + r) * toDistance, sLo);
      if (lo === hi && sLo > 0 && (!thins || (dc + r) * toDistance <= d.x * sLo)) {
        count(lo, bl[o + 7]!, b);
        continue;
      }
      for (let slot = bl[o + 6]!; slot < bl[o + 6]! + bl[o + 7]!; slot += 1) {
        const t = slot * COPY_TEXEL_FLOATS;
        const x = p.texels[t]!, y = p.texels[t + 1]!, z = p.texels[t + 2]!;
        const dd = nearOf(w[0]! * x + w[4]! * y + w[8]! * z + w[12]!, w[1]! * x + w[5]! * y + w[9]! * z + w[13]!, w[2]! * x + w[6]! * y + w[10]! * z + w[14]!) * toDistance;
        const s = Math.max(Math.abs(p.texels[t + 8]!), Math.abs(p.texels[t + 9]!), Math.abs(p.texels[t + 10]!)) * ws;
        if (thins && p.texels[t + 3]! >= copyDensityAt(dd, d.x * s, d.y * s, d.z)) {
          thinned += 1;
          continue;
        }
        count(own >= 0 ? own : lodLevelOf(dist, dd, s), 1, b);
      }
    }
    const stats = { copies, inView, byLevel, culled, thinned, trianglesByLevel: byLevel.map((n, l) => n * this.levelTriangles(l)) };
    this.statsCache = { key, stats };
    return stats;
  }

  /** Triangles one copy draws at a level of the first LOD group: that level's meshes and those outside every group (no near-shadow draw). */
  private levelTriangles(level: number): number {
    let n = 0;
    for (const d of this.draws) {
      if (d.near || !(d.part.lod < 0 || (d.part.lod === 0 && d.part.level === level))) continue;
      const g = d.geometry;
      n += Math.floor((g.index?.count ?? g.getAttribute('position')?.count ?? 0) / 3);
    }
    return n;
  }

  /** Copies in the blocks the view sees, summed over the most detailed draws (the frame probe's count). */
  copiesInView(): number {
    let n = 0;
    for (const list of this.lists) if (list.staticAll) n = Math.max(n, list.copiesInView);
    return n;
  }

  dispose(): void {
    if (this.disposed) return;
    this.leaveShare();
    this.disposed = true;
    // Let go within the static map's reach: drawn again once, without it.
    this.cast?.dispose();
    this.table?.forgetCopies(this.rowsSource);
    this.table = null;
    this.group.removeFromParent();
    for (const d of this.draws) {
      showForStaticPass(d.mesh, false);
      reportsOwnCasts(d.mesh, null);
      setCasterBoundsTest(d.mesh, null);
      dropMark(d.mesh.userData, VIEW_CULL_KEY);
      d.mesh.removeFromParent();
      // The render objects go with the draw: its material may outlive it, and would keep them.
      d.mesh.dispose();
      // The geometry shares the model's attributes and index, which a plain dispose would free on the GPU.
      disposeSharingGeometry(d.geometry, []);
    }
    for (const l of this.lists) l.texture.dispose();
    this.texture.dispose();
  }
}

/** A set as its owner holds it (of one class: there are hundreds, asked in every frame). */
class SetHandle implements GpuCopySetHandle {
  readonly group: THREE.Group;
  readonly count: number;
  readonly rowBytes: number;
  readonly member: ShareMember;

  constructor(private readonly set: GpuCopySet) {
    this.group = set.group;
    this.count = set.count;
    this.rowBytes = set.texture.image.data?.byteLength ?? 0;
    this.member = set.member;
  }

  get meshes(): THREE.Mesh[] {
    return [...this.set.meshes, ...this.set.nearShadows];
  }

  get drawMeshes(): readonly THREE.Mesh[] {
    return this.set.meshes;
  }

  get nearShadows(): readonly THREE.Mesh[] {
    return this.set.nearShadows;
  }

  get chunks(): GpuCopySetHandle['chunks'] {
    return this.set.chunks;
  }

  setCopy(index: number, transform: Parameters<GpuCopySetHandle['setCopy']>[1]): void {
    this.set.setCopies([{ index, transform }]);
  }

  setCopies(writes: readonly CopyWrite[]): void {
    this.set.setCopies(writes);
  }

  copyOf(mesh: THREE.Object3D, instanceId: number): ReturnType<GpuCopySetHandle['copyOf']> {
    return this.set.copyOf(mesh, instanceId);
  }

  copyBox(index: number): ReturnType<GpuCopySetHandle['copyBox']> {
    return this.set.copyBox(index);
  }

  stats(): ReturnType<GpuCopySetHandle['stats']> {
    return this.set.stats();
  }

  warmDraw(built: Set<string>): WarmDraw {
    return this.set.warmDraw(built);
  }

  shareKey(): string | null {
    return this.set.shareKey();
  }

  joinShare(share: ModelShare): void {
    this.set.joinShare(share);
  }

  casterCounts(out: SetCasterCounts): void {
    this.set.cast?.counts(out);
  }

  dispose(): void {
    this.set.dispose();
  }
}

/** Build a copies set of `template` for the first `count` copies of `floats` (the CPU instance set's surface, drawn on the GPU). */
export function buildGpuCopySet(template: ModelInstance, floats: Float32Array, count: number, name: string, options: GpuCopySetOptions = {}): GpuCopySetHandle {
  return new SetHandle(new GpuCopySet(template, count, floats, name, options));
}

/** Whether one of a shared set's draws holds values of its own now (a script's run-time values, per-object parameters, another material than its share's). */
function ownValuesOf(draws: readonly SetDraw[], share: ModelShare): boolean {
  const n = draws.length;
  for (let i = 0; i < n; i += 1) {
    const m = draws[i]!.mesh;
    if (m.userData[RUNTIME_VALUES_KEY] !== undefined || m.userData[OVERRIDES_KEY] !== undefined || m.material !== share.materialOf(i)) return true;
  }
  return false;
}

/**
 * A set's share key (`GpuCopySet.shareKey`): `head` (its levels, bend, near shadows, end, LOD tuning), then each draw's
 * geometry, materials, shadow flags, layers, render order, level and place in the model, and the values set on its
 * mesh as its entity was attached (render marks); null when a draw holds a value of its own (a script's, a paint
 * stream, a lightmap: an object).
 */
function shareKeyOf(draws: readonly SetDraw[], head: string[]): string | null {
  if (draws.length === 0) return null;
  const out = head;
  const ownKeys = ownDrawKeys();
  for (const d of draws) {
    const m = d.mesh;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    out.push(`${d.part.mesh.geometry.uuid}|${mats.map((x) => x.uuid).join(',')}|${m.castShadow ? 1 : 0}${m.receiveShadow ? 1 : 0}|${m.layers.mask}|${m.renderOrder}|${d.near ? 1 : 0}|${d.part.lod}:${d.part.level}|${d.part.local.elements.join(',')}`);
    for (const k of Object.keys(m.userData).sort()) {
      if (ownKeys.has(k) || k === GPU_COPIES_KEY) continue;
      const v: unknown = m.userData[k];
      if (v === undefined) continue;
      if ((typeof v === 'object' && v !== null) || typeof v === 'function') return null;
      out.push(`${k}=${String(v)}`);
    }
  }
  return out.join('\n');
}

/** Small stable ids for a share's key (objects with no id of their own). */
const shareIds = new WeakMap<object, number>();
let nextShareId = 1;
function idOf(o: object): number {
  let id = shareIds.get(o);
  if (id === undefined) shareIds.set(o, (id = nextShareId++));
  return id;
}

/** The scene `o` hangs under (null: not in one). */
function sceneOf(o: THREE.Object3D): THREE.Scene | null {
  let at = o;
  while (at.parent !== null) at = at.parent;
  return (at as THREE.Scene).isScene === true ? (at as THREE.Scene) : null;
}

/** Whether `o` is an instance set's group (its draws hang directly under it). */
export function isGpuCopySetGroup(o: THREE.Object3D): boolean {
  return o.children.some((c) => c.userData[GPU_COPIES_KEY] !== undefined);
}

/** The page flag that keeps instance sets out of the cached static shadow map unless marked static (`?setShadows=dynamic`: a diagnostic comparison). */
export const SET_SHADOWS_URL_PARAM = 'setShadows';

/** The LOD group a list's levels come from (a list outside every group: the first group's, for its cull size). */
function groupOfPlan(plan: InstanceSetPlan, group: number): InstanceSetPlan['groups'][number] | undefined {
  return group >= 0 ? plan.groups[group] : plan.groups[0];
}
