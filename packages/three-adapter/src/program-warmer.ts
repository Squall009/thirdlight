/**
 * Draws made before they are first drawn have their programs built ahead,
 * by the page's precompile, instead of in the frame that first draws them.
 *
 * A view that makes draws it keeps hidden until the camera reaches them (a
 * ground cover ring, a far level of stored copies) hands them here as they
 * are made. Here they are shown for the precompile (`hold`: drawn with
 * nothing in them, as they would draw; the precompile compiles what the
 * frame would draw, and a hidden draw is not drawn), a precompile is asked
 * for, and once it has run they go back to what their view says (`release`).
 * The precompile holds the present while it runs, so a held draw is never
 * presented. Each frame the views write their draws' state anew, so a held
 * draw is held again after them, until its precompile has run.
 *
 * What a scene will draw is handed here at its load, not when the camera
 * first reaches it: a voxel world's kit pieces (one held draw a program key),
 * its surfaces in each pass, the models the scene shows (cut, hidden and
 * other LOD levels too), ground cover and the far draws. One made later (a
 * grown texture page, a streamed set with a level no copy draws at yet)
 * costs a held present instead of a frame building its program. Only draws
 * that need it ask for one: a precompile holds the present, so one asked for
 * every set a streamed world makes would keep the page from presenting.
 *
 * A held draw that names its objects is compiled with them alone, in groups
 * of at most {@link WARM_GROUP_DRAWS}, one `compileAsync` a group and a frame
 * between groups; before the first picture the gate compiles what waits
 * together (three gives the page back between a compile's programs). One that
 * names none asks for the whole scene's precompile.
 *
 * Shadow programs: a precompile draws no shadow pass, so the shadow programs
 * of what is held are built by a real pass of the key light's shadow maps and
 * of the lamps' atlas over those draws alone, one group a frame
 * (`wantShadows`; the driver makes their pipelines on its own threads once a
 * picture was drawn, and a group is built when they are there): a voxel
 * world's shadow stand-ins (`voxel-shadow`), and the casting
 * draws of an arriving instance set or shared model draw (`copies-shadow`,
 * one a shadow key not built yet: `shadowKeyOf`). Both stay hidden while
 * held, so their frames present, one draw a group; a world's before the first
 * picture hold it, several a group: the picture waits for its shadows.
 * A set's draw is shown once its colour and its shadow programs are
 * built: each held draw shows once the groups it waits for are built (its own,
 * and another draw's that builds a key it skipped), whatever the draws handed
 * before it wait for, without waiting for the gate to be idle.
 *
 * What a held draw keeps from the picture is missed there: its programs come
 * before those of what may be drawn later, and after a moment
 * ({@link MISSED_MS}) they are given time whether the frames leave any or not.
 * What the frames leave out by themselves until its program is there
 * (first-draws.ts) is kept from them only while nobody sees any
 * ({@link WarmDraw.leftOut}): its program may be there already, and a draw in a
 * frame knows it at once where one held here waits for its group's turn.
 *
 * After a quality change that changed programs, the scene's other draws
 * (props, cover, effects: the voxel worlds' are compiled first, holding the
 * present) are handed as background draws ({@link hiddenWarmDraw}): hidden
 * while held, compiled a group a frame while frames present, shown again
 * once every held draw's precompile has run.
 */
import * as THREE from 'three';
import type { ProgramsState } from '@thirdlight/runtime';

import { batchRefusal } from './batching';
import { MISSED_MS } from './build-pacer';
import { COPY_POOL_CHUNK_KEY } from './copy-geometry-pool';
import { COPY_ROW_KEY } from './copy-rows-draw';
import { graphBankOf } from './graph-share';
import { heldSightOf } from './held-sight';
import { LOCAL_LIGHTS_KEY } from './local-lights';
import { OWN_PREVIOUS_POSITION_KEY } from './motion-vectors';
import { SHARED_MATERIAL_KEY } from './node-materials';
import type { BackgroundNeed } from './precompile-gate';
import { SEE_THROUGH_KEY } from './see-through';
import { shadowSourceKeyOf } from './shadow-source';
import { SKIN_POOL_KEY } from './skin-palettes';
import { SURFACE_READ_KEY } from './surface-cache-read';
import { VOLUME_READ_KEY, VOLUME_READ_KIND_KEY } from './voxel-light-volume-layout';

function mergedDrawIdentity(m: THREE.Mesh): { readonly layoutKey: string; readonly mergedPath: string } | null {
  const rowDraw = m.userData[COPY_ROW_KEY] as { mergedPath?: string; binding?: { row?: { mergedPath?: string; poolLease?: { chunk?: { layout?: { key?: string } } } | null } | null } } | undefined;
  if (rowDraw === undefined) return null;
  const chunk = m.geometry.userData[COPY_POOL_CHUNK_KEY] as { layout?: { key?: string } } | undefined;
  const layoutKey = chunk?.layout?.key ?? rowDraw.binding?.row?.poolLease?.chunk?.layout?.key;
  const mergedPath = rowDraw.mergedPath ?? rowDraw.binding?.row?.mergedPath;
  if (layoutKey === undefined || mergedPath === undefined) return null;
  return { layoutKey, mergedPath };
}

/**
 * What three keys a copies draw's program by besides the scene (copies read from a table or a texture: three does
 * not key such a draw by its mesh): draws with the same key share one program, so a draw whose key was built needs
 * no precompile. Merged draws are keyed by material, layout key and merged path.
 */
export function programKeyOf(m: THREE.Mesh): string {
  const merged = mergedDrawIdentity(m);
  if (merged !== null) {
    const mat = Array.isArray(m.material) ? m.material.map(materialKeyOf).join(',') : materialKeyOf(m.material);
    return `merged|${mat}|${merged.layoutKey}|${merged.mergedPath}`;
  }
  return `${materialKeyOf(m.material as THREE.Material)}|${geometryLayoutKey(m.geometry)}|${m.castShadow}|${m.receiveShadow}${heldSightOf(m) !== undefined ? '|held' : ''}`;
}

/** A material as a program is keyed by it: what it has in common with the others drawing through its shared nodes (graph-share.ts), else itself. */
const materialKeyOf = (m: THREE.Material): string => (graphBankOf(m) === null ? null : plainMaterialShaderKey(m)) ?? m.uuid;

const MATERIAL_KEY_SKIP = /^(is[A-Z]|_)|^(visible|version|uuid|name|opacity|userData|iridescenceThicknessRange)$/;
const MATERIAL_ENUM_PROPS = new Set(['side', 'blending', 'combine', 'normalMapType']);
const ALLOWED_PLAIN_MATERIAL_USER_DATA = new Set([SHARED_MATERIAL_KEY, 'gltfExtensions']);
const PLAIN_KEY_KINDS: ReadonlySet<WarmKind> = new Set<WarmKind>(['model', 'stamped-model', 'skinned-batch', 'sprites']);
const protoGetterCache = new WeakMap<object, readonly string[]>();

function materialKeys(obj: object): string[] {
  const keys = Object.keys(obj);
  const ctor = obj.constructor;
  let protoKeys = protoGetterCache.get(ctor);
  if (protoKeys === undefined) {
    const found: string[] = [];
    let proto: object | null = Object.getPrototypeOf(obj);
    while (proto !== null) {
      const descriptors = Object.getOwnPropertyDescriptors(proto);
      for (const key in descriptors) {
        if (typeof descriptors[key]?.get === 'function') found.push(key);
      }
      proto = Object.getPrototypeOf(proto);
    }
    protoKeys = found;
    protoGetterCache.set(ctor, protoKeys);
  }
  for (let i = 0; i < protoKeys.length; i += 1) keys.push(protoKeys[i]!);
  return keys;
}

/**
 * Structural shader key for plain materials and graph materials that share their nodes (graph-share.ts) that matches what three
 * hashes in `RenderObject.getMaterialCacheKey()`, so distinct clones differing
 * only in tint, scalar values, or uuid do not trigger redundant precompiles.
 */
function plainMaterialShaderKey(material: THREE.Material): string | null {
  if (keysThisPass === null) return plainMaterialShaderKeyNow(material);
  let key = keysThisPass.get(material);
  if (key === undefined) keysThisPass.set(material, (key = plainMaterialShaderKeyNow(material)));
  return key;
}

/**
 * The materials' keys within one pass of the warmer (null: no pass runs). A pass changes no material and asks the
 * same few hundreds of draws' keys over and over, each walking its material's properties and nodes: a scene coming in
 * spent more than a tenth of its start on it.
 */
let keysThisPass: Map<THREE.Material, string | null> | null = null;

function plainMaterialShaderKeyNow(material: THREE.Material): string | null {
  const m = material as THREE.Material & {
    isNodeMaterial?: boolean;
    clippingPlanes?: readonly unknown[] | null;
    defines?: Record<string, unknown> | null;
  };
  // A graph material's marks come from its graph, so its nodes' own key tells it apart; another node material's may not.
  const graph = graphBankOf(material) !== null;
  if (m.isNodeMaterial === true && !graph) return null;
  if (m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return null;
  if (m.clippingPlanes != null && m.clippingPlanes.length > 0) return null;
  let definesKey = '';
  if (m.defines != null) {
    const defineNames = Object.keys(m.defines).sort();
    for (const name of defineNames) {
      const value = m.defines[name];
      if (typeof value === 'object' && value !== null) return null;
      definesKey += `${name}=${String(value)},`;
    }
  }
  const userData = m.userData;
  if (userData !== undefined && userData !== null && !graph) {
    for (const key of Object.keys(userData)) {
      if (userData[key] !== undefined && !ALLOWED_PLAIN_MATERIAL_USER_DATA.has(key)) return null;
    }
  }
  const rec = m as unknown as Record<string, unknown>;
  let key = `plain|${typeof m.customProgramCacheKey === 'function' ? m.customProgramCacheKey() : ''}|def:${definesKey}|`;
  const keys = materialKeys(m).sort();
  for (const property of keys) {
    if (MATERIAL_KEY_SKIP.test(property)) continue;
    const value = rec[property];
    let valueKey: string;
    if (value !== null) {
      const type = typeof value;
      if (type === 'number') {
        valueKey = MATERIAL_ENUM_PROPS.has(property) ? String(value) : value !== 0 ? '1' : '0';
      } else if (type === 'object') {
        const tex = value as { isTexture?: boolean; mapping?: unknown; channel?: unknown; magFilter?: unknown; minFilter?: unknown; wrapS?: unknown; wrapT?: unknown; wrapR?: unknown };
        valueKey = tex.isTexture === true ? `{${tex.mapping}|${tex.channel}|${tex.magFilter}|${tex.minFilter}|${tex.wrapS}|${tex.wrapT}|${tex.wrapR}}` : '{}';
      } else {
        valueKey = String(value);
      }
    } else {
      valueKey = String(value);
    }
    key += `${property}:${valueKey},`;
  }
  return key;
}

function instanceDataKey(attribute: { isStorageInstancedBufferAttribute?: boolean } | null | undefined): string {
  if (attribute === null || attribute === undefined) return '-';
  return attribute.isStorageInstancedBufferAttribute === true ? 's' : 'a';
}

function geometryLayoutKey(geometry: THREE.BufferGeometry): string {
  let key = (geometry as THREE.BufferGeometry & { isInstancedBufferGeometry?: boolean }).isInstancedBufferGeometry === true ? 'ig|' : '';
  for (const name of Object.keys(geometry.attributes).sort()) {
    const attribute = geometry.attributes[name] as THREE.BufferAttribute & { isInstancedBufferAttribute?: boolean };
    const arrayType = attribute.array?.constructor?.name ?? '';
    key += `${name}:${attribute.itemSize}:${arrayType}:${attribute.normalized ? 'n' : ''}${attribute.isInstancedBufferAttribute === true ? 'i' : ''},`;
  }
  return `${key}|idx:${geometry.index !== null ? 1 : 0}`;
}

/**
 * Colour-pass program identity across distinct held draws: adds the object and morph flags three keys colour programs
 * by so in-flight deduplication never merges draws that compile different shaders.
 */
function colourKeyOf(o: THREE.Object3D, kind: WarmKind | undefined): string | null {
  const m = o as THREE.Mesh & {
    isSkinnedMesh?: boolean;
    isInstancedMesh?: boolean;
    isBatchedMesh?: boolean;
    count?: number;
    skeleton?: { bones?: readonly unknown[] } | null;
    instanceMatrix?: { isStorageInstancedBufferAttribute?: boolean } | null;
    instanceColor?: { isStorageInstancedBufferAttribute?: boolean } | null;
    morphTexture?: unknown;
  };
  if (m.isMesh !== true || Array.isArray(m.material) || m.material === undefined || m.geometry === undefined) return null;
  if (mergedDrawIdentity(m) !== null) return programKeyOf(m);
  const morphAttrs = m.geometry.morphAttributes as Record<string, readonly unknown[] | undefined> | undefined;
  const morphKeys = morphAttrs !== undefined ? Object.keys(morphAttrs).filter((k) => (morphAttrs[k]?.length ?? 0) > 0).sort() : [];
  const hasMorph = morphKeys.length > 0;
  const skelKey = m.isSkinnedMesh === true ? (m.skeleton?.bones ? m.skeleton.bones.length : -1) : -2;
  const instKey =
    m.isInstancedMesh === true
      ? `i:${instanceDataKey(m.instanceMatrix)}${instanceDataKey(m.instanceColor)}${m.morphTexture != null ? 'm' : ''}`
      : (m.count ?? 0) > 1
        ? `c:${m.uuid}`
        : '0';
  const batchKey = m.isBatchedMesh === true ? 1 : 0;
  const morphKey = !hasMorph
    ? '0'
    : `m:${m.geometry.id}:${m.geometry.morphTargetsRelative ? 1 : 0}:${morphKeys.map((k) => `${k}=${morphAttrs![k]?.length ?? 0}`).join(',')}`;
  const ownPrev = m.userData[OWN_PREVIOUS_POSITION_KEY] === true ? 1 : 0;
  const localLights = m.userData[LOCAL_LIGHTS_KEY] ?? '';
  const surfaceRead = m.userData[SURFACE_READ_KEY] ?? '';
  const seeThrough = m.userData[SEE_THROUGH_KEY] === false ? 0 : 1;
  const volumeRead = m.userData[VOLUME_READ_KEY] === false ? 0 : 1;
  const volumeKind = m.userData[VOLUME_READ_KIND_KEY] ?? '';
  const marks = `ll:${localLights}|sr:${surfaceRead}|st:${seeThrough}|vr:${volumeRead}|vk:${volumeKind}|op:${ownPrev}`;
  if (kind !== undefined && PLAIN_KEY_KINDS.has(kind) && m.isBatchedMesh !== true && !hasMorph && ownPrev === 0) {
    const matKey = plainMaterialShaderKey(m.material);
    if (matKey !== null) {
      return `${matKey}|${geometryLayoutKey(m.geometry)}|rs:${m.receiveShadow ? 1 : 0}|sk:${skelKey}|${instKey}|${marks}`;
    }
  }
  return `${programKeyOf(m)}|sk:${skelKey}|${instKey}|b:${batchKey}|${morphKey}|${marks}`;
}

/**
 * The most draws one group holds: a compile walks and lists its objects in one
 * task, and once frames present a group's size bounds what is kept waiting by it.
 */
export const WARM_GROUP_DRAWS = 16;

/**
 * What a held draw is, counted by kind (diagnostics; `voxel-*`: a voxel surface in one pass; `skinned-batch`:
 * characters' parts drawn instanced from the palette pool; `sprites`: sprites drawn together;
 * `copies-shadow`: a held copies draw's shadow programs;
 * `decals`: an object's program with projected decals, drawn without them meanwhile; `effects`: an effect's particles,
 * before it first plays).
 */
export type WarmKind = 'kit-piece' | 'model' | 'stamped-model' | 'voxel-colour' | 'voxel-ground' | 'voxel-shadow' | 'cover' | 'far' | 'copies' | 'copies-shadow' | 'skinned-batch' | 'sprites' | 'decals' | 'first-draw' | 'effects' | 'rebuild';

/** The kinds a held draw may be, in the order diagnostics list them. */
export const WARM_KINDS: readonly WarmKind[] = Object.freeze(['kit-piece', 'model', 'stamped-model', 'voxel-colour', 'voxel-ground', 'voxel-shadow', 'cover', 'far', 'copies', 'copies-shadow', 'skinned-batch', 'sprites', 'decals', 'first-draw', 'effects', 'rebuild']);

/**
 * The page flag for the same-hour comparison: `?warmSetShadows=off` builds held draws' shadow programs at their first
 * drawn frame and lets an instance set's builds go 10 s after it is let go, as before.
 */
export const WARM_SET_SHADOWS_URL_PARAM = 'warmSetShadows';

/** Whether a page's query keeps shadow programs warmed and set builds pinned (anything but `off`). */
export function warmSetShadowsFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(WARM_SET_SHADOWS_URL_PARAM) !== 'off';
}

/** Held draws whose objects are drawn only by shadow passes: built by the shadow warm, never by a colour precompile. */
const SHADOW_KIND: WarmKind = 'voxel-shadow';

/**
 * The most draws one shadow group of a voxel world's stand-ins builds before the first picture: no frame presents then,
 * so a group may take longer than an interval; four (about 4 ms a draw) clear a world's stand-ins four times as fast
 * as one a frame.
 */
export const WARM_SHADOW_GROUP_DRAWS = 4;

/**
 * The draws one shadow group builds in a frame that presents (an instance set's, a voxel world's later on): the group
 * builds on the main thread (about 4 ms a draw measured), so one draw keeps that frame within its interval at 30 Hz;
 * four made a 12-17 ms frame. Few groups are wanted: sets of one look share a key (`shadowKeyOf`).
 */
export const WARM_SET_SHADOW_GROUP_DRAWS = 1;

/**
 * What a casting draw's shadow program is keyed by: its shadow source (`shadow-source.ts`: one per plain sides, for
 * cutouts read alike, for materials of the same nodes, or the material's own) and its vertex layout. A held draw whose key was built hands no shadow draw.
 */
export function shadowKeyOf(m: THREE.Mesh): string {
  const merged = mergedDrawIdentity(m);
  if (merged !== null) {
    return `merged|${shadowSourceKeyOf(m.material as THREE.Material)}|${merged.layoutKey}|${merged.mergedPath}`;
  }
  return `${shadowSourceKeyOf(m.material as THREE.Material)}|${Object.keys(m.geometry.attributes).sort().join(',')}|${m.geometry.index !== null}|${m.receiveShadow}`;
}

/** A draw (or a view's set of them) whose programs are built ahead. */
export interface WarmDraw {
  /** What it is (counted by kind; absent: not counted). */
  readonly kind?: WarmKind;
  /** Compiled in the background while frames present (its `hold` keeps it from being drawn meanwhile). */
  readonly background?: boolean;
  /** What its `hold` keeps from the frames, in them again once it is released (absent: nothing). */
  readonly keeps?: readonly THREE.Object3D[];
  /** Not kept from frames that are seen: they leave what has no program out, and have it built (first-draws.ts). */
  readonly leftOut?: boolean;
  /**
   * The objects to compile, asked after `wanted` answered true: compiled with these alone (shown for the compile
   * whatever their own `visible` says), in groups. Absent: the whole scene is precompiled with it held.
   */
  objects?(): readonly THREE.Object3D[];
  /**
   * Whether it still has programs to build ahead, asked once, in the frame after it was handed over (its view has
   * written it once): one that draws already built its programs in that frame; one whose programs another draw
   * already built (three shares a program between draws of one material and layout) needs none.
   */
  wanted(): boolean;
  /** Shown for the precompile, drawing nothing (called again every frame until it has run). */
  hold(): void;
  /** Back to what its view says: its programs are built, or (`there` false) it is no longer waited for. */
  release(there?: boolean): void;
  /** False: let go (its view dropped it); it is neither held nor released again. */
  alive(): boolean;
}

/**
 * A held draw of `meshes` made for their programs, one a program key not in `built` (a key is added once its
 * precompile, or its shadow pass, has run). They are built alone, never shown.
 */
export function meshWarmDraw(kind: WarmKind, meshes: () => Iterable<THREE.Mesh>, built: Set<string>, o: { alive?(): boolean } = {}): WarmDraw {
  let held: THREE.Mesh[] = [];
  return {
    kind,
    wanted: () => {
      held = oneByProgramKey(meshes(), programKeyOf, built);
      return held.length > 0;
    },
    objects: () => held,
    hold: () => undefined,
    release: () => {
      for (const m of held) built.add(programKeyOf(m));
      held = [];
    },
    alive: () => o.alive?.() ?? true,
  };
}

/**
 * Draws kept from the frames while their programs are built in the background (a quality change's rest of the scene):
 * `hide` (each object hidden while held: a mesh, or the LOD it is a level of, whose own update would show it again),
 * `reps` compiled (one a program; a function: asked when first wanted). Each hidden object's own `visible` is put back
 * once built. Also an instance set arriving as the camera nears it: hidden until its programs are built (`built`: the
 * keys built so far, so a set sharing them shows at once).
 */
export function hiddenWarmDraw(hide: readonly THREE.Object3D[], reps: readonly THREE.Object3D[] | (() => readonly THREE.Object3D[]), o: { readonly kind?: WarmKind; readonly built?: Set<string>; readonly leftOut?: boolean; keyOf?(m: THREE.Mesh): string; alive?(): boolean } = {}): WarmDraw {
  const was = new Map<THREE.Object3D, boolean>();
  // Asked once, when the draw is first wanted (what it draws then, its materials on).
  let held: readonly THREE.Object3D[] = typeof reps === 'function' ? [] : reps;
  return {
    kind: o.kind ?? 'rebuild',
    background: true,
    keeps: hide,
    leftOut: o.leftOut === true,
    wanted: () => {
      if (typeof reps === 'function') held = reps();
      return held.length > 0;
    },
    objects: () => held,
    hold: () => {
      for (const o of hide) {
        if (!was.has(o)) was.set(o, o.visible);
        o.visible = false;
      }
    },
    release: (there = true) => {
      for (const [obj, v] of was) obj.visible = v;
      was.clear();
      // The programs built now need no warm for the next draw that shares them (copies: their key, `programKeyOf`).
      if (there && o.built !== undefined) for (const m of held) o.built.add((o.keyOf ?? programKeyOf)(m as THREE.Mesh));
    },
    alive: () => o.alive?.() ?? true,
  };
}

/**
 * Batches with a program of their own kind (characters drawn from the palette pool, sprites drawn by their
 * rows): one whose program is not built yet (`built`: by what three keys it by, so another material of the same shape
 * counts as built) is hidden while it is built in the background, frames presenting: a new kind of character shows a
 * few frames late instead of stopping the page. Frames that are seen draw characters as soon as they can by themselves;
 * sprites are kept from them all the same, for the program of their shadows.
 */
export function kindBatchWarm(kind: 'skinned-batch' | 'sprites', built: Set<string>): (mesh: THREE.Mesh) => WarmDraw {
  const keyOf = (m: THREE.Mesh): string => colourKeyOf(m, kind) ?? programKeyOf(m);
  return (mesh) => hiddenWarmDraw([mesh], () => (built.has(keyOf(mesh)) ? [] : [mesh]), { kind, built, keyOf, leftOut: kind === 'skinned-batch', alive: () => mesh.parent !== null });
}

/**
 * Set true on a mesh whose copies another draw draws for it (an instance set drawn through its model's shared draws):
 * it draws nothing itself, so no program is built ahead for it.
 */
export const DRAWN_ELSEWHERE_KEY = '__tlDrawnElsewhere';

/**
 * The meshes below `sub` drawn with one material (every LOD level's and hidden part's too): what it may draw. A
 * character's on the palette pool is drawn by its batch, never itself, unless no batch takes it.
 */
export function meshesBelow(sub: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  sub.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh === true && !Array.isArray(m.material) && m.userData[DRAWN_ELSEWHERE_KEY] !== true && (m.userData[SKIN_POOL_KEY] === undefined || batchRefusal(m) !== null)) out.push(m);
  });
  return out;
}

/**
 * Each subtree an entity shows from now on (a model arriving: every LOD level and cut part with it) to `warmer`, one
 * held draw a program key not built yet; `stamped`: the entity is a stamped object (counted apart).
 */
export function warmShownModels(graph: { onShown(fn: (entityId: string, sub: THREE.Object3D) => void): void; node(id: string): unknown }, warmer: { add(d: WarmDraw): void }, stamped: (entityId: string) => boolean, background: (entityId: string) => boolean = () => false): void {
  const built = new Set<string>();
  graph.onShown((id, sub) => {
    const alive = (): boolean => graph.node(id) !== undefined && sub.parent !== null;
    // One arriving as the camera nears it (an instance set loaded by tile) is hidden until built, frames presenting.
    if (background(id)) warmer.add(hiddenWarmDraw([sub], () => oneByProgramKey(meshesBelow(sub), programKeyOf, built), { kind: 'copies', built, alive }));
    else warmer.add(meshWarmDraw(stamped(id) ? 'stamped-model' : 'model', () => meshesBelow(sub), built, { alive: () => graph.node(id) !== undefined }));
  });
}

export interface ProgramWarmerDeps {
  /** No precompile wanted or running. */
  idle(): boolean;
  /** Precompile generation counter (bumped on restart, quality/scene rebuild, or give-up). */
  generation?(): number;
  /** Ask for a precompile of the scene before the next present. */
  want(): void;
  /** Ask for precompiles of these objects alone, one a group, before the next present, or meanwhile where frames present (absent: `want`). */
  wantGroups?(groups: readonly (readonly THREE.Object3D[])[], done?: (ok?: boolean) => void): void;
  /** Ask for precompiles of these objects alone, one a group, while frames present, by what they are for (absent: as `wantGroups`). */
  wantBackground?(groups: readonly (readonly THREE.Object3D[])[], done?: (ok?: boolean) => void, need?: BackgroundNeed): void;
  /** Whether frames present and go on without what is being built (absent: the picture may wait for it). */
  goesOn?(): boolean;
  /** Whether the first picture is still to come and waits for what held draws keep from it ({@link WarmDraw.keeps}; absent: it does not). */
  starting?(): boolean;
  /** These are in the frames again, which a held draw kept from them until now ({@link WarmDraw.keeps}). */
  shown?(objects: readonly THREE.Object3D[]): void;
  /** Something has been missing from the picture for long: what is built is to be given time after this frame, room or not. */
  hurry?(): void;
  /**
   * Ask for these objects' shadow programs, one group a frame; `presents`: those frames present
   * (absent: shadow programs are built at their first draw).
   */
  wantShadows?(groups: readonly (readonly THREE.Object3D[])[], presents: boolean, done?: (ok?: boolean) => void): void;
}

export interface ProgramWarmerStats {
  /** Draws whose programs were built ahead, and those waiting for a precompile. */
  warmed: number;
  waiting: number;
  /** Of `waiting`, the far draws'. */
  waitingFar: number;
  /** Objects handed to group precompiles, by kind (a draw without objects counts 1), and the groups asked for. */
  handed: Partial<Record<WarmKind, number>>;
  groups: number;
  /** Node builds the build keep holds past its keep time for held instance sets' draws (`node-builds.ts` pins; absent: none read). */
  pinned?: number;
  /** Instance sets released (shown) after being held, and the ms from hand-over to release: mean and worst (bench reading). */
  setsShown: { count: number; meanMs: number; maxMs: number };
}

/** Split `objects` into groups of at most `size`. */
export function groupsOf<T>(objects: readonly T[], size: number = WARM_GROUP_DRAWS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < objects.length; i += size) out.push(objects.slice(i, i + size));
  return out;
}

/**
 * The items of `items` whose program key (`keyOf`) is not in `built` yet, one an unbuilt key (the first met); their
 * keys are not added (a held draw adds them once built).
 */
export function oneByProgramKey<T>(items: Iterable<T>, keyOf: (t: T) => string, built: ReadonlySet<string>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const t of items) {
    const k = keyOf(t);
    if (built.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

/**
 * Where the programs the page will draw stand, from the precompile gate's idleness and the warmer's waiting draws:
 * `far` when only far draws wait (a scene's ready does not wait for them while their cache is being built).
 */
export function programsStateOf(gateIdle: boolean, s: Pick<ProgramWarmerStats, 'waiting' | 'waitingFar'>): ProgramsState {
  if (s.waiting === 0 && gateIdle) return 'settled';
  return s.waiting === s.waitingFar && s.waiting > 0 && gateIdle ? 'far' : 'waiting';
}

/** A group handed to the gate: built once the gate reports it (`done`), for the programs of the generation it was handed in. */
interface Handed {
  built: boolean;
  readonly gen: number;
}

/** An object handed in a group, with the held draw it came from (and others that wait for its build). */
interface Owned {
  readonly o: THREE.Object3D;
  readonly d: WarmDraw;
  also?: WarmDraw[];
  /** A casting draw's shadow key, as it was handed (its layout changes at its first draw). */
  readonly key?: string;
}

export class ProgramWarmer {
  /** Handed over since the last frame. */
  private fresh: WarmDraw[] = [];
  /** Held for a precompile that has not run yet. */
  private held: WarmDraw[] = [];
  private warmed = 0;
  private readonly handed: Partial<Record<WarmKind, number>> = {};
  private groups = 0;
  /** Foreground colour keys confirmed compiled for the current precompile generation. */
  private readonly fgColourBuilt = new Set<string>();
  /** Precompile generation `fgColourBuilt` applies to. */
  private builtGeneration = -1;
  /** Foreground colour keys queued or compiling, each with the group that builds it (avoids duplicate compiles across frames). */
  private readonly fgColourPending = new Map<string, Handed>();
  /** Representative foreground drawables for plain-keyed kinds so a lighting rebuild re-warms hidden or culled draws too. */
  private readonly fgColourReps = new Map<string, THREE.Object3D>();
  /** Background colour keys currently compiling, mapped to the group mark building each. */
  private readonly bgColourPending = new Map<string, Handed>();
  /** The shadow program keys built so far (`shadowKeyOf`): a copies draw's casting draws hand only the others. */
  private readonly shadowBuilt = new Set<string>();
  /** Shadow program keys handed to a group not built yet: a draw needing one waits for that group, not its own. */
  private readonly shadowPending = new Map<string, Handed>();
  /** Structural colour and shadow keys recorded per object so eviction drops stale built-key entries. */
  private readonly keysByObject = new WeakMap<object, Set<string>>();
  /** When each held draw was handed over (performance clock): how long what it keeps has been missing from the picture. */
  private readonly since = new WeakMap<WarmDraw, number>();
  private readonly shown = { count: 0, sumMs: 0, maxMs: 0 };
  /**
   * The groups each held draw waits for (its own, and a group another draw handed that builds a key it skipped):
   * shown once they are built, whatever the draws handed before it still wait for. A draw absent waits for the gate
   * to be idle (a whole precompile).
   */
  private readonly waits = new Map<WarmDraw, Handed[]>();

  constructor(private readonly deps: ProgramWarmerDeps) {}

  private rememberObjectKey(o: object, key: string): void {
    let set = this.keysByObject.get(o);
    if (set === undefined) this.keysByObject.set(o, (set = new Set()));
    set.add(key);
  }

  /** Forget cached built keys owned by `o` after three releases its node build or pipeline. */
  forgetObject(o: unknown): void {
    if (o === null || o === undefined || typeof o !== 'object') {
      this.fgColourBuilt.clear();
      this.fgColourReps.clear();
      this.shadowBuilt.clear();
      return;
    }
    const recorded = this.keysByObject.get(o);
    if (recorded !== undefined) {
      for (const key of recorded) {
        this.fgColourBuilt.delete(key);
        this.shadowBuilt.delete(key);
        if (this.fgColourReps.get(key) === o) this.fgColourReps.delete(key);
      }
      this.keysByObject.delete(o);
    }
    const obj = o as THREE.Object3D;
    for (const key of [colourKeyOf(obj, 'model'), colourKeyOf(obj, undefined)]) {
      if (key === null) continue;
      this.fgColourBuilt.delete(key);
      if (this.fgColourReps.get(key) === obj) this.fgColourReps.delete(key);
    }
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh === true && !Array.isArray(mesh.material) && mesh.material !== undefined && mesh.geometry !== undefined) {
      this.shadowBuilt.delete(shadowKeyOf(mesh));
    }
  }

  /** A draw made hidden: its programs are built ahead of its first draw. */
  add(d: WarmDraw): void {
    this.since.set(d, performance.now());
    this.fresh.push(d);
  }

  /**
   * After the views wrote their draws for this frame, before the precompile
   * gate is asked whether the frame is presented.
   */
  frame(): void {
    keysThisPass = new Map();
    try {
      this.pass();
    } finally {
      keysThisPass = null;
    }
  }

  private pass(): void {
    const gen = this.deps.generation?.() ?? 0;
    const genChanged = gen !== this.builtGeneration;
    if (genChanged) {
      this.fgColourBuilt.clear();
      this.builtGeneration = gen;
    }
    if (this.held.length === 0 && this.fresh.length === 0 && this.fgColourPending.size === 0 && this.bgColourPending.size === 0) return;
    if (this.deps.idle() && (this.held.length > 0 || this.fgColourPending.size > 0 || this.bgColourPending.size > 0)) {
      // The precompile asked for has run (with them held): this frame draws them as their views say. A group given up
      // on is not built ahead: its keys build at their first draw.
      for (const d of this.held) this.release(d);
      this.held = [];
      this.waits.clear();
      for (const k of this.shadowPending.keys()) this.shadowBuilt.add(k);
      this.shadowPending.clear();
      for (const [k, h] of this.fgColourPending) if (h.gen === gen) this.fgColourBuilt.add(k);
      this.fgColourPending.clear();
      this.bgColourPending.clear();
    }
    const live = this.deps.goesOn?.() === true;
    if (live && this.held.some((d) => d.leftOut === true)) this.leaveToFrames();
    // Draws whose groups are all built: drawn this frame though the gate still builds others.
    if (this.waits.size > 0) {
      const out = new Set<WarmDraw>();
      for (const [d, w] of this.waits) {
        if (!w.every((h) => h.built)) continue;
        this.release(d);
        out.add(d);
        this.waits.delete(d);
      }
      if (out.size > 0) this.held = this.held.filter((d) => !out.has(d));
    }
    if (this.fresh.length > 0) this.handOver(live);
    this.held = this.held.filter((d) => d.alive());
    let missed = false;
    const long = performance.now() - MISSED_MS;
    for (const d of this.held) {
      d.hold();
      missed ||= d.keeps !== undefined && d.keeps.length > 0 && this.since.get(d)! <= long;
    }
    if (missed) this.deps.hurry?.();
  }

  /** Frames are seen again: what they leave out by themselves is theirs from now on, whether its group is built or not. */
  private leaveToFrames(): void {
    for (const d of this.held) {
      if (d.leftOut !== true) continue;
      this.release(d, false);
      this.waits.delete(d);
    }
    this.held = this.held.filter((d) => d.leftOut !== true);
  }

  /** The draws handed over since the last frame: held, and their groups handed to the gate. `live`: frames are seen meanwhile. */
  private handOver(live: boolean): void {
    let whole = false;
    // Each group's objects with the draw they came from (a group may hold several draws' objects).
    const front: Owned[] = [];
    const frontByKey = new Map<string, Owned>();
    // Kept from the frames until it is built: in the first picture all the same, which waits for it.
    const hidden: Owned[] = [];
    const behind: Owned[] = [];
    // What is missing from the picture until it is built: ahead of what is only on its way into it.
    const awaited: Owned[] = [];
    const bgByKey = new Map<string, Owned>();
    // The voxel stand-ins' (the first picture waits for them, a later one does not), and the arriving sets' casting draws.
    const shadows: Owned[] = [];
    const setShadows = new Map<string, Owned>();
    const drawn: WarmDraw[] = [];
    const gen = this.builtGeneration;
    for (const d of this.fresh) {
      if (!d.alive() || !d.wanted() || (live && d.leftOut === true)) continue;
      const own = this.deps.wantGroups !== undefined ? d.objects?.() : undefined;
      let handedCount = 0;
      if (own === undefined) {
        this.held.push(d);
        drawn.push(d);
        if (!this.waits.has(d)) this.waits.set(d, []);
        whole = true;
        handedCount = 1;
      } else if (this.deps.wantShadows !== undefined && d.kind === SHADOW_KIND) {
        this.held.push(d);
        drawn.push(d);
        if (!this.waits.has(d)) this.waits.set(d, []);
        for (const o of own) shadows.push({ o, d });
        handedCount = own.length;
      } else if (d.background === true && this.deps.wantBackground !== undefined) {
        this.held.push(d);
        drawn.push(d);
        if (!this.waits.has(d)) this.waits.set(d, []);
        const to = d.kind === 'first-draw' ? awaited : d.keeps !== undefined && d.keeps.length > 0 ? hidden : behind;
        // A program awaited by a draw is keyed by what reaches the object, which its own key does not say.
        if (d.kind === 'rebuild' || d.kind === 'decals' || d.kind === 'first-draw') {
          for (const o of own) to.push({ o, d });
          handedCount = own.length;
        } else {
          for (const o of own) {
            const key = colourKeyOf(o, d.kind);
            if (key !== null) {
              const inflight = this.bgColourPending.get(key);
              if (inflight?.gen === gen) {
                this.waits.get(d)?.push(inflight);
                continue;
              }
              const sameFrame = bgByKey.get(key);
              if (sameFrame !== undefined) {
                if (sameFrame.d !== d) (sameFrame.also ??= []).push(d);
                continue;
              }
              const entry: Owned = { o, d, key };
              bgByKey.set(key, entry);
              to.push(entry);
            } else {
              to.push({ o, d });
            }
            handedCount += 1;
          }
        }
        if ((d.kind === 'copies' || d.kind === 'sprites') && this.deps.wantShadows !== undefined) this.handShadows(d, own, setShadows);
      } else {
        if (d.kind === 'rebuild') {
          this.fgColourBuilt.clear();
          const seenKeys = new Set<string>();
          const compile = (o: THREE.Object3D, key: string | null): void => {
            const entry: Owned = key === null ? { o, d } : { o, d, key };
            if (key !== null) {
              seenKeys.add(key);
              frontByKey.set(key, entry);
            }
            front.push(entry);
            handedCount += 1;
          };
          for (const o of own) {
            const key = colourKeyOf(o, 'model');
            if (key !== null) this.rememberObjectKey(o, key);
            if (key === null || !seenKeys.has(key)) compile(o, key);
          }
          for (const [repKey, repObj] of this.fgColourReps) {
            if (!isAttachedToScene(repObj)) this.fgColourReps.delete(repKey);
            else if (!seenKeys.has(repKey)) compile(repObj, repKey);
          }
          if (handedCount === 0) {
            this.release(d);
            continue;
          }
          this.held.push(d);
          drawn.push(d);
          if (!this.waits.has(d)) this.waits.set(d, []);
        } else {
          const waits: Handed[] = [];
          let waitsOnPending = false;
          for (const o of own) {
            const key = colourKeyOf(o, d.kind);
            if (key !== null) {
              this.rememberObjectKey(o, key);
              if (d.kind !== undefined && PLAIN_KEY_KINDS.has(d.kind)) {
                const prevRep = this.fgColourReps.get(key);
                if ((prevRep === undefined || !isAttachedToScene(prevRep)) && isAttachedToScene(o)) {
                  this.fgColourReps.set(key, o);
                }
              }
              if (this.fgColourBuilt.has(key)) continue;
              waitsOnPending = true;
              const inflight = this.fgColourPending.get(key);
              if (inflight?.gen === gen) {
                waits.push(inflight);
                continue;
              }
              const sameFrame = frontByKey.get(key);
              if (sameFrame !== undefined) {
                if (sameFrame.d !== d) (sameFrame.also ??= []).push(d);
                continue;
              }
            }
            waitsOnPending = true;
            const entry: Owned = key === null ? { o, d } : { o, d, key };
            if (key !== null) frontByKey.set(key, entry);
            front.push(entry);
            handedCount += 1;
          }
          if (!waitsOnPending && own.length > 0) {
            this.release(d);
            continue;
          }
          this.held.push(d);
          drawn.push(d);
          this.waits.set(d, waits);
        }
      }
      if (d.kind !== undefined && handedCount > 0) this.handed[d.kind] = (this.handed[d.kind] ?? 0) + handedCount;
    }
    this.fresh = [];
    // A whole precompile: the draws wait for the gate to be idle.
    if (whole) for (const d of drawn) this.waits.delete(d);
    const hand = (
      list: readonly Owned[],
      size: number,
      ask: (groups: THREE.Object3D[][], done: (i: number, ok?: boolean) => void) => void,
      // `lent`: the scene's own draws, which it lets go itself.
      o: { readonly pending?: Map<string, Handed>; built?(key: string): void; readonly lent?: true } = {},
    ): void => {
      if (list.length === 0) return;
      const groups = groupsOf(list, size);
      const marks = groups.map((): Handed => ({ built: false, gen }));
      groups.forEach((g, i) => {
        for (const { d, also, key } of g) {
          for (const w of [d, ...(also ?? [])]) this.waits.get(w)?.push(marks[i]!);
          if (key !== undefined) o.pending?.set(key, marks[i]!);
        }
      });
      this.groups += groups.length;
      ask(
        groups.map((g) => g.map((x) => x.o)),
        (i, ok = true) => {
          marks[i]!.built = true;
          for (const { o: object, d, also, key } of groups[i]!) {
            // Let go while its program waited or was built: what the build made for the draw itself goes as it did.
            if (o.lent !== true && !d.alive() && also?.some((w) => w.alive()) !== true) object.dispose();
            // Handed again meanwhile, for other lights: that build is the one to wait for.
            if (key === undefined || o.pending?.get(key) !== marks[i]) continue;
            o.pending!.delete(key);
            if (ok) o.built?.(key);
          }
        },
      );
    };
    // The first picture waits for what is kept from the frames, so that it is in it: nothing presents meanwhile.
    const first = this.deps.starting?.() === true;
    hand(shadows, live ? WARM_SET_SHADOW_GROUP_DRAWS : WARM_SHADOW_GROUP_DRAWS, (g, done) => g.forEach((x, i) => this.deps.wantShadows!([x], live, (ok) => done(i, ok))));
    // A precompile holds the present while it runs: asked for only when something needs it.
    if (whole) this.deps.want();
    hand(front, WARM_GROUP_DRAWS, (g, done) => g.forEach((x, i) => this.deps.wantGroups!([x], (ok) => done(i, ok))), {
      pending: this.fgColourPending,
      built: (key) => void (gen === this.builtGeneration && this.fgColourBuilt.add(key)),
      lent: true,
    });
    // Colour first, then the sets' shadow groups: the gate builds in this order, so a set whose key comes early shows
    // before the burst's later keys are built.
    const ask = (need: BackgroundNeed) => (g: THREE.Object3D[][], done: (i: number, ok?: boolean) => void): void => g.forEach((x, i) => this.deps.wantBackground!([x], (ok) => done(i, ok), need));
    hand(awaited, 1, ask('missing'));
    const colours = { pending: this.bgColourPending };
    hand(hidden, WARM_GROUP_DRAWS, first ? (g, done) => g.forEach((x, i) => this.deps.wantGroups!([x], (ok) => done(i, ok))) : ask('kept'), colours);
    hand(behind, WARM_GROUP_DRAWS, ask('ahead'), colours);
    hand([...setShadows.values()], first ? WARM_SHADOW_GROUP_DRAWS : WARM_SET_SHADOW_GROUP_DRAWS, (g, done) => g.forEach((x, i) => this.deps.wantShadows!([x], !first, (ok) => done(i, ok))), { pending: this.shadowPending, built: (key) => void this.shadowBuilt.add(key) });
  }

  /** A held draw's programs are built (`there`), or it no longer waits for them: drawn as its view says from this frame (counted; an instance set's wait read). */
  private release(d: WarmDraw, there = true): void {
    if (!d.alive()) return;
    d.release(there);
    if (d.keeps !== undefined && d.keeps.length > 0) this.deps.shown?.(d.keeps);
    if (!there) return;
    this.warmed += 1;
    if (d.kind !== 'copies') return;
    const ms = performance.now() - this.since.get(d)!;
    this.shown.count += 1;
    this.shown.sumMs += ms;
    this.shown.maxMs = Math.max(this.shown.maxMs, ms);
  }

  /**
   * A copies draw's (or a batch of sprites') casting draws whose shadow programs are not built yet, one a shadow key (`shadowKeyOf`), to `out`
   * (counted); one whose key another draw's group is building waits for that group.
   */
  private handShadows(d: WarmDraw, own: readonly THREE.Object3D[], out: Map<string, Owned>): void {
    let fresh = 0;
    for (const o of own) {
      const m = o as THREE.Mesh;
      if (m.isMesh !== true || !m.castShadow) continue;
      const key = shadowKeyOf(m);
      this.rememberObjectKey(m, key);
      if (this.shadowBuilt.has(key)) continue;
      const building = this.shadowPending.get(key);
      if (building !== undefined) {
        this.waits.get(d)?.push(building);
        continue;
      }
      // Handed this frame already (this draw's or an earlier one's): this one waits for that group too.
      const owned = out.get(key);
      if (owned !== undefined) {
        if (owned.d !== d) (owned.also ??= []).push(d);
        continue;
      }
      out.set(key, { o: m, d, key });
      fresh += 1;
    }
    if (fresh > 0) this.handed['copies-shadow'] = (this.handed['copies-shadow'] ?? 0) + fresh;
  }

  /** Something that was in the picture is kept from it until its programs are built again (a quality change's rest of the scene). */
  rebuilding(): boolean {
    return this.held.some(hidesForRebuild) || this.fresh.some(hidesForRebuild);
  }

  /** What a quality change still hides is shown as it was, for the change that follows it to hide and build again. */
  endRebuild(): void {
    for (const d of this.held) {
      if (!hidesForRebuild(d)) continue;
      d.release();
      this.waits.delete(d);
    }
    this.held = this.held.filter((d) => !hidesForRebuild(d));
    this.fresh = this.fresh.filter((d) => !hidesForRebuild(d));
  }

  /** A draw in the scene for each program built ahead for models that came: drawn now or not (a level of detail out of use). */
  representatives(): THREE.Object3D[] {
    return [...this.fgColourReps.values()].filter(isAttachedToScene);
  }

  stats(): ProgramWarmerStats {
    let far = 0;
    for (const d of this.held) if (d.kind === 'far') far += 1;
    for (const d of this.fresh) if (d.kind === 'far') far += 1;
    return { warmed: this.warmed, waiting: this.held.length + this.fresh.length, waitingFar: far, handed: { ...this.handed }, groups: this.groups, setsShown: { count: this.shown.count, meanMs: this.shown.count === 0 ? 0 : Math.round(this.shown.sumMs / this.shown.count), maxMs: Math.round(this.shown.maxMs) } };
  }
}

const hidesForRebuild = (d: WarmDraw): boolean => d.kind === 'rebuild' && d.keeps !== undefined && d.keeps.length > 0;

function isAttachedToScene(o: THREE.Object3D): boolean {
  let p: THREE.Object3D | null = o;
  while (p.parent !== null) p = p.parent;
  return (p as THREE.Scene).isScene === true;
}

/**
 * The visible drawables below `scene` that a frame of `camera` may draw (none rendered elsewhere), in or out of its
 * view. `first`: none before it has its colour program (always so where the program cannot be told by a key).
 */
export function eachSceneDrawable(scene: THREE.Object3D, camera: THREE.Camera | undefined, visit: (o: THREE.Object3D, first: boolean) => void): void {
  const seen = new Set<string>();
  const walk = (o: THREE.Object3D): void => {
    if (!o.visible) return;
    const d = o as THREE.Object3D & { isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isSprite?: boolean };
    const isDrawable = d.isMesh === true || d.isLine === true || d.isPoints === true || d.isSprite === true;
    if (isDrawable && o.userData[DRAWN_ELSEWHERE_KEY] !== true && (camera === undefined || o.layers.test(camera.layers))) {
      const key = colourKeyOf(o, 'model');
      visit(o, key === null || !seen.has(key));
      if (key !== null) seen.add(key);
    }
    for (const c of o.children) walk(c);
  };
  walk(scene);
}

/** One caster for each shadow program of `scene`'s drawables and `also` ({@link shadowKeyOf}). */
export function dedupedSceneCasters(scene: THREE.Object3D, also: readonly THREE.Object3D[]): THREE.Object3D[] {
  const out = new Map<string, THREE.Object3D>();
  const take = (o: THREE.Object3D): void => {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true || !m.castShadow || Array.isArray(m.material)) return;
    const key = shadowKeyOf(m);
    if (!out.has(key)) out.set(key, m);
  };
  eachSceneDrawable(scene, undefined, take);
  also.forEach(take);
  return [...out.values()];
}

/** One drawable of `scene` for each colour program ({@link eachSceneDrawable}). */
export function dedupedSceneDrawables(scene: THREE.Object3D, camera?: THREE.Camera): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  eachSceneDrawable(scene, camera, (o, first) => void (first && out.push(o)));
  return out;
}

/**
 * Collect currently visible drawables below `scene` synchronously at call time
 * (deduplicated by colour program key) as a foreground `rebuild` draw so
 * draws compiled before a scene-wide light joined are re-warmed against the
 * new light set.
 */
export function sceneLightingWarmDraw(scene: THREE.Object3D, alive: () => boolean): WarmDraw {
  const snapshot = dedupedSceneDrawables(scene);
  let held: THREE.Object3D[] = [];
  return {
    kind: 'rebuild',
    background: false,
    wanted: () => {
      held = snapshot.filter((m) => isAttachedToScene(m));
      return true;
    },
    objects: () => held,
    hold: () => undefined,
    release: () => {
      held = [];
    },
    alive,
  };
}

/**
 * The programs of what `objects` answers (asked as it is handed over), built in the background as the scene is lit
 * from now on: nothing is hidden for them, `done` once they are there or given up on.
 */
export function relitWarmDraw(objects: () => readonly THREE.Object3D[], done: () => void): WarmDraw {
  let held: readonly THREE.Object3D[] = [];
  return {
    kind: 'rebuild',
    background: true,
    wanted: () => {
      held = objects();
      return true;
    },
    objects: () => held,
    hold: () => undefined,
    release: done,
    alive: () => true,
  };
}
