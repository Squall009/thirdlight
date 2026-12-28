/**
 * The material library's side of the fluid shader (fluid-shader.ts): the
 * clock and the waves' wind every fluid draws with, the tier its
 * costly terms follow (each fluid program made again when it changes), the
 * clock kept running while a fluid draw holds it (a voxel world's liquid,
 * which no applied mesh says), the graphs a fluid draw holds in place of
 * the built-in look (kept past a material change no applied mesh uses them
 * in), and the water a mesh wears without a material of its own.
 */
import { DEFAULT_LIGHTING_TIER, LIGHTING_TIERS, LIGHTING_TIER_SETTINGS, resolveVoxelFluid, waterParamsAsFluid, type FluidTierSettings, type FogTierSettings, type LightingTier } from '@thirdlight/project-model';
import { residentBytes } from '@thirdlight/shared';
import { gpuPassHides } from './gpu-pass-hides';
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';

import type { MovingWater } from './moving-water';
import type { N } from './effects-tsl';
import { andMask } from './dither-fade';
import { applyFluidShader, fluidOrder, FluidUniforms, type FluidEnv, type FluidGraphDraw, type FluidSurface } from './fluid-shader';
import type { RippleField } from './fluid-ripples';
import { fluidUnderwaterFromUrl, Underwater } from './fluid-underwater';
import { FogMarch } from './fog-march';
import { fogInteractiveFromUrl } from './fog-presence';
import { pageSearch } from './renderer-factory';
import { recordGlow } from './material-glow';
import type { CompiledMaterialGraph, GraphFluid } from './material-graph-types';
import type { InteractionField } from './interaction-field';
import { PerGroup } from './picture-groups';

const TSL: N = TSLTyped;

/** Whether any of a fluid draw lies within `reach` metres, along x or z, of a ground point (world x, z). */
export type FluidNear = (x: number, z: number, reach: number) => boolean;

/** The material library's side of the fluid shader, for the voxel liquid draw and mesh water. */
export interface FluidLibrary {
  readonly env: FluidEnv;
  /** The tier's fluid settings the fluid programs draw at now (the lighting tier table's `fluid` row). */
  terms(): FluidTierSettings;
  /** The tiers the view draws its fluids and its fog by (each frame; another tier for the fluids makes their programs again). */
  setTier(tier: LightingTier, fog?: LightingTier): void;
  /** Called after the fluids' tier changed (a draw makes its fluid programs again); returns the unsubscribe. */
  onTier(listener: () => void): () => void;
  /**
   * A fluid draw keeps the clock running while it holds (the voxel worlds' liquid); returns the release. `near` says
   * where it draws: the ripples round the camera rest while none of it lies in their reach (left out: it may be anywhere).
   */
  hold(near?: FluidNear): () => void;
  /** A texture asset, held by `holder` until {@link release}. */
  texture(assetId: string, holder: string): Promise<THREE.Texture | null>;
  release(holder: string): void;
  /**
   * Material `materialId`'s graph compiled for a fluid draw (its `fluid` node reads `inputs`, and it draws as `draw`
   * says), held until its release; null: no such graph material.
   */
  graph(materialId: string, inputs: GraphFluid, draw: FluidGraphDraw): { readonly material: THREE.Material; release(): void } | null;
  /** The water a mesh draws with when no material is put on it (a spline's made water): the fluid's defaults, the library's own. */
  meshWater(): THREE.Material;
  /** The eye under a fluid's surface: the views that draw liquid answer it, the post stack's underwater pass and the page's sound read it. */
  readonly underwater: Underwater;
  /** Fog's march: the views that draw gas hand it their density windows, the post stack draws it at the tier's fog row. */
  readonly fogMarch: FogMarch;
}

/**
 * What a mesh of the `water` kind hands the fluid shader: no bed or shore of its own (the shore's foam reads the
 * scene's depth under it), no flow but its drift, the waves on every vertex, its texture coordinates for the detail.
 */
export function meshFluidSurface(): FluidSurface {
  return { depth: null, shore: null, flow: null, waveOn: TSL.float(1), top: TSL.smoothstep(0.3, 0.7, TSL.normalWorld.y), uv: TSL.uv() };
}

/** Makes `material`, which draws `compiled` in a fluid's place, keep what the fluid's own `draw` keeps: its order, the waves' move of its vertices (whatever the graph's offset says), the pixels that are its own and where its corners go. */
export function drawFluidGraph(material: THREE.Material, compiled: CompiledMaterialGraph, draw: FluidGraphDraw): void {
  const m = material as unknown as MeshStandardNodeMaterial;
  const { vertexOffset, keep, clip } = draw;
  m.positionNode = vertexOffset === null ? TSL.positionGeometry : TSL.positionGeometry.add(vertexOffset);
  if (keep !== null) {
    m.maskNode = compiled.slots.mask;
    andMask(m, keep);
  }
  if (clip != null) m.vertexNode = clip;
  fluidOrder(m);
}

/** A compiled graph of the library's as a fluid draw takes it (its digest, its material). */
interface FluidGraphEntry {
  readonly digest: string;
  readonly material: THREE.Material;
}

export class LibraryFluids {
  private tier: LightingTier = DEFAULT_LIGHTING_TIER;
  private fogTier: LightingTier = DEFAULT_LIGHTING_TIER;
  /** The mesh fluids' programs, made again when the tier changes. */
  private readonly refresh = new Map<THREE.Material, () => void>();
  private readonly tierListeners = new Set<() => void>();
  /** The fluid draws holding the clock, each with where it draws (null: anywhere). */
  private readonly holds = new Set<{ readonly near: FluidNear | null }>();
  /** Compiled graphs fluid draws hold (by digest, counted). */
  private readonly digests = new Map<string, number>();
  private water: { readonly material: MeshStandardNodeMaterial; readonly release: () => void } | null = null;
  /** The eye under a fluid's surface (the views' answers, the underwater pass, the listener's muffle). */
  readonly underwater: Underwater;
  /** Fog's march over the views' density windows (a post stage, as the underwater pass is). */
  readonly fogMarch: FogMarch;
  /** The ripples round each group of pictures near each other: the fluids read them through the first. */
  private readonly rippleFields: PerGroup<RippleField>;
  private readonly eye: [number, number, number] = [0, 0, 0];
  /** The ripple fields' GPU bytes counted against their row of the memory budget. */
  private readonly offBytes: () => void;
  /** The ripple pass and the underwater stage in the GPU measurement's `fluids` category. */
  private readonly offGpu: () => void;

  constructor(
    readonly env: FluidEnv & { readonly ripples: RippleField; readonly moving?: MovingWater; readonly interactions?: PerGroup<InteractionField>; readonly windNow?: () => { readonly dirX: number; readonly dirZ: number; readonly speed: number } },
    private readonly loadTexture: (assetId: string, holder: string) => Promise<THREE.Texture | null>,
    private readonly releaseTextures: (holder: string) => void,
    private readonly changed: () => void,
  ) {
    this.underwater = new Underwater(env, () => this.terms(), fluidUnderwaterFromUrl(pageSearch()));
    // The page's flag may set interactive fog on or off at every tier (`?fogInteractive=`).
    const interactive = fogInteractiveFromUrl(pageSearch());
    const fogRows = Object.fromEntries(LIGHTING_TIERS.map((t) => [t, interactive === null ? LIGHTING_TIER_SETTINGS[t].fog : { ...LIGHTING_TIER_SETTINGS[t].fog, interactive }])) as Record<LightingTier, FogTierSettings>;
    this.fogMarch = new FogMarch(() => fogRows[this.fogTier], () => this.changed(), env.interactions ?? null);
    env.ripples.resize(this.terms().rippleTexels);
    this.rippleFields = new PerGroup(env.ripples, () => env.ripples.another(), (field) => field.dispose());
    this.offBytes = residentBytes.register('fluidRipples', () => this.rippleFields.all.reduce((n, f) => n + f.bytes(), env.moving?.bytes() ?? 0));
    // Hidden with the liquid draws (voxel-world-draws.ts registers those): the ripples held still, the underwater stage at
    // rest (its body skipped, the post output's program unchanged).
    this.offGpu = gpuPassHides.register({
      category: 'fluids',
      name: 'fluid ripples and underwater stage',
      present: () => this.env.ripples.isLive() || this.underwater.included,
      hide: (h) => {
        for (const field of this.rippleFields.all) field.hidden = h;
        this.underwater.hidden = h;
        this.changed();
      },
    });
  }

  /** Some fluid draw holds the clock running. */
  get holding(): boolean {
    return this.holds.size > 0;
  }

  /** Whether a fluid may be drawn where the ripples round the eye reach: any mesh of the `water` kind counts, a draw that says where it draws is asked. */
  private near(eye: readonly [number, number, number]): boolean {
    if (this.refresh.size > 0) return true;
    for (const h of this.holds) if (h.near === null || h.near(eye[0], eye[2], this.env.ripples.reach)) return true;
    return false;
  }

  /** The ripple field the fluids read. */
  get ripples(): RippleField {
    return this.env.ripples;
  }

  /** A splash (world x, z; strength 0–1): it ripples whatever water is drawn there. */
  splash(x: number, z: number, strength: number): void {
    for (const field of this.rippleFields.all) field.splash(x, z, strength);
  }

  /** The surfaces of the water that moved since the last frame, for pictures seen by `cameras`, at `now` (seconds). */
  waterMoved(told: readonly Float32Array[], cameras: readonly THREE.Camera[], now: number): void {
    const { moving } = this.env;
    if (moving === undefined || (told.length === 0 && !moving.holds)) return;
    if (told.length > 0) moving.take(told, cameras.map((c) => [c.position.x, c.position.z] as const));
    if (moving.frame(now)) this.changed();
  }

  /**
   * After the interaction field's pass, for pictures seen by `cameras`: the ripple field's step while a fluid is drawn
   * in its reach (none there: nothing reads it, splashes on no water are let go), and fog's presence field's, which
   * runs only while a drawn density window holds interactive gas and something presses (drifting with the global wind).
   */
  fluidFrame(renderer: Parameters<RippleField['update']>[0], cameras: readonly THREE.Camera[], now: number): void {
    const { interactions } = this.env;
    this.rippleFields.follow(cameras, this.ripples.reach, 0, (field, from) => field.startFrom(renderer, from));
    this.rippleFields.each((field, group) => {
      group.middle.toArray(this.eye);
      if (!this.near(this.eye)) field.idle();
      else if (field.update(renderer, this.eye, now, interactions?.of(group.cameras[0]!))) this.changed();
    }, (field) => field.idle());
    const w = this.env.windNow?.();
    this.fogMarch.presenceFrame(renderer, cameras, now, w === undefined ? [0, 0] : [w.dirX * w.speed, w.dirZ * w.speed]);
  }

  /** The picture `camera` sees is drawn next: the fluids read the ripples round it, fog's march what was cleared there. */
  enter(camera: THREE.Camera): void {
    this.ripples.show(this.rippleFields.of(camera));
    this.fogMarch.enter(camera);
  }

  /** Whether a fluid draw holds compiled graph `digest`. */
  holdsGraph(digest: string): boolean {
    return this.digests.has(digest);
  }

  terms(): FluidTierSettings {
    return LIGHTING_TIER_SETTINGS[this.tier].fluid;
  }

  /**
   * A mesh material of the `water` kind made the fluid shader's: its params (and textures) read as a fluid block's,
   * its normal map `normalMap()`'s when that has arrived. Returns its refresh (made again when its texture arrives).
   */
  meshFluid(m: MeshStandardNodeMaterial, params: Readonly<Record<string, unknown>>, textures: Readonly<Record<string, string>>, normalMap: () => THREE.Texture | null): () => void {
    const uniforms = new FluidUniforms(resolveVoxelFluid(waterParamsAsFluid(params, textures)), recordGlow(params));
    const refresh = (): void => void applyFluidShader(m, uniforms, meshFluidSurface(), this.env, this.terms(), normalMap());
    refresh();
    this.refresh.set(m, refresh);
    return refresh;
  }

  /** A mesh fluid's material was disposed. */
  forget(m: THREE.Material): void {
    this.refresh.delete(m);
  }

  /**
   * The {@link FluidLibrary} over these: `compile` a material's graph for a fluid draw (null: none), `unused` a
   * compiled graph no fluid draw holds any more (the library drops it unless a mesh still wears it).
   */
  library(compile: (materialId: string, inputs: GraphFluid, draw: FluidGraphDraw) => FluidGraphEntry | null, unused: (digest: string) => void): FluidLibrary {
    return {
      env: this.env,
      terms: () => this.terms(),
      setTier: (tier, fog = tier) => this.setTier(tier, fog),
      onTier: (listener) => {
        this.tierListeners.add(listener);
        return () => void this.tierListeners.delete(listener);
      },
      hold: (near) => this.hold(near),
      texture: (assetId, holder) => this.loadTexture(assetId, holder),
      release: (holder) => this.releaseTextures(holder),
      graph: (materialId, inputs, draw) => {
        const e = compile(materialId, inputs, draw);
        if (e === null) return null;
        const digest = e.digest;
        this.digests.set(digest, (this.digests.get(digest) ?? 0) + 1);
        let held = true;
        return {
          material: e.material,
          release: () => {
            if (!held) return;
            held = false;
            const n = (this.digests.get(digest) ?? 1) - 1;
            if (n > 0) this.digests.set(digest, n);
            else {
              this.digests.delete(digest);
              unused(digest);
            }
          },
        };
      },
      meshWater: () => this.meshWater(),
      underwater: this.underwater,
      fogMarch: this.fogMarch,
    };
  }

  private setTier(tier: LightingTier, fog: LightingTier): void {
    if (tier === this.tier && fog === this.fogTier) return;
    const fluids = tier !== this.tier;
    this.tier = tier;
    this.fogTier = fog;
    if (fluids) {
      // The field first: the programs made again below read its new targets.
      for (const field of this.rippleFields.all) field.resize(this.terms().rippleTexels);
      for (const [m, refresh] of this.refresh) {
        refresh();
        m.needsUpdate = true;
      }
      for (const l of this.tierListeners) l();
    }
    this.changed();
  }

  private hold(near?: FluidNear): () => void {
    const hold = { near: near ?? null };
    this.holds.add(hold);
    return () => void this.holds.delete(hold);
  }

  private meshWater(): THREE.Material {
    if (this.water !== null) return this.water.material;
    const m = new MeshStandardNodeMaterial();
    m.name = 'water';
    const uniforms = new FluidUniforms();
    const refresh = (): void => void applyFluidShader(m, uniforms, meshFluidSurface(), this.env, this.terms());
    refresh();
    this.refresh.set(m, refresh);
    const release = this.hold();
    this.water = {
      material: m,
      release: () => {
        release();
        this.refresh.delete(m);
        m.dispose();
      },
    };
    return m;
  }

  dispose(): void {
    this.offBytes();
    this.offGpu();
    this.fogMarch.dispose();
    for (const field of this.rippleFields.all) field.dispose();
    this.env.moving?.dispose();
    this.water?.release();
    this.water = null;
    this.refresh.clear();
    this.tierListeners.clear();
  }
}
