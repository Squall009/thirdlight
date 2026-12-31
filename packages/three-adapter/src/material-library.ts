/**
 * Project materials at runtime (editor view, Play and export).
 *
 * A material definition is a shader type plus overrides. On a model it
 * starts from the file's own material (a copy keeps its textures) and
 * changes only what it sets (its glow excepted: one that sets no emissive
 * colour, intensity or map draws none); on a box it starts from the shader defaults.
 * The shader types extend three's standard node material with TSL nodes,
 * so lighting, shadows and fog stay three's own:
 *
 * - foliage: COLOR_0 drives wind (R bend weight root→tip, G phase, B flutter,
 *   A thinness → a small translucency term). The vertex colour is read as data
 *   (`vertexColors` stays off). Double-sided without back-face normal flip.
 * - kit: UV0 is shifted by the object's world X / uvPeriod (per piece or
 *   instance, so the detail atlas flows across joins); a macro normal on UV1 is
 *   blended over the detail normal (whiteout). AO stays on its own UV set.
 * - water: the fluid shader (fluid-shader.ts), its params read as a fluid
 *   block's (project-model `waterParamsAsFluid`).
 * - trim: drawn as the layered surface it is, a graph material
 *   (project-model `trimSurfaceMaterial`): the sheet's three maps, each read
 *   once inside its rows; COLOR_0 R as occlusion, B as wetness.
 * - unlit: MeshBasicMaterial.
 *
 * Wind and time are one shared uniform block updated by `tick()`.
 *
 * A material with a `graph` is a graph material: its node graph
 * compiles to TSL (`material-graph.ts`) into one shared node material per
 * canonical digest (graph, parameters, the functions it calls — moving a
 * node never recompiles); the file's material is not used. Objects override
 * public parameters per drawn object (uniforms read `mesh.userData`), a
 * texture override gets its own compiled variant; shared materials never
 * change for one object.
 *
 * Scripts set public parameters per object while the game runs
 * (`setRuntimeValue` / `setRuntimeData`): a number, vector or colour goes on
 * the object for the shared material's per-object uniforms (nothing
 * recompiles, the material stays shared); a texture takes the variant path
 * of a texture override; a data parameter's grid is the object's own data
 * texture, swapped in per drawn object by its Sample data nodes.
 *
 * Node materials only (every view draws with `WebGPURenderer`);
 * the `onBeforeCompile` twins are archived in
 * `archive/webgl-renderer-17/`. The pixel-parity e2e compares the node
 * materials with the reference images those twins drew.
 *
 * Pure three.js: textures come from an injected loader (the host resolves
 * bytes; nothing here fetches).
 */
import { isKtx2 } from '@thirdlight/shared';
import { decalSheetCellSampling, heightAlphaTextures, layerSheetRows, localLightModeOf, projectMaterialAlpha, resolveMaterialInstances, trimSurfaceMaterial, type TrimSheet } from '@thirdlight/project-model';
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, type NodeBuilder } from 'three/webgpu';

import {
  applyGraphNodes,
  buildGraphMaterial,
  CELL_UV_KEY,
  TRIM_STRIPS_KEY,
  compileMaterialGraph,
  digestOf,
  MATERIAL_IDS_KEY,
  materialGraphCanonical,
  OWN_DRAW_KEY,
  OVERRIDES_KEY,
  RUNTIME_VALUES_KEY,
  type RuntimeValuesLike,
  type CompiledMaterialGraph,
  type GraphProblem,
  type GraphSurface,
  type MaterialFunctionLike,
  type MaterialGraphLike,
  type MaterialParameterLike,
  type SamplerLike,
} from './material-graph';
import { GraphBanks, GraphReads } from './graph-share';
import { copyRoot, derivesTangentFrame, instanceOrigin, standardNodeMaterialFrom } from './node-materials';
import { decalPageArray, installDecalNodes, type DecalImages, type DecalPlace } from './decal-material';
import { decalDrawOf, decalOrderOffsetOf, decalRenderOrder, decalSortOrder, installDecalDraw, removeDecalDraw, setDecalOrder, type DecalBlendMode } from './mesh-decals';
import { decodeKtx2 } from './ktx2';
import { textureHolds, type TextureHolds } from './texture-holds';
import { absentTexel, comingTexel, samplerCopy } from './sampler-texture';
import { SAMPLED_TEXTURES_KEY } from './material-textures';
import { OBJECT_FRAME_KEY } from './static-merge';
import { CHANGING_ALPHA_KEY } from './shadow-casters';
import { LOCAL_LIGHTS_KEY } from './local-lights';
import { KEEP_MATERIAL_KEY, MATERIAL_NO_SHADOW_KEY, SOURCE_MATERIAL_KEY } from './material-keys';
import { TextureArrivals, textureDresser, texturesArrivingUnder } from './material-texture-arrivals';
import { declareVertexReach } from './vertex-reach';
import { EyeNodes, type EyeList } from './view-eyes';
import { WindField, type WindFieldWind, type WindSample, type WindZoneLike } from './wind-field';
import { InteractionField } from './interaction-field';
import { RippleField } from './fluid-ripples';
import { MovingWater } from './moving-water';
import { PerGroup } from './picture-groups';
import { SubjectBend } from './subject-bend';
import { installFoliage, isFoliage } from './foliage-nodes';
import { giveStems } from './plant-stems';
import type { FluidGraphDraw } from './fluid-shader';
import { drawFluidGraph, LibraryFluids, type FluidLibrary } from './material-library-fluid';
import type { GraphFluid } from './material-graph-types';

export type { FluidLibrary };
import { paintTintedColour } from './vertex-paint-draw';
import type { N as TslNode } from './effects-tsl';
import { dropMark } from './user-marks';
import type { ResourceManager } from '@thirdlight/runtime';

export type MaterialShaderName = 'standard' | 'foliage' | 'kit' | 'unlit' | 'water' | 'trim' | 'decal';

/** The adapter's structural copy of a project material (project-model `MaterialDef`). */
export interface MaterialDefLike {
  readonly materialId: string;
  readonly name: string;
  readonly shader: MaterialShaderName;
  readonly params: Readonly<Record<string, number | boolean | string | readonly [number, number]>>;
  readonly textures: Readonly<Record<string, string>>;
  /** The exposed parameters of a graph material. */
  readonly parameters?: readonly MaterialParameterLike[];
  /** A node graph (a graph material; `shader`/`params`/`textures` are then unused). */
  readonly graph?: MaterialGraphLike;
  /** A material instance's parent (`resolveMaterialInstancesLike`). */
  readonly instanceOf?: string;
  /** An instance's values for its root graph material's parameters. */
  readonly values?: Readonly<Record<string, number | readonly number[] | string>>;
  /** A trim material's row table (an instance draws with its root's); on a layered material, a build's copy of its sheets' table. */
  readonly trim?: TrimSheet;
  /** A layered material's trim sheets, per layer (project-model `layerSheets`; an instance draws with its root's). */
  readonly layerSheets?: readonly string[];
  /** A decal material's trim sheet cell (an instance draws with its root's). */
  readonly decal?: { readonly sheet: string; readonly cell: string };
  /** A decal material's place on the build's decal pages (project-model `DecalPageRef`; builds only). */
  readonly decalPage?: DecalPageRefLike;
}

/** The adapter's structural copy of project-model `DecalPageRef`. */
export interface DecalPageRefLike {
  readonly rect: readonly [number, number, number, number];
  readonly mip: number;
  readonly albedo?: { readonly texture: string; readonly layer: number };
  readonly normal?: { readonly texture: string; readonly layer: number };
  readonly orm?: { readonly texture: string; readonly layer: number };
}

/**
 * Every material as it draws, in list order (project-model's `resolveMaterialInstances`, seen through the
 * adapter's structural shape): an instance takes its root's shader, graph and parameters, the chain's params and
 * textures (the nearer level wins) and its chain's `values` as the parameter defaults; an instance whose chain is
 * broken is left out. The runtime's manifest already holds resolved materials; `setMaterials` resolves again,
 * which leaves those unchanged.
 */
export function resolveMaterialInstancesLike(list: readonly MaterialDefLike[]): MaterialDefLike[] {
  return resolveMaterialInstances(list as unknown as Parameters<typeof resolveMaterialInstances>[0]) as unknown as MaterialDefLike[];
}

/** An object's values for public parameters, by materialId then parameter key. */
export type MaterialOverridesLike = Readonly<Record<string, Readonly<Record<string, number | readonly number[] | string>>>>;

/**
 * `mesh.userData[GRAPH_SURFACE_KEY]`: the mesh makes its own vertices (a
 * terrain's grid, `GraphSurface`): a graph material is compiled for it with
 * the surface's inputs; a material that is not a graph leaves the mesh's own.
 */
export const GRAPH_SURFACE_KEY = '__tlGraphSurface';

export { MATERIAL_NO_SHADOW_KEY };

export interface WindLike extends WindFieldWind {
  readonly direction: readonly [number, number];
  readonly strength: number;
  readonly gust: number;
  readonly gustFrequency: number;
  readonly turbulence: number;
}

export interface MaterialLibraryOptions {
  /** A texture asset's texture (the host decodes the bytes); null when unavailable. */
  loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
  /**
   * The resource manager the decoded textures are held in (each built
   * material holds the ones it draws with; a texture no material holds is
   * freed). Absent: a manager of the library's own.
   */
  resources?: ResourceManager;
  /** Something changed that needs a new frame (a texture arrived, a material was rebuilt). */
  onChange?: () => void;
  /**
   * What a graph draws a texture as while it loads, for a host whose
   * textures can take seconds to make (an array its backend assembles on
   * request): the first stand-in now (or null), better ones later through
   * `show` (never called before this returns). The library owns each
   * stand-in it is given and lets it go once the texture itself arrives;
   * one shown after that is let go at once. Absent: a loading texture
   * reads as its node's absent value (white for a colour) until it arrives.
   */
  previewTexture?: (assetId: string, show: (texture: THREE.Texture) => void) => THREE.Texture | null;
}

export interface MaterialLibrary {
  /** The project materials and the material functions graph materials call. */
  setMaterials(defs: readonly MaterialDefLike[], functions?: readonly MaterialFunctionLike[]): void;
  setWind(wind: WindLike | null): void;
  /** The wind zones of the loaded scenes now (the wind map round the view is filled again when they change). */
  setWindZones(zones: readonly WindZoneLike[]): void;
  /** The wind map's state (diagnostics). */
  windState(): ReturnType<WindField['state']>;
  /** The scene's global wind now (zones aside): what the sky's clouds drift with. */
  globalWind(): ReturnType<WindField['global']>;
  /** The wind at a ground point on the page, zones and gusts included (wind-field.ts `at`); still while the wind is held. */
  windAtPoint(x: number, z: number, seconds: number, out: Parameters<WindField['at']>[3]): void;
  /** The strongest it can be there (`most`), and a number that is another whenever it may have changed somewhere. */
  windMostAt(x: number, z: number): number;
  windRevision(): number;
  /** What presses into foliage round the camera (the field every foliage material reads; the level's interactor view runs it each frame). */
  readonly interaction: InteractionField;
  /** The same field round each group of pictures near each other: the materials read them through the first. */
  readonly interactions: PerGroup<InteractionField>;
  /** What the fluid shader draws with: its clock and wind, the tier's terms, the clock's holds, textures, and graphs in place of its look. */
  readonly fluid: FluidLibrary;
  /** The ripples on the fluids round the camera (the interaction field's movers and the splashes); its pass runs from {@link MaterialLibrary.fluidFrame}. */
  readonly ripples: RippleField;
  /**
   * The windows that read the interaction field, after its pass, for pictures seen by `cameras` (`now` seconds, its
   * clock): the ripple field's step while a fluid is drawn, and fog's presence field's while a density window holds
   * interactive fog (drifting with the wind).
   */
  fluidFrame(renderer: Parameters<RippleField['update']>[0], cameras: readonly THREE.Camera[], now: number): void;
  /** The surfaces of the water that moved since the last frame (`Runtime.takeWaterSurfaces`). */
  waterMoved(told: readonly Float32Array[], cameras: readonly THREE.Camera[], now: number): void;
  /** A splash (world x, z; strength 0–1) on whatever fluid is drawn there. */
  splash(x: number, z: number, strength: number): void;
  /**
   * The wind at a world ground point, as a node any shader or compute pass may read: `windSample(vec2(x, z))` is
   * vec4(direction x, direction z, strength with gusts, turbulence) — the global wind, the zones' map round the
   * view and the gust pattern, the same the foliage sways by.
   */
  readonly windSample: WindSample;
  /** The eyes this frame is seen from (what reads distance in every pass: foliage's wind distance). */
  setViewEyes(view: EyeList): void;
  /** The frame's pictures are seen by `cameras` (the first picture's first): the wind zones' map follows them. */
  setPictures(cameras: readonly THREE.Camera[]): void;
  /** The picture `camera` sees is drawn next: what lies round the eye (the wind's zones, what is pressed, the ripples, what cleared the fog) is read as it lies round it. */
  enter(camera: THREE.Camera): void;
  /** The scene's wetness (0–1) the Scene wetness node reads. */
  setWetness(wetness: number): void;
  /**
   * Advance the shared clock (seconds since start). `game`: the running game's own clock at the moment drawn, which the
   * fluids go by (absent: none runs, they go by the shared one). Their waves are then where the simulation has them, for
   * everything that swims or floats, and they slow down and stand still with it.
   */
  tick(seconds: number, game?: number): void;
  /**
   * Hold the wind still (an editor view without its wind preview): foliage and the wind field keep the pose of
   * the moment they were held while the rest of the clock (water, graphs' time) runs on, and foliage no longer
   * keeps a view drawing. Off by default (a game's wind always moves).
   */
  setWindHeld(held: boolean): void;
  /** Whether any applied material animates (the host keeps rendering). */
  /** Something moves with the clock (`besidesFluids`: something other than a fluid; the editor's settle signal asks that). */
  animated(besidesFluids?: boolean): boolean;
  /**
   * Use project materials on every mesh under `root`: a mesh material named
   * `n` takes `mapping[n]`, else `mapping["*"]`. Returns a function that
   * restores the file's materials and stops tracking `root`.
   * `overrides` are the object's values for its graph materials' public
   * parameters (the `materialParams` component).
   */
  apply(root: THREE.Object3D, mapping: Readonly<Record<string, string>> | null, overrides?: MaterialOverridesLike | null): () => void;
  /** Whether a texture of a material worn under `root` is still on its way (drawn now, it would draw without it: white for a colour). */
  texturesArriving?(root: THREE.Object3D): boolean;
  /** A graph material's compile problems (null: no such graph material, or not built yet). */
  graphProblems(materialId: string): readonly GraphProblem[] | null;
  /**
   * Set (a value) or clear (`undefined`) a run-time value of a
   * public parameter of `materialId` on these meshes (one object's): a
   * number, 2–4 numbers, "#rrggbb" (colour) or a texture asset id.
   */
  setRuntimeValue(meshes: readonly THREE.Object3D[], materialId: string, key: string, value: number | readonly number[] | string | undefined): void;
  /** An object's own data texture for a data parameter (`undefined`: none — the material's starting cells). */
  setRuntimeData(meshes: readonly THREE.Object3D[], materialId: string, key: string, texture: THREE.Texture | undefined): void;
  /** The compiled graph materials alive (objects with different values share one). */
  graphMaterialCount(): number;
  /**
   * Decode texture assets ahead of the materials that use them
   * (a scene about to load) and hold them until `release`; `ready` resolves
   * when each is decoded or unavailable.
   */
  preloadTextures?(textureAssetIds: Iterable<string>): { readonly ready: Promise<void>; release(): void };
  /**
   * Call `listener` with each root whose meshes were given their materials
   * again because the definitions changed (`setMaterials`); returns the
   * unsubscribe. A host that groups meshes by material regroups those.
   */
  onReassigned?(listener: (root: THREE.Object3D) => void): () => void;
  /** A trim material's row table (an instance answers with its root's; null: no such material, or not a trim material). */
  trimSheetOf?(materialId: string): TrimSheet | null;
  /** A decal material's place on the decal pages (null: no such material, or it has none). */
  decalPageOf?(materialId: string): DecalPageRefLike | null;
  /**
   * The decal material a projected decal draws with, held for `holder` (a
   * decal entity) until it names another or none (null); its images and
   * place are on it ({@link decalSourceOf}). Null: no such decal material.
   * Call again after the definitions change (the material may be rebuilt).
   */
  projectedDecal?(holder: string, materialId: string | null): THREE.Material | null;
  /** Call `listener` after the definitions change (`setMaterials`); returns the unsubscribe. */
  onDefinitions?(listener: () => void): () => void;
  dispose(): void;
}

/** Default wind when the project sets none (a light breeze). */
export const DEFAULT_WIND_LIKE: WindLike = { direction: [1, 0], strength: 0.5, gust: 0.4, gustFrequency: 0.3, turbulence: 0.3 };

/** `material.userData[DECAL_SOURCE_KEY]` on a built decal material: what a projected decal reads ({@link DecalSource}). */
const DECAL_SOURCE_KEY = '__tlDecalSource';

/** A decal material's images and their place, as they have arrived, and its parameters. */
export interface DecalSource {
  readonly images: DecalImages;
  readonly place: DecalPlace;
  readonly params: Readonly<Record<string, unknown>>;
  /**
   * Whether the material has an occlusion/roughness/metalness image. Its ORM
   * page set may hold only an emissive mask (white in R, G, B): those
   * channels are then not the decal's to set.
   */
  readonly ormImage: boolean;
}

/** The images, place and parameters of a built decal material (null: not one). */
export function decalSourceOf(m: THREE.Material | null | undefined): DecalSource | null {
  return (m?.userData?.[DECAL_SOURCE_KEY] as DecalSource | undefined) ?? null;
}

function num(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}
function vec2(v: unknown, d: [number, number]): [number, number] {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number' ? [v[0], v[1]] : d;
}

/**
 * The shared wind and clock block (TSL uniforms). In the render group, not
 * each object's: a uniform of the default (object) group is copied into
 * every drawn object's own buffer, so the clock changing each frame rewrote
 * one buffer per wind-swayed object per pass (a village-sized level: 126
 * writes a frame); in the render group it is one write per pass.
 */
function createNodeGlobals() {
  return {
    time: TSL.uniform(0).setGroup(TSL.renderGroup),
    // The clock at the frame before (graph vertex offsets' last place, for motion vectors).
    timePrevious: TSL.uniform(0).setGroup(TSL.renderGroup),
    // The fluids' clock: the running game's (what swims and floats goes by its waves), the shared one where none runs.
    fluidTime: TSL.uniform(0).setGroup(TSL.renderGroup),
    // The wind's own clock: the shared clock unless the wind is held (an editor view without wind preview).
    windTime: TSL.uniform(0).setGroup(TSL.renderGroup),
    // The wind's clock at the frame before (the sway's last place, for motion vectors).
    windTimePrevious: TSL.uniform(0).setGroup(TSL.renderGroup),
    windDir: TSL.uniform(new THREE.Vector2(1, 0)).setGroup(TSL.renderGroup),
    strength: TSL.uniform(DEFAULT_WIND_LIKE.strength).setGroup(TSL.renderGroup),
    gust: TSL.uniform(DEFAULT_WIND_LIKE.gust).setGroup(TSL.renderGroup),
    gustFreq: TSL.uniform(DEFAULT_WIND_LIKE.gustFrequency).setGroup(TSL.renderGroup),
    turb: TSL.uniform(DEFAULT_WIND_LIKE.turbulence).setGroup(TSL.renderGroup),
    wetness: TSL.uniform(0).setGroup(TSL.renderGroup),
    // The view's eyes, the same in every pass (a shadow map's shapes then match the view's: wind only near one).
    eyes: new EyeNodes().shared(),
  };
}

/** What follows the frame's pictures: their eyes, the wind (its zones, the global wind), and the fields round each eye, over the library's shared uniforms. */
function viewMethods(nodeGlobals: ReturnType<typeof createNodeGlobals>, windField: WindField, interactions: PerGroup<InteractionField>, fluids: LibraryFluids): Pick<MaterialLibrary, 'interaction' | 'interactions' | 'ripples' | 'fluidFrame' | 'waterMoved' | 'splash' | 'enter' | 'setViewEyes' | 'setPictures' | 'setWindZones' | 'windState' | 'globalWind' | 'windAtPoint' | 'windMostAt' | 'windRevision' | 'setWind' | 'windSample'> {
  return {
    interaction: interactions.first,
    interactions,
    ripples: fluids.ripples,
    fluidFrame: (renderer, cameras, now) => fluids.fluidFrame(renderer, cameras, now),
    waterMoved: (told, cameras, now) => fluids.waterMoved(told, cameras, now),
    splash: (x, z, strength) => fluids.splash(x, z, strength),
    enter(camera) {
      windField.enter(camera);
      interactions.first.show(interactions.of(camera));
      fluids.enter(camera);
    },
    setViewEyes(view) {
      nodeGlobals.eyes.set(view);
    },
    setPictures(cameras) {
      windField.follow(cameras);
    },
    setWindZones(zones) {
      windField.setZones(zones);
    },
    windState() {
      return windField.state();
    },
    globalWind() {
      return windField.global();
    },
    windAtPoint(x, z, seconds, out) {
      windField.at(x, z, seconds, out);
    },
    windMostAt: (x, z) => windField.most(x, z),
    windRevision: () => windField.revision,
    windSample: windField.sample,
    setWind(wind) {
      windField.setGlobal(wind);
      const w = wind ?? DEFAULT_WIND_LIKE;
      (nodeGlobals.windDir.value as THREE.Vector2).set(w.direction[0], w.direction[1]);
      nodeGlobals.strength.value = w.strength;
      nodeGlobals.gust.value = w.gust;
      nodeGlobals.gustFreq.value = w.gustFrequency;
      nodeGlobals.turb.value = w.turbulence;
    },
  };
}

/** A loaded texture's copy in its role: its colour space, repeat wrapping, the material's tiling on the first UV set. */
function preparedCopy(t: THREE.Texture, colour: boolean, [rx, ry]: [number, number], [ox, oy]: [number, number], channel: number): THREE.Texture {
  const c = t.clone();
  c.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  c.wrapS = THREE.RepeatWrapping;
  c.wrapT = THREE.RepeatWrapping;
  c.flipY = false;
  c.channel = channel;
  if (channel === 0) {
    c.repeat.set(rx, ry);
    c.offset.set(ox, oy);
  }
  c.needsUpdate = true;
  return c;
}

/**
 * Glow is a material's own, never the file's: a file's emissive colour kept without the emission map that
 * masks it (or with a map the new textures no longer match) lights the whole surface. A material that sets
 * no emissive colour, intensity or emission map draws none.
 */
function clearFileGlow(m: THREE.MeshStandardMaterial, def: MaterialDefLike): void {
  if (typeof def.params['emissive'] === 'string' || def.params['emissiveIntensity'] !== undefined || def.textures['emissiveMap'] !== undefined) return;
  m.emissive.set(0x000000);
  m.emissiveIntensity = 1;
  m.emissiveMap = null;
}

/** The x scale of a texture's UV transform (a shift added before the transform lands after it once divided by this). */
function uvScaleX(t: THREE.Texture): number {
  if (t.matrixAutoUpdate) t.updateMatrix();
  const a = t.matrix.elements[0] ?? 1;
  return Math.abs(a) > 1e-6 ? a : 1;
}

/** The shared clock, the wind's own clock (held still on request) and the wetness, over the shared uniforms. */
function clockMethods(nodeGlobals: ReturnType<typeof createNodeGlobals>, windField: WindField, changed: () => void): { held: () => boolean; methods: Pick<MaterialLibrary, 'tick' | 'setWindHeld' | 'setWetness'> } {
  let held = false;
  return {
    held: () => held,
    methods: {
      tick(seconds, game = seconds) {
        nodeGlobals.timePrevious.value = nodeGlobals.time.value;
        nodeGlobals.time.value = seconds;
        nodeGlobals.fluidTime.value = game;
        nodeGlobals.windTimePrevious.value = nodeGlobals.windTime.value;
        if (held) return;
        nodeGlobals.windTime.value = seconds;
        windField.tick(seconds, game);
      },
      setWindHeld(on) {
        if (held === on) return;
        held = on;
        // Held still: no sway motion from the next frame on (ticks may stop while held).
        nodeGlobals.windTimePrevious.value = nodeGlobals.windTime.value;
        changed();
      },
      setWetness(wetness) {
        nodeGlobals.wetness.value = Math.max(0, Math.min(1, Number.isFinite(wetness) ? wetness : 0));
      },
    },
  };
}

/** The marks other systems read off a graph material, from its compile. */
function markGraphMaterial(m: THREE.Material, c: CompiledMaterialGraph, sampled: readonly THREE.Texture[]): void {
  const mark = (key: string, value: unknown): void => {
    if (value === undefined) delete m.userData[key];
    else m.userData[key] = value;
  };
  m.userData[SAMPLED_TEXTURES_KEY] = sampled;
  // A graph that reads the object's own frame draws wrong merged into world space.
  mark(OBJECT_FRAME_KEY, c.objectFrame ? true : undefined);
  mark(OWN_DRAW_KEY, c.ownDraw ? true : undefined);
  mark(CELL_UV_KEY, c.cellUv ? true : undefined);
  mark(TRIM_STRIPS_KEY, c.trimStrips ?? undefined);
  // A clock-driven graph with an alpha (opacity or clip) cuts its shadow differently every frame: never cached.
  const sl = c.slots;
  mark(CHANGING_ALPHA_KEY, c.animated && (sl.opacity !== null || sl.alphaTest !== null || sl.litOpacity !== null || sl.litAlphaTest !== null) ? true : undefined);
}

/** The graph's "casts shadows" flag on a mesh that wears it (the object's own flag is kept to restore). */
function wearNoShadow(mesh: THREE.Mesh, noShadow: boolean): void {
  const data = mesh.userData;
  if (noShadow && data[MATERIAL_NO_SHADOW_KEY] === undefined) {
    data[MATERIAL_NO_SHADOW_KEY] = mesh.castShadow;
    mesh.castShadow = false;
  } else if (!noShadow && data[MATERIAL_NO_SHADOW_KEY] !== undefined) {
    mesh.castShadow = data[MATERIAL_NO_SHADOW_KEY] === true;
    dropMark(data, MATERIAL_NO_SHADOW_KEY);
  }
}

export function createMaterialLibrary(options: MaterialLibraryOptions): MaterialLibrary {
  const nodeGlobals = createNodeGlobals();
  /** The decoded textures, held per built material (and by the compiled graphs, the preloads, the wind's pattern). */
  const holds: TextureHolds = textureHolds(options.resources, options.loadTexture);
  /** What presses into foliage round the camera. */
  const interaction = new InteractionField(new SubjectBend());
  const interactions = new PerGroup(interaction, () => new InteractionField(), (field) => field.dispose());
  /** The wind every foliage vertex and graph wind node reads (the global wind, the zones' map, the gust pattern). */
  const windField = new WindField(nodeGlobals.windTime, (id) => holds.get(id, 'wind'), () => holds.releaseHolder('wind'), () => options.onChange?.());
  const clock = clockMethods(nodeGlobals, windField, () => options.onChange?.());
  let defs = new Map<string, MaterialDefLike>();
  /** Textures some material reads with A as a height (a trim sheet among them draws its decal cells opaque). */
  let heightTextures: ReadonlySet<string> = new Set();
  const reassigned = new Set<(root: THREE.Object3D) => void>();
  /** Listeners told when the definitions change (generated architecture re-reads its sheets). */
  const definitionListeners = new Set<() => void>();
  /** Built materials by `${materialId}|${source uuid or "none"}`. */
  const built = new Map<string, { material: THREE.Material; defKey: string; animated: boolean; water: boolean }>();
  /**
   * Meshes wearing each built material (by key) and the keys each
   * mesh wears — a built material and its texture copies are released with
   * its last mesh. A source material that is recreated (a shared box material
   * freed with its last box and made again, a model reloaded) has a new uuid,
   * so without this every spawn or scene load left a built material behind.
   */
  const builtRefs = new Map<string, number>();
  const heldKeys = new WeakMap<THREE.Object3D, readonly string[]>();
  /** The prepared textures each built material draws with (keys of `shared`, released with it). */
  const ownTextures = new WeakMap<THREE.Material, string[]>();
  /**
   * Prepared copies of decoded textures, one per (texture, colour space,
   * wrap, tiling, offset, UV channel), shared by every built material that
   * asks for the same: a material is built per model file (the file's
   * material is its base), and WebGPU keeps one GPU texture per texture
   * object, so a copy per built material held one GPU copy per model file.
   */
  const shared = new Map<string, { texture: THREE.Texture; refs: number }>();
  /** Built materials already released (a texture arriving later is not put on them). */
  const retired = new WeakSet<THREE.Material>();
  /** The shared copy for `key` (made by `make` the first time), held by built material `m`. */
  const sharedTexture = (m: THREE.Material, key: string, make: () => THREE.Texture): THREE.Texture => {
    let entry = shared.get(key);
    if (entry === undefined) shared.set(key, (entry = { texture: make(), refs: 0 }));
    entry.refs += 1;
    const list = ownTextures.get(m);
    if (list === undefined) ownTextures.set(m, [key]);
    else list.push(key);
    return entry.texture;
  };
  const releaseShared = (key: string): void => {
    const entry = shared.get(key);
    if (entry === undefined) return;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    shared.delete(key);
    entry.texture.dispose();
  };
  const disposeBuilt = (m: THREE.Material): void => {
    retired.add(m);
    fluids.forget(m);
    m.dispose();
    for (const key of ownTextures.get(m) ?? []) releaseShared(key);
    ownTextures.delete(m);
    // The decoded textures it drew with are no longer held by it.
    const holder = textureHolders.get(m);
    if (holder !== undefined) holds.releaseHolder(holder);
    textureHolders.delete(m);
  };
  const releaseKey = (key: string): void => {
    const n = (builtRefs.get(key) ?? 0) - 1;
    if (n > 0) {
      builtRefs.set(key, n);
      return;
    }
    builtRefs.delete(key);
    const b = built.get(key);
    if (b === undefined) return;
    built.delete(key);
    if (b.animated) animatedCount = Math.max(0, animatedCount - 1);
    disposeBuilt(b.material);
  };
  let holderSerial = 0;
  const textureHolders = new WeakMap<THREE.Material, string>();
  const holderOf = (m: THREE.Material): string => {
    let h = textureHolders.get(m);
    if (h === undefined) {
      holderSerial += 1;
      textureHolders.set(m, (h = `material:${holderSerial}`));
    }
    return h;
  };
  /**
   * A compiled graph holds the textures it samples (`graph:<digest>`) while a
   * mesh wears it; a texture's first load is held by `graph-load` until the
   * graphs sampling it took their own holds.
   */
  const graphHolder = (digest: string): string => `graph:${digest}`;
  const GRAPH_LOAD_HOLDER = 'graph-load';
  const applied = new Map<THREE.Object3D, { mapping: Readonly<Record<string, string>> | null; overrides: MaterialOverridesLike | null }>();
  let functions = new Map<string, MaterialFunctionLike>();
  let animatedCount = 0;
  let disposed = false;
  /** Node materials whose nodes depend on textures that arrive later (rebuilt on arrival). */
  const nodeRefresh = new WeakMap<THREE.Material, () => void>();
  const refreshNodes = (m: THREE.Material): void => void nodeRefresh.get(m)?.();
  /** The fluid shader's side: its clock and the waves' wind, the tier, the clock's holds, the graphs fluid draws hold. */
  const fluids = new LibraryFluids({ time: nodeGlobals.fluidTime, wind: windField.waveSample, ripples: new RippleField(interaction), moving: new MovingWater(), interactions, windNow: () => windField.global() }, (id, holder) => texture(id, holder), (holder) => holds.releaseHolder(holder), () => options.onChange?.());

  /** What a built material depends on: its definition, and a decal's trim sheet (its cell and textures are read from there). */
  const defKeyOf = (d: MaterialDefLike): string => {
    const sheet = d.shader === 'decal' && d.decal !== undefined && d.decalPage === undefined ? defs.get(d.decal.sheet) : undefined;
    return sheet === undefined ? JSON.stringify(d) : JSON.stringify([d, sheet.trim ?? null, sheet.textures]);
  };

  /** Textures on their way to each built material (a draw kept for good, an impostor's bake, waits for them). */
  const arrivals = new TextureArrivals();
  /** A decoded texture, held for the material that draws with it. */
  const texture = (assetId: string, holder: THREE.Material | string): Promise<THREE.Texture | null> =>
    typeof holder === 'string' ? holds.get(assetId, holder) : arrivals.track(holder, holds.get(assetId, holderOf(holder)));
  const dress = textureDresser({ now: (id, m) => holds.now(id, holderOf(m)), coming: texture, gone: (m) => disposed || retired.has(m) });
  /** A built material whose texture came late: its nodes and its program are made again with it. */
  const cameLate = (m: THREE.Material) => (): void => {
    refreshNodes(m);
    m.needsUpdate = true;
    options.onChange?.();
  };
  /** Each graph material's compile, by the material its meshes wear (its textures still on their way are its `pending`). */
  const graphOfMaterial = new WeakMap<THREE.Material, GraphEntry>();

  /** A (loaded) texture in its role — colour space, wrapping, the material's tiling — shared by every built material asking for the same, held by `m`. */
  const prepared = (m: THREE.Material, t: THREE.Texture, colour: boolean, def: MaterialDefLike, channel = 0): THREE.Texture => {
    const [rx, ry] = vec2(def.params['tiling'], [1, 1]);
    const [ox, oy] = vec2(def.params['offset'], [0, 0]);
    const key = `${t.uuid}|${colour ? 'srgb' : 'linear'}|repeat|${channel}|${channel === 0 ? `${rx},${ry},${ox},${oy}` : ''}`;
    return sharedTexture(m, key, () => preparedCopy(t, colour, [rx, ry], [ox, oy], channel));
  };

  /** `derived`: the meshes it goes on have no tangents (their frame comes from the texture coordinates). */
  const build = (def: MaterialDefLike, source: THREE.Material | null, derived: boolean): THREE.Material => {
    const p = def.params;
    if (def.shader === 'decal') return buildDecal(def, source, derived);
    if (def.shader === 'unlit') {
      const src = source as THREE.MeshStandardMaterial | null;
      const colour = { color: new THREE.Color(typeof p['color'] === 'string' ? p['color'] : '#ffffff') };
      const m = new MeshBasicNodeMaterial(colour) as unknown as THREE.MeshBasicMaterial;
      if (src?.map) m.map = src.map;
      m.vertexColors = p['vertexTint'] === true;
      applyAlpha(m, p);
      m.side = p['doubleSided'] === true ? THREE.DoubleSide : THREE.FrontSide;
      m.name = def.name;
      loadSlot(def, m, 'map', 'map', true);
      return m;
    }
    const m = standardNodeMaterialFrom(source instanceof THREE.MeshStandardMaterial ? source : null) as unknown as THREE.MeshStandardMaterial;
    m.name = def.name;
    m.vertexColors = false; // COLOR_0 is data for every project material
    if (typeof p['color'] === 'string') m.color.set(p['color']);
    if (p['roughness'] !== undefined) m.roughness = num(p['roughness'], m.roughness);
    if (p['metalness'] !== undefined) m.metalness = num(p['metalness'], m.metalness);
    clearFileGlow(m, def);
    if (typeof p['emissive'] === 'string') m.emissive.set(p['emissive']);
    if (p['emissiveIntensity'] !== undefined) m.emissiveIntensity = num(p['emissiveIntensity'], m.emissiveIntensity);
    if (p['aoIntensity'] !== undefined) m.aoMapIntensity = num(p['aoIntensity'], 1);
    // How local lights reach the surfaces wearing it, unless the object says (local-lights.ts).
    const localLights = localLightModeOf(p['localLights']);
    if (localLights !== undefined) m.userData[LOCAL_LIGHTS_KEY] = localLights;
    // The green of a normal map turned around where the frame is derived from the texture coordinates
    // (normalGreenSign; what three's glTF loader does to its own materials, kept for a model's). A file's
    // own scale is read from x, which the loader never turns around: a glTF normalTexture.scale below 0
    // (a deliberately inverted map) keeps its sign on both axes.
    const scale = p['normalScale'] !== undefined ? num(p['normalScale'], 1) : m.normalScale.x;
    m.normalScale.set(scale, (derived ? -1 : 1) * scale);
    if (p['doubleSided'] !== undefined || def.shader === 'foliage') m.side = p['doubleSided'] === false ? THREE.FrontSide : p['doubleSided'] === true || def.shader === 'foliage' ? THREE.DoubleSide : m.side;
    // A model file's `*_decal` material under a project material that is not a decal: the file's decal drawing goes.
    if (decalDrawOf(source) !== null) {
      removeDecalDraw(m);
      m.transparent = false;
    }
    applyAlpha(m, p);
    // The file's textures take the material's tiling too (clones: the file's stay as they are).
    if (p['tiling'] !== undefined || p['offset'] !== undefined) {
      for (const slot of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap'] as const) {
        const t = m[slot];
        if (t !== null && t.channel === 0) m[slot] = prepared(m, t, slot === 'map' || slot === 'emissiveMap', def, 0);
      }
    }
    loadSlot(def, m, 'map', 'map', true);
    loadSlot(def, m, 'normalMap', 'normalMap', false);
    loadSlot(def, m, 'emissiveMap', 'emissiveMap', true);
    if (def.textures['ormMap'] !== undefined) {
      const put = (t: THREE.Texture): void => {
        const orm = prepared(m, t, false, def, 0);
        [m.roughnessMap, m.metalnessMap, m.aoMap] = [orm, orm, orm];
      };
      dress(m, def.textures['ormMap'], put, cameLate(m), m.roughnessMap === null && m.metalnessMap === null && m.aoMap === null ? comingTexel('ormMap') : null);
    }
    if (def.shader === 'foliage') installFoliageNodes(m, p);
    else if (def.shader === 'kit') installKitNodes(m, def);
    else if (def.shader === 'water') installFluidNodes(m, def);
    else if (p['paintTint'] === true) {
      // Vertex paint tints the albedo: RGB the tint, A how much (unpainted: none); unpainted meshes build the plain colour.
      (m as unknown as MeshStandardNodeMaterial).colorNode = paintTintedColour() as MeshStandardNodeMaterial['colorNode'];
    }
    return m;
  };

  /**
   * A decal material (`decal-material.ts`, drawn as `mesh-decals.ts` says): its images from the build's
   * decal pages, else its trim sheet's cell, its own textures, or (a model file's material it is mapped over,
   * with neither) the file's own maps. Never the file's material as a base: a decal's look is its own.
   */
  function buildDecal(def: MaterialDefLike, source: THREE.Material | null, derived: boolean): THREE.Material {
    const p = def.params;
    const blend: DecalBlendMode = p['blend'] === 'multiply' || p['blend'] === 'add' ? p['blend'] : 'blend';
    const multiply = blend === 'multiply';
    const m = (multiply ? new MeshBasicNodeMaterial() : new MeshStandardNodeMaterial()) as unknown as THREE.MeshStandardMaterial;
    m.name = def.name;
    m.color.set(typeof p['color'] === 'string' ? p['color'] : '#ffffff');
    m.opacity = num(p['opacity'], 1);
    if (!multiply) {
      m.roughness = num(p['roughness'], 1);
      m.metalness = num(p['metalness'], 0);
      m.emissive.set(typeof p['emissive'] === 'string' ? p['emissive'] : '#000000');
      m.emissiveIntensity = num(p['emissiveIntensity'], 0);
      // The green turned around where the frame comes from the texture coordinates (as for every material).
      const scale = num(p['normalScale'], 1);
      m.normalScale.set(scale, (derived ? -1 : 1) * scale);
    } else {
      // Fog over a stain would multiply the fog colour into the surface: the surface under it is fogged already.
      m.fog = false;
    }
    const images: DecalImages = { albedo: null, normal: null, orm: null, emissive: null, albedoComing: false };
    const place: DecalPlace = { rect: [0, 0, 1, 1], mip: null, size: [1, 1] };
    // The nodes are put on once the sources are known (below); an image arriving later rebuilds them.
    let refresh = (): void => undefined;
    const arrived = (): void => {
      refresh();
      m.needsUpdate = true;
      options.onChange?.();
    };
    const page = def.decalPage;
    const sheet = def.decal !== undefined ? defs.get(def.decal.sheet) : undefined;
    const cell = def.decal !== undefined && sheet?.trim !== undefined ? decalSheetCellSampling(sheet.trim, def.decal.cell) : null;
    if (page !== undefined) {
      // The build's pages: the place is the page's, each set's layer of its array.
      place.rect = page.rect;
      place.mip = page.mip;
      images.albedoComing = page.albedo !== undefined;
      for (const set of ['albedo', 'normal', 'orm'] as const) {
        const ref = page[set];
        if (ref === undefined) continue;
        const put = (t: THREE.Texture): void => {
          const a = decalPageArray(t);
          const side = (a.image as { width?: number } | null)?.width ?? 1;
          place.size = [side, side];
          images[set] = { texture: a, layer: ref.layer };
        };
        dress(m, ref.texture, put, arrived);
      }
    } else if (sheet !== undefined && cell !== null) {
      // The sheet itself, read inside the cell and its gutter.
      place.rect = cell.rect;
      place.mip = cell.mip;
      place.size = sheet.trim!.size;
      images.albedoComing = sheet.textures['map'] !== undefined;
      // A sheet a layered surface reads as a layer keeps its height in A, not an opacity: its cells draw opaque, as on the build's pages.
      images.opaqueAlbedo = sheet.textures['map'] !== undefined && heightTextures.has(sheet.textures['map']);
      for (const [slot, set] of [['map', 'albedo'], ['normalMap', 'normal'], ['ormMap', 'orm']] as const) {
        const id = sheet.textures[slot];
        if (id === undefined) continue;
        dress(m, id, (t) => void (images[set] = { texture: decalTexture(m, t, slot === 'map'), layer: null }), arrived);
      }
    } else if (def.decal === undefined && Object.keys(def.textures).length > 0) {
      images.albedoComing = def.textures['map'] !== undefined;
      for (const [slot, set] of [['map', 'albedo'], ['normalMap', 'normal'], ['ormMap', 'orm'], ['emissiveMap', 'emissive']] as const) {
        const id = def.textures[slot];
        if (id === undefined) continue;
        dress(m, id, (t) => void (images[set] = { texture: decalTexture(m, t, slot === 'map' || slot === 'emissiveMap'), layer: null }), arrived);
      }
    } else if (def.decal === undefined && source instanceof THREE.MeshStandardMaterial) {
      // A model file's decal geometry mapped to a decal material without images: the file's own.
      if (source.map !== null) images.albedo = { texture: decalTexture(m, source.map, true), layer: null };
      if (source.normalMap !== null) images.normal = { texture: decalTexture(m, source.normalMap, false), layer: null };
      if (source.emissiveMap !== null) images.emissive = { texture: decalTexture(m, source.emissiveMap, true), layer: null };
    }
    refresh = installDecalNodes(m, p, images, place, multiply);
    installDecalDraw(m, { blend, sortOrder: decalSortOrder(p['sortOrder']) });
    // Projected decals read the same images and place (decal-projectors.ts): filled in as they arrive.
    const ormImage = def.decal !== undefined ? sheet?.textures['ormMap'] !== undefined : def.textures['ormMap'] !== undefined;
    m.userData[DECAL_SOURCE_KEY] = { images, place, params: p, ormImage } satisfies DecalSource;
    return m;
  }

  /** A 2D texture as a decal reads it (its colour space, clamped at its edges), shared and held like every prepared copy. */
  const decalTexture = (m: THREE.Material, t: THREE.Texture, colour: boolean): THREE.Texture =>
    sharedTexture(m, `${t.uuid}|${colour ? 'srgb' : 'linear'}|decal`, () => {
      const c = t.clone();
      c.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      c.wrapS = THREE.ClampToEdgeWrapping;
      c.wrapT = THREE.ClampToEdgeWrapping;
      c.flipY = false;
      c.channel = 0;
      c.repeat.set(1, 1);
      c.offset.set(0, 0);
      c.needsUpdate = true;
      return c;
    });

  /** The project material's alpha on the built one (the rule a prop stamp's colour reads by too). */
  function applyAlpha(m: THREE.Material, p: MaterialDefLike['params']): void {
    const a = projectMaterialAlpha(p);
    if (a.opacity !== null) m.opacity = a.opacity;
    if (a.mode === null) return;
    m.transparent = a.mode === 'blend';
    m.alphaTest = a.alphaTest!;
  }

  function loadSlot(def: MaterialDefLike, m: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial, slot: string, key: 'map' | 'normalMap' | 'emissiveMap', colour: boolean): void {
    const id = def.textures[slot];
    if (id === undefined) return;
    const on = m as unknown as Record<string, THREE.Texture | null>;
    // (A fluid without its map draws the engine's waves.)
    dress(m, id, (t) => void (on[key] = prepared(m, t, colour, def, 0)), cameLate(m), on[key] === null && def.shader !== 'water' ? comingTexel(key) : null);
  }

  // ---- The shader types as node materials (TSL) --------------------------
  // Each mirrors its archived onBeforeCompile twin line by line (same constants,
  // same order of operations), so the picture matches the parity references.

  function installFoliageNodes(m: THREE.MeshStandardMaterial, p: MaterialDefLike['params']): void {
    animatedCount += 1;
    installFoliage(m, p, { time: nodeGlobals.windTime, timePrevious: nodeGlobals.windTimePrevious, eyes: nodeGlobals.eyes }, windField, interaction);
  }

  function installKitNodes(m: THREE.MeshStandardMaterial, def: MaterialDefLike): void {
    const p = def.params;
    const period = TSL.uniform(num(p['uvPeriod'], 4));
    const macroScale = TSL.uniform(num(p['macroNormalScale'], 1));
    let macro: THREE.Texture | null = null;
    const nm = m as unknown as MeshStandardNodeMaterial;
    // It reads the object's origin: never merged into world space with others (static batching).
    m.userData[OBJECT_FRAME_KEY] = true;
    // The object's (or instance's) world X over the period, per vertex.
    const shift = TSL.varying(TSL.modelWorldMatrix.mul(TSL.vec4(instanceOrigin(), 1)).x.div(period));
    // Colour, roughness and metalness maps sample at uv + shift, after their own transform (as the
    // archived GLSL added it to vMapUv): shift / (the transform's x scale) before it. Not the lightmap.
    nm.contextNode = TSL.context({
      getUV: (tn: { value: THREE.Texture }, builder: { material?: { lightMap?: THREE.Texture | null } }) =>
        tn.value === builder.material?.lightMap ? null : TSL.uv(tn.value.channel).add(TSL.vec2(shift.div(uvScaleX(tn.value)), 0)),
    }) as unknown as MeshStandardNodeMaterial['contextNode'];
    const refresh = (): void => {
      // AO and emission keep their own UVs (only map, normal, roughness and metalness shift).
      nm.aoNode = m.aoMap !== null ? TSL.materialAO.context({ getUV: undefined }) : null;
      nm.emissiveNode = TSL.materialEmissive.context({ getUV: undefined });
      const t = m.normalMap;
      if (t === null) {
        nm.normalNode = null;
        return;
      }
      // three builds the normal without the material's getUV context, so the
      // shifted UV is explicit here: the map's transform, then + shift.
      if (t.matrixAutoUpdate) t.updateMatrix();
      const at = TSL.uniform(t.matrix).mul(TSL.vec3(TSL.uv(t.channel), 1)).xy.add(TSL.vec2(shift, 0));
      let encoded = TSL.texture(t, at).xyz;
      if (macro !== null && m.normalMapType === THREE.TangentSpaceNormalMap) {
        // Whiteout blend of the macro normal (UV1) over the detail normal, before normalScale.
        const detail = encoded.mul(2).sub(1);
        const big = TSL.texture(macro, TSL.uv(1)).xyz.mul(2).sub(1);
        const blended = TSL.normalize(TSL.vec3(detail.xy.add(big.xy.mul(macroScale)), detail.z.mul(big.z)));
        encoded = blended.mul(0.5).add(0.5);
      }
      const n = TSL.normalMap(encoded, TSL.materialReference('normalScale', 'vec2'));
      (n as unknown as { normalMapType: THREE.NormalMapTypes }).normalMapType = m.normalMapType;
      nm.normalNode = n;
    };
    const macroId = def.textures['macroNormalMap'];
    if (macroId !== undefined) {
      const put = (t: THREE.Texture): void => {
        macro = sharedTexture(m, `${t.uuid}|macro`, () => {
          const c = t.clone();
          c.colorSpace = THREE.NoColorSpace;
          c.flipY = false;
          c.needsUpdate = true;
          return c;
        });
      };
      dress(m, macroId, put, cameLate(m), comingTexel('normalMap'));
    }
    refresh();
    nodeRefresh.set(m, refresh);
  }

  /** A `water` material as the fluid shader: its params (and normal map) read as a fluid block's. */
  function installFluidNodes(m: THREE.MeshStandardMaterial, def: MaterialDefLike): void {
    animatedCount += 1;
    // Its normal map arrives as the material's own (loadSlot): the program is made again with it.
    const refresh = fluids.meshFluid(m as unknown as MeshStandardNodeMaterial, def.params, def.textures, () => m.normalMap);
    nodeRefresh.set(m, refresh);
  }

  // ---- Graph materials ---------------------------------------------------

  interface GraphEntry {
    readonly canonical: string;
    readonly digest: string;
    readonly def: MaterialDefLike;
    readonly surface: GraphSurface | undefined;
    /** A fluid draw's terms (its `fluid` node) and what its draw keeps whatever the graph draws (absent: not a fluid's). */
    readonly fluid: { readonly inputs: GraphFluid; readonly draw: FluidGraphDraw } | undefined;
    readonly material: THREE.Material;
    compiled: CompiledMaterialGraph;
  }
  /** Compiled graph materials by digest (shared by every material and object with the same compile input). */
  const graphEntries = new Map<string, GraphEntry>();
  /** Texture assets as loaded (null: unavailable); absent = not asked yet or loading. */
  const loadedTextures = new Map<string, THREE.Texture | null>();
  /** Textures prepared for a sampler (colour space, wrapping, filter). */
  const samplerTextures = new Map<string, THREE.Texture>();
  /** Stand-ins of textures still loading (`previewTexture`), and the textures one was asked for. */
  const previews = new Map<string, THREE.Texture>();
  const previewAsked = new Set<string>();
  /** Textures drawn as their last stand-in because they could not be made (the library's own, freed with them). */
  const keptStandIns = new Set<string>();
  /** The sampler key prefix of a stand-in's copies (apart from the texture's own: ids hold no '|'). */
  const PREVIEW_KEY = 'preview|';
  const fnOf = (id: string): MaterialFunctionLike | null => functions.get(id) ?? null;
  /** A texture as a sampler reads it: a copy per colour space, wrapping and filter, made once per `key`. */
  const forSampler = (base: THREE.Texture, key: string, sampler: SamplerLike): THREE.Texture => {
    let t = samplerTextures.get(key);
    if (t === undefined) samplerTextures.set(key, (t = samplerCopy(base, sampler)));
    return t;
  };
  /** A texture's stand-in and its sampler copies taken out of use (the caller disposes them once nothing draws them). */
  const takePreview = (assetId: string): THREE.Texture[] => {
    const out: THREE.Texture[] = [];
    const p = previews.get(assetId);
    if (p !== undefined) out.push(p);
    previews.delete(assetId);
    const prefix = `${PREVIEW_KEY}${assetId}|`;
    for (const [k, t] of [...samplerTextures]) {
      if (!k.startsWith(prefix)) continue;
      out.push(t);
      samplerTextures.delete(k);
    }
    return out;
  };
  /** Recompile the graphs that drew a fallback or a stand-in while `assetId` was on its way; true when any did. */
  const recompilePending = (assetId: string): boolean => {
    let changed = false;
    for (const e of graphEntries.values()) {
      if (!e.compiled.pending.includes(assetId)) continue;
      recompile(e);
      changed = true;
    }
    return changed;
  };
  /** A better stand-in for a texture still loading: the graphs drawing the old one are compiled with it. */
  const showPreview = (assetId: string, t: THREE.Texture): void => {
    if (disposed || loadedTextures.has(assetId) || !sampled(assetId)) {
      t.dispose();
      return;
    }
    const old = takePreview(assetId);
    previews.set(assetId, t);
    const changed = recompilePending(assetId);
    for (const x of old) x.dispose();
    if (changed) options.onChange?.();
  };

  /** Whether a live compiled graph samples this texture. */
  const sampled = (assetId: string): boolean => {
    for (const e of graphEntries.values()) if (e.compiled.textures.includes(assetId)) return true;
    return false;
  };
  const samplerTexture = (assetId: string, sampler: SamplerLike): THREE.Texture | 'loading' | null => {
    if (!loadedTextures.has(assetId)) {
      // Decoded already: sampled at once (the graph compiled now holds it from here on, as below).
      const here = holds.now(assetId, GRAPH_LOAD_HOLDER);
      if (here !== undefined) {
        holds.release(assetId, GRAPH_LOAD_HOLDER);
        loadedTextures.set(assetId, here);
      }
    }
    if (!loadedTextures.has(assetId)) {
      // The stand-in is asked for first, so a host that makes both can start its work first.
      if (options.previewTexture !== undefined && !previewAsked.has(assetId)) {
        previewAsked.add(assetId);
        const first = options.previewTexture(assetId, (t) => showPreview(assetId, t));
        if (first !== null) previews.set(assetId, first);
      }
      void texture(assetId, GRAPH_LOAD_HOLDER).then((t) => {
        // The graphs that sample it hold it now (none left: it is let go and not kept).
        holds.release(assetId, GRAPH_LOAD_HOLDER);
        if (disposed || loadedTextures.has(assetId) || !sampled(assetId)) return;
        // One that could not be made is drawn as its last stand-in (better than the absent value's white).
        const kept = t === null ? (previews.get(assetId) ?? null) : null;
        if (kept !== null) {
          previews.delete(assetId);
          keptStandIns.add(assetId);
        }
        loadedTextures.set(assetId, t ?? kept);
        previewAsked.delete(assetId);
        // Recompile the graphs that drew a fallback or a stand-in while it was on its way; the stand-in goes after.
        const old = takePreview(assetId);
        const changed = recompilePending(assetId);
        for (const x of old) x.dispose();
        if (changed) options.onChange?.();
      });
      return 'loading';
    }
    const base = loadedTextures.get(assetId) ?? null;
    if (base === null) return null;
    return forSampler(base, `${assetId}|${sampler.colorSpace}|${sampler.wrap}|${sampler.filter}`, sampler);
  };
  /** The stand-in of a texture still loading, as `sampler` reads it (null: none yet). */
  const previewFor = (assetId: string, sampler: SamplerLike): THREE.Texture | null => {
    const p = previews.get(assetId);
    return p === undefined ? null : forSampler(p, `${PREVIEW_KEY}${assetId}|${sampler.colorSpace}|${sampler.wrap}|${sampler.filter}`, sampler);
  };

  /** The stand-in of last resort of a texture still loading: one texel reading `absent`. */
  const blankFor = (assetId: string, sampler: SamplerLike, absent: readonly number[]): THREE.Texture => {
    const key = `${PREVIEW_KEY}${assetId}|${sampler.colorSpace}|${sampler.wrap}|${sampler.filter}|${absent.join(',')}`;
    return samplerTextures.get(key) ?? forSampler(absentTexel(sampler, absent), key, sampler);
  };

  /** The textures each compile samples (a node graph's textures are not material properties; the texture streamer reads them). */
  const sampledBy = new WeakMap<CompiledMaterialGraph, THREE.Texture[]>();
  const banks = new GraphBanks();
  /**
   * The texture each material's texture parameter drew last (by material id
   * and parameter key): a new texture there (another slot list assembled on
   * the backend, seconds away) is drawn as the one it replaces until it
   * arrives, not as the compile's empty fallback (white).
   */
  const drawnFor = new Map<string, string>();
  /** The row table a graph material's mesh-UV layers keep inside: a trim material's own, a layered material's sheets' (null: none). */
  const rowsOf = (def: MaterialDefLike): TrimSheet | null =>
    layerSheetRows(def, (id) => {
      const sheet = defs.get(id);
      return sheet?.shader === 'trim' ? (sheet.trim ?? null) : null;
    });
  const compileEntry = (def: MaterialDefLike, digest: string, surface: GraphSurface | undefined, fluid?: GraphFluid): CompiledMaterialGraph => {
    const sampledNow: THREE.Texture[] = [];
    const paramOf = new Map<string, string>();
    for (const p of def.parameters ?? []) if (p.type === 'texture' && typeof p.default === 'string' && p.default !== '') paramOf.set(p.default, `${def.materialId}\u0000${p.key}`);
    const texture = (assetId: string, sampler: SamplerLike): THREE.Texture | 'loading' | null => {
      const t = samplerTexture(assetId, sampler);
      if (t instanceof THREE.Texture) {
        sampledNow.push(t);
        const slot = paramOf.get(assetId);
        if (slot !== undefined) drawnFor.set(slot, assetId);
      }
      return t;
    };
    // A graph of the project's own (no surface's or fluid's terms, no data grid of its own) shares its program.
    const reads = surface === undefined && fluid === undefined && def.parameters?.some((p) => p.type === 'data') !== true ? new GraphReads() : undefined;
    const standIn = (assetId: string, sampler: SamplerLike, absent: readonly number[]): { assetId: string; texture: THREE.Texture } | null => {
      // The host's stand-in for this very texture first (its layers' colours, a small encode), then the one it replaces.
      const own = previewFor(assetId, sampler);
      if (own !== null) {
        sampledNow.push(own);
        return { assetId, texture: own };
      }
      const slot = paramOf.get(assetId);
      const prev = slot === undefined ? undefined : drawnFor.get(slot);
      const t = prev === undefined || prev === assetId || !(loadedTextures.get(prev) instanceof THREE.Texture) ? null : samplerTexture(prev, sampler);
      if (prev === undefined || !(t instanceof THREE.Texture)) {
        // Nothing to show yet: its absent value, read as the texture will be, so the program built ahead is the one it
        // is drawn with after it arrives (a compile that shares no program builds its own again either way).
        return reads === undefined ? null : { assetId, texture: blankFor(assetId, sampler, absent) };
      }
      sampledNow.push(t);
      return { assetId: prev, texture: t };
    };
    const trim = rowsOf(def);
    const input = { graph: def.graph!, ...(def.parameters !== undefined ? { parameters: def.parameters } : {}), ...(trim !== null ? { trim } : {}) };
    const own = compileMaterialGraph(input, { globals: { ...nodeGlobals, windAt: (p: TslNode) => windField.sample(p) }, texture, standIn, fn: fnOf, overrideKey: digest, ...(reads !== undefined ? { reads } : {}), ...(surface !== undefined ? { surface } : {}), ...(fluid !== undefined ? { fluid } : {}) });
    const compiled = reads === undefined ? own : banks.share(own, reads, materialGraphCanonical(input, fnOf), digest);
    sampledBy.set(compiled, sampledNow);
    return compiled;
  };
  const markSampled = (e: { material: THREE.Material; compiled: CompiledMaterialGraph }): void => {
    banks.dress(e.material, e.compiled);
    markGraphMaterial(e.material, e.compiled, sampledBy.get(e.compiled) ?? []);
  };
  /** A compiled graph holds what it samples. */
  const holdGraphTextures = (e: GraphEntry): void => {
    for (const id of e.compiled.textures) void texture(id, graphHolder(e.digest));
  };
  function recompile(e: GraphEntry): void {
    const old = e.compiled;
    e.compiled = compileEntry(e.def, e.digest, e.surface, e.fluid?.inputs);
    holdGraphTextures(e);
    applyGraphNodes(e.material as unknown as MeshStandardNodeMaterial, e.compiled);
    if (e.fluid !== undefined) drawFluidGraph(e.material, e.compiled, e.fluid.draw);
    markSampled(e);
    // The previous compile's data placeholders go with it, and the textures it alone drew (a stand-in replaced).
    for (const t of old.ownedTextures) t.dispose();
    banks.release(old);
    const now = new Set(e.compiled.textures);
    for (const id of old.textures) {
      if (now.has(id)) continue;
      holds.release(id, graphHolder(e.digest));
      if (!sampled(id)) forgetTexture(id);
    }
  }
  /** A texture no compiled graph samples any more: its sampler copies go, and a later compile loads it again. */
  function forgetTexture(id: string): void {
    if (keptStandIns.delete(id)) loadedTextures.get(id)?.dispose();
    loadedTextures.delete(id);
    previewAsked.delete(id);
    for (const t of takePreview(id)) t.dispose();
    for (const [k, t] of [...samplerTextures]) {
      if (!k.startsWith(`${id}|`)) continue;
      t.dispose();
      samplerTextures.delete(k);
    }
  }
  /** A compiled graph material and what its compile made. */
  const disposeEntry = (e: GraphEntry): void => {
    e.material.dispose();
    for (const t of e.compiled.ownedTextures) t.dispose();
    banks.release(e.compiled);
  };

  /** The shared compiled material of a graph material (a texture override, or a surface, makes a variant). */
  const graphMaterial = (def: MaterialDefLike, surface?: GraphSurface, fluid?: GraphEntry['fluid']): GraphEntry => {
    const trim = rowsOf(def);
    const canonical = materialGraphCanonical({ graph: def.graph!, ...(def.parameters !== undefined ? { parameters: def.parameters } : {}), ...(trim !== null ? { trim } : {}) }, fnOf);
    const base = surface === undefined ? digestOf(canonical) : `${digestOf(canonical)}|${surface.key}`;
    const digest = fluid === undefined ? base : `${base}|${fluid.inputs.key}`;
    const have = graphEntries.get(digest);
    if (have !== undefined && have.canonical === canonical) return have;
    if (have !== undefined) disposeEntry(have);
    const compiled = compileEntry(def, digest, surface, fluid?.inputs);
    const material = buildGraphMaterial(compiled, def.name);
    const e: GraphEntry = { canonical, digest, def, surface, fluid, material, compiled };
    if (e.fluid !== undefined) drawFluidGraph(e.material, e.compiled, e.fluid.draw);
    graphEntries.set(digest, e);
    graphOfMaterial.set(material, e);
    markSampled(e);
    holdGraphTextures(e);
    return e;
  };

  /**
   * Meshes wearing each compiled graph (by digest) and the digests each mesh
   * wears: a compiled graph, its textures and its sampler copies go with its
   * last mesh (a scene unloaded, an object destroyed), as a built material does.
   */
  const graphRefs = new Map<string, number>();
  const heldDigests = new WeakMap<THREE.Object3D, readonly string[]>();
  const dropGraph = (digest: string): void => {
    graphRefs.delete(digest);
    const e = graphEntries.get(digest);
    if (e === undefined) return;
    graphEntries.delete(digest);
    disposeEntry(e);
    holds.releaseHolder(graphHolder(digest));
    // A texture no other compiled graph samples: its sampler copies go, and a later compile loads it again.
    for (const id of e.compiled.textures) if (!sampled(id)) forgetTexture(id);
  };
  const releaseDigest = (digest: string): void => {
    const n = (graphRefs.get(digest) ?? 0) - 1;
    if (n > 0) graphRefs.set(digest, n);
    else dropGraph(digest);
  };

  /** A graph material's definition with an object's texture overrides as its defaults (null: none apply). */
  const textureVariant = (def: MaterialDefLike, values: Readonly<Record<string, unknown>> | undefined): MaterialDefLike | null => {
    if (values === undefined || def.parameters === undefined) return null;
    let changed = false;
    const parameters = def.parameters.map((p) => {
      const v = values[p.key];
      if (p.type !== 'texture' || p.visibility === 'private' || typeof v !== 'string' || v === p.default) return p;
      changed = true;
      return { ...p, default: v };
    });
    return changed ? { ...def, parameters } : null;
  };

  /** The key of a built material: per source material and per tangent frame (a normal map's green differs). */
  const builtKey = (materialId: string, source: THREE.Material | null, derived: boolean): string => `${materialId}|${source?.uuid ?? 'none'}|${derived ? 'uv' : 'tangent'}`;
  const materialFor = (materialId: string, source: THREE.Material | null, derived: boolean): THREE.Material | null => {
    const def = defs.get(materialId);
    if (def === undefined) return null;
    const key = builtKey(materialId, source, derived);
    const dk = defKeyOf(def);
    const have = built.get(key);
    if (have !== undefined && have.defKey === dk) return have.material;
    if (have !== undefined) {
      if (have.animated) animatedCount = Math.max(0, animatedCount - 1);
      disposeBuilt(have.material);
    }
    const m = build(def, source, derived);
    built.set(key, { material: m, defKey: dk, animated: def.shader === 'foliage' || def.shader === 'water', water: def.shader === 'water' });
    return m;
  };

  /** The built decal material each projected decal holds (its built key). */
  const decalHolds = new Map<string, string>();

  /** Digests in use by applied meshes (the rest are dropped after a material change). */
  let usedDigests = new Set<string>();

  /** The apply each mesh was last assigned under (a run-time texture re-assigns just that mesh). */
  const meshApply = new WeakMap<THREE.Object3D, { mapping: Readonly<Record<string, string>> | null; overrides: MaterialOverridesLike | null }>();
  const assign = (root: THREE.Object3D, mapping: Readonly<Record<string, string>> | null, overrides: MaterialOverridesLike | null = null): void => {
    root.traverse((o) => assignMesh(o, mapping, overrides));
  };
  const assignMesh = (o: THREE.Object3D, mapping: Readonly<Record<string, string>> | null, overrides: MaterialOverridesLike | null): void => {
    {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData[KEEP_MATERIAL_KEY] === true) return;
      meshApply.set(mesh, { mapping, overrides });
      const data = mesh.userData as Record<string, unknown>;
      /** The run-time values scripts set on this object (texture ones choose a variant). */
      const runtime = data[RUNTIME_VALUES_KEY] as RuntimeValuesLike | undefined;
      const surface = data[GRAPH_SURFACE_KEY] as GraphSurface | undefined;
      const ids: Record<string, string> = {};
      const original = (data[SOURCE_MATERIAL_KEY] as THREE.Material | THREE.Material[] | undefined) ?? mesh.material;
      const list = Array.isArray(original) ? original : [original];
      let changed = false;
      /** This mesh's parameter values by compiled digest; whether a graph material casts no shadow. */
      const values: Record<string, Readonly<Record<string, unknown>>> = {};
      let noShadow = false;
      const keys: string[] = [];
      const digests: string[] = [];
      const next = list.map((src) => {
        const id = mapping === null ? undefined : (mapping[src.name] ?? mapping['*']);
        const def = id === undefined ? undefined : defs.get(id);
        if (def?.graph !== undefined) {
          const own = overrides?.[def.materialId];
          const live = runtime?.values[def.materialId];
          const e = graphMaterial(textureVariant(def, live !== undefined ? { ...(own ?? {}), ...live } : own) ?? def, surface);
          usedDigests.add(e.digest);
          digests.push(e.digest);
          ids[e.digest] = def.materialId;
          if (own !== undefined) values[e.digest] = own;
          if (!e.compiled.flags.castShadows) noShadow = true;
          changed = true;
          return e.material;
        }
        // A surface draws only graph materials (they read its inputs); another keeps the mesh's own.
        if (surface !== undefined) return src;
        const derived = derivesTangentFrame(mesh.geometry);
        const m = id === undefined ? null : materialFor(id, src, derived);
        if (m !== null) {
          changed = true;
          keys.push(builtKey(id!, src, derived));
        }
        return m ?? src;
      });
      // Count the new holds before releasing the old ones (a material kept stays built).
      for (const k of keys) builtRefs.set(k, (builtRefs.get(k) ?? 0) + 1);
      for (const k of heldKeys.get(mesh) ?? []) releaseKey(k);
      if (keys.length > 0) heldKeys.set(mesh, keys);
      else heldKeys.delete(mesh);
      // The same for the compiled graphs it wears.
      for (const d of digests) graphRefs.set(d, (graphRefs.get(d) ?? 0) + 1);
      for (const d of heldDigests.get(mesh) ?? []) releaseDigest(d);
      if (digests.length > 0) heldDigests.set(mesh, digests);
      else heldDigests.delete(mesh);
      if (Object.keys(values).length > 0) data[OVERRIDES_KEY] = values;
      else dropMark(data, OVERRIDES_KEY);
      if (Object.keys(ids).length > 0) data[MATERIAL_IDS_KEY] = ids;
      else dropMark(data, MATERIAL_IDS_KEY);
      // A decal casts no shadow and draws in the decal order (mesh-decals.ts).
      const order = decalRenderOrder(changed ? next : list, decalOrderOffsetOf(mesh));
      if (order !== null) noShadow = true;
      setDecalOrder(mesh, order);
      wearNoShadow(mesh, noShadow);
      if (next.some(isFoliage)) giveStems(mesh.geometry);
      if (changed) {
        data[SOURCE_MATERIAL_KEY] = original;
        mesh.material = Array.isArray(original) ? next : (next[0] as THREE.Material);
      } else if (data[SOURCE_MATERIAL_KEY] !== undefined) {
        mesh.material = original;
        dropMark(data, SOURCE_MATERIAL_KEY);
      }
    }
  };

  /** An object's run-time entry (made on first use, dropped when empty). */
  const runtimeOf = (mesh: THREE.Object3D, create: boolean): RuntimeValuesLike | undefined => {
    let rt = mesh.userData[RUNTIME_VALUES_KEY] as RuntimeValuesLike | undefined;
    if (rt === undefined && create) mesh.userData[RUNTIME_VALUES_KEY] = rt = { values: {}, data: {} };
    return rt;
  };
  const pruneRuntime = (mesh: THREE.Object3D, rt: RuntimeValuesLike): void => {
    for (const k of ['values', 'data'] as const) for (const [id, o] of Object.entries(rt[k])) if (Object.keys(o).length === 0) delete rt[k][id];
    if (Object.keys(rt.values).length === 0 && Object.keys(rt.data).length === 0) dropMark(mesh.userData, RUNTIME_VALUES_KEY);
  };

  return {
    preloadTextures(ids) {
      if (disposed) return { ready: Promise.resolve(), release: () => undefined };
      holderSerial += 1;
      const holder = `preload:${holderSerial}`;
      return { ready: Promise.all([...ids].map((id) => texture(id, holder))).then(() => undefined), release: () => holds.releaseHolder(holder) };
    },
    setMaterials(list, fns) {
      // Instances draw as their resolved material (the editor passes the project's list as is); a trim material as the layered surface it is.
      const resolved = resolveMaterialInstancesLike(list);
      heightTextures = heightAlphaTextures(resolved as never);
      defs = new Map(resolved.map((d) => [d.materialId, d.shader === 'trim' && d.graph === undefined ? (trimSurfaceMaterial(d as never) as unknown as MaterialDefLike) : d]));
      if (fns !== undefined) functions = new Map(fns.filter((f) => f.kind === 'material-function').map((f) => [f.graphId, f]));
      // Rebuild lazily: drop materials whose definition changed or vanished.
      animatedCount = 0;
      for (const [key, b] of [...built]) {
        const def = defs.get(key.split('|')[0] as string);
        if (def === undefined || defKeyOf(def) !== b.defKey) {
          disposeBuilt(b.material);
          built.delete(key);
        } else if (def.shader === 'foliage' || def.shader === 'water') animatedCount += 1;
      }
      usedDigests = new Set();
      for (const [root, a] of applied) {
        assign(root, a.mapping, a.overrides);
        for (const l of reassigned) l(root);
      }
      // Compiled graphs no applied mesh and no fluid draw uses any more (a later apply recompiles).
      for (const digest of [...graphEntries.keys()]) if (!usedDigests.has(digest) && !fluids.holdsGraph(digest)) dropGraph(digest);
      for (const l of definitionListeners) l();
      options.onChange?.();
    },
    trimSheetOf(materialId) {
      const d = defs.get(materialId);
      if (d?.shader === 'trim') return d.trim ?? null;
      return d !== undefined && d.layerSheets !== undefined ? rowsOf(d) : null;
    },
    decalPageOf(materialId) {
      const d = defs.get(materialId);
      return d?.shader === 'decal' && d.decalPage !== undefined ? d.decalPage : null;
    },
    projectedDecal(holder, materialId) {
      const prev = decalHolds.get(holder);
      const def = materialId === null ? undefined : defs.get(materialId);
      const m = def?.shader === 'decal' && !disposed ? materialFor(def.materialId, null, false) : null;
      const key = m === null ? undefined : builtKey(def!.materialId, null, false);
      if (key !== prev) {
        if (key !== undefined) {
          builtRefs.set(key, (builtRefs.get(key) ?? 0) + 1);
          decalHolds.set(holder, key);
        } else decalHolds.delete(holder);
        if (prev !== undefined) releaseKey(prev);
      }
      return m;
    },
    onDefinitions(listener) {
      definitionListeners.add(listener);
      return () => void definitionListeners.delete(listener);
    },
    onReassigned(listener) {
      reassigned.add(listener);
      return () => void reassigned.delete(listener);
    },
    fluid: fluids.library((materialId, inputs, draw) => {
      const def = defs.get(materialId);
      return disposed || def?.graph === undefined ? null : graphMaterial(def, undefined, { inputs, draw });
    }, (digest) => void (!usedDigests.has(digest) && (graphRefs.get(digest) ?? 0) <= 0 && dropGraph(digest))),
    ...viewMethods(nodeGlobals, windField, interactions, fluids),
    ...clock.methods,
    animated(besidesFluids = false) {
      // A fluid draw moves with the clock (the Scene view's held wind too).
      if (fluids.holding && !besidesFluids) return true;
      if (applied.size === 0) return false;
      // Held wind: foliage stands still, so only water (and animated graphs) keep the view drawing.
      if (clock.held() ? !besidesFluids && [...built.values()].some((b) => b.water) : animatedCount > 0) return true;
      for (const e of graphEntries.values()) if (e.compiled.animated) return true;
      return false;
    },
    texturesArriving: (root) => texturesArrivingUnder(root, (m) => arrivals.waiting(m) || (graphOfMaterial.get(m)?.compiled.pending.length ?? 0) > 0),
    apply(root, mapping, overrides = null) {
      const record = { mapping, overrides: overrides ?? null };
      applied.set(root, record);
      assign(root, mapping, record.overrides);
      return () => {
        // Only the latest apply of a root restores it (an older undo after a re-apply does nothing).
        if (applied.get(root) !== record) return;
        applied.delete(root);
        assign(root, null);
      };
    },
    setRuntimeValue(meshes, materialId, key, value) {
      const p = defs.get(materialId)?.parameters?.find((x) => x.key === key);
      if (p === undefined || p.visibility === 'private' || p.type === 'data') return;
      // A colour is kept linear (the uniform reads [r, g, b] without parsing each frame).
      const stored = value === undefined ? undefined : p.type === 'color' && typeof value === 'string' ? (() => {
        const c = new THREE.Color();
        c.set(value);
        return [c.r, c.g, c.b] as const;
      })() : value;
      for (const mesh of meshes) {
        const rt = runtimeOf(mesh, stored !== undefined);
        if (rt === undefined) continue;
        const own = (rt.values[materialId] ??= {});
        const before = own[key];
        if (stored === undefined) delete own[key];
        else own[key] = stored;
        pruneRuntime(mesh, rt);
        // A texture chooses the compiled variant (as an authored texture override does).
        if (p.type === 'texture' && before !== stored) {
          const a = meshApply.get(mesh);
          if (a !== undefined) assignMesh(mesh, a.mapping, a.overrides);
        }
      }
      options.onChange?.();
    },
    setRuntimeData(meshes, materialId, key, texture) {
      for (const mesh of meshes) {
        const rt = runtimeOf(mesh, texture !== undefined);
        if (rt === undefined) continue;
        const own = (rt.data[materialId] ??= {});
        if (texture === undefined) delete own[key];
        else own[key] = texture;
        pruneRuntime(mesh, rt);
      }
      options.onChange?.();
    },
    graphMaterialCount() {
      return graphEntries.size;
    },
    graphProblems(materialId) {
      const def = defs.get(materialId);
      if (def?.graph === undefined) return null;
      const trim = rowsOf(def);
      const canonical = materialGraphCanonical({ graph: def.graph, ...(def.parameters !== undefined ? { parameters: def.parameters } : {}), ...(trim !== null ? { trim } : {}) }, fnOf);
      return graphEntries.get(digestOf(canonical))?.compiled.problems ?? null;
    },
    dispose() {
      disposed = true;
      fluids.dispose();
      for (const field of [windField, ...interactions.all]) field.dispose();
      for (const b of built.values()) disposeBuilt(b.material);
      built.clear();
      builtRefs.clear();
      decalHolds.clear();
      for (const e of graphEntries.values()) {
        disposeEntry(e);
        holds.releaseHolder(graphHolder(e.digest));
      }
      graphEntries.clear();
      graphRefs.clear();
      // The sampler copies are the library's; the decoded textures are the resource manager's.
      for (const t of samplerTextures.values()) t.dispose();
      samplerTextures.clear();
      for (const id of keptStandIns) loadedTextures.get(id)?.dispose();
      keptStandIns.clear();
      loadedTextures.clear();
      // So are the stand-ins of textures still loading.
      for (const t of previews.values()) t.dispose();
      previews.clear();
      holds.releaseHolder(GRAPH_LOAD_HOLDER);
      if (options.resources === undefined) holds.resources.dispose();
      applied.clear();
    },
  };
}

/**
 * Decode a texture asset's verified bytes (PNG/JPEG/WebP) into a texture
 * (browser only). A KTX2 becomes a compressed texture with its
 * mip levels through the page's Basis transcoder (`setKtx2DecoderBase`), which
 * takes the bytes without a copy when they are the caller's to `give` away.
 */
export async function decodeTexture(bytes: ArrayBuffer | Uint8Array, give = false): Promise<THREE.Texture> {
  if (isKtx2(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))) {
    const t = await decodeKtx2(bytes, { give });
    t.flipY = false;
    t.needsUpdate = true;
    return t;
  }
  const blob = new Blob([bytes as BlobPart]);
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const t = new THREE.Texture(bitmap as unknown as HTMLImageElement);
  t.flipY = false;
  t.needsUpdate = true;
  return t;
}
