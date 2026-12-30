/**
 * The lights a page's voxel worlds bring to their scene: the sun heights the key light's march reads past its map, and
 * either the voxel light volume or, without it, the flat term's stand-in under a roof.
 *
 * A lit program is built for the scene's lights as they stand, so a light that joins or leaves has every lit program
 * built again. These join as soon as an object of the scene names a world, before that frame's programs are built (its
 * first chunks come seconds later, when the props around them are drawn already), and stay from one world to the next.
 */
import type * as THREE from 'three';
import { frameArbiter, residentBytes, threadProfiler } from '@thirdlight/shared';
import { levelLighting } from '@thirdlight/project-model';
import { SUN_TILE_TEXELS, VOXEL_SIZE_M, type ChunkDrawBatch, type SkyColumns } from '@thirdlight/voxel';
import { SURFACE_READ_URL_PARAM } from './adapter-surface-light';
import { gpuPassHides } from './gpu-pass-hides';
import { sceneLightingWarmDraw } from './program-warmer';
import type { RegionTextureRenderer } from './region-texture';
import { pageSearch } from './renderer-factory';
import { sceneShadowsOf, type SceneShadowLink } from './shadow-casters';
import { fineDeviceOf } from './voxel-fine-bricks';
import { VoxelIndoorTerm } from './voxel-indoor-light';
import { VoxelLightVolume, type VolumeDevice, type VoxelLightVolumeDeps } from './voxel-light-volume';
import { VolumePacing } from './voxel-light-volume-pacing';
import { volumeReadFlag } from './voxel-light-volume-layout';
import { VolumeLightSeat } from './voxel-light-volume-seat';
import { SunFieldHost, type SunFieldRenderer } from './voxel-sun-field';
import { voxelShadowsFromUrl, voxelSunFromUrl, type VoxelLightStore } from './voxel-surface-path';
import type { NearBakedLight } from './voxel-near-baked-light';
import type { VoxelWalkGpu } from './voxel-walk-gpu';
import { voxelWorldDecalsOf, type VoxelWorldDecals } from './voxel-world-decals';
import type { VoxelWorldDrawsOptions } from './voxel-world-draws';

/** Metres round the eye, along the ground: a world that draws a chunk in full detail within them is one the eye is in. */
const ROUND_EYE_M = 32;

const VOXEL_SUN_SPAN = threadProfiler.span('voxel sun heights', 'lighting');

export interface VoxelWorldLightsDeps {
  readonly opts: Pick<VoxelWorldDrawsOptions, 'scene' | 'renderer' | 'lighting' | 'shadows' | 'residency' | 'lamps' | 'warm'>;
  /** Whether world `name` is drawn; without a name, whether any is. */
  drawn(name?: string): boolean;
  /** Where the first picture is seen from (null: no camera yet), and whether world `name` draws a chunk in full detail within `metres` of there. */
  eye(): readonly number[] | null;
  drawsRound(name: string, eye: readonly number[], metres: number): boolean;
  readonly walks: ReadonlyMap<string, VoxelWalkGpu>;
  skies(): Iterable<SkyColumns>;
  readonly look: VoxelLightVolumeDeps['look'];
  readonly ground: VoxelLightVolumeDeps['ground'];
  /** The page's lighting store after the level's tier was heard. */
  store(tier: { tierOn: boolean; webgpu: boolean }): VoxelLightStore;
  /** World `name`'s baked near light. */
  nearBaked(name: string): NearBakedLight | null;
  /** The volume was made: it is given the bounce colours. */
  volumeMade(): void;
  /** The cameras of the pictures drawn beside the first. */
  further(): readonly THREE.Camera[];
  /** The picture `camera` sees is drawn next: what else of the worlds lies round the eye is read as it lies round that picture's. */
  enter(camera: THREE.Camera): void;
}

export class VoxelWorldLights {
  /** The sun heights the key light's march reads past its map (WebGPU game pages with voxel shadows; null: none). */
  sun: SunFieldHost | null = null;
  /** The voxel light volume when it is the store (made with the first world named or walked on WebGPU), and that world. */
  volume: VoxelLightVolume | null = null;
  volumeWorld: string | null = null;
  private seat: VolumeLightSeat | null = null;
  /** What an update of the volume costs on the device: the next volume starts from what this one learnt. */
  private pacing = new VolumePacing();
  /** Without the volume as the store: the flat term's stand-in under a roof (voxel-indoor-light.ts). */
  private readonly indoor = new VoxelIndoorTerm();
  private unlink: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly deps: VoxelWorldLightsDeps) {}

  /** A frame's share of both. */
  frame(): void {
    this.sunFrame();
    this.light();
  }

  /** The sun heights' share of the frame: the tier's samples, tiles composed within the lighting preparation slice, uploads. */
  private sunFrame(): void {
    const sun = this.sun;
    if (sun === null) return;
    const level = this.deps.opts.residency?.level() ?? null;
    sun.setTier(level === null ? 0 : levelLighting(level).voxelSunSteps);
    threadProfiler.begin(VOXEL_SUN_SPAN);
    const { due } = sun;
    const slice = due ? frameArbiter.grant('surfacePrepare') : 0;
    const t0 = performance.now();
    sun.frame(() => performance.now() - t0 < slice);
    if (due) frameArbiter.took('surfacePrepare', performance.now() - t0);
    threadProfiler.end(VOXEL_SUN_SPAN);
  }

  /** With the volume as the store: the volume made once a world opens on WebGPU, and its frame's share; true if a scene-wide light was added or removed. */
  private light(worldName?: string, step = true): boolean {
    const { opts } = this.deps;
    if (opts.lighting !== true) return false;
    const r = opts.renderer();
    const scene = opts.scene();
    if (r === null || scene === null) return false;
    // The level's tier decides, each frame (the level may change); a page without a level is lit as the volume's own
    // settings read it (the low tier's).
    const tier = levelLighting(opts.residency?.level() ?? { lighting: 'low' }).voxelLightVolume;
    const device = fineDeviceOf(r);
    const store = this.deps.store({ tierOn: tier.enabled, webgpu: device !== null });
    // Without the volume, rooms are darkened by the stand-in alone (direct light needs no store); once a voxel world is
    // named, since its sun field is the cover it reads.
    const indoorBefore = this.indoor.current;
    this.indoor.frame(scene, store !== 'volume' && this.sun !== null, tier.indoorShare);
    const indoorChanged = this.indoor.current !== indoorBefore;
    if (store !== 'volume') return indoorChanged;
    let seated = false;
    // Made for a world the scene named, and another came first: its bricks are that one's.
    if (worldName !== undefined && this.volume !== null && !this.drawsVolumeWorld()) this.volumeWorld = worldName;
    if (this.volume === null) {
      const world = worldName ?? [...this.deps.walks.keys()][0];
      if (world === undefined || device === null || typeof (device as { createBuffer?: unknown }).createBuffer !== 'function') return indoorChanged;
      this.volumeWorld = world;
      const before = this.seat?.light ?? null;
      this.seat ??= new VolumeLightSeat(scene, volumeReadFlag(new URLSearchParams(pageSearch()).get(SURFACE_READ_URL_PARAM)));
      this.volume = new VoxelLightVolume({ seat: this.seat, pacing: this.pacing, scene, renderer: r as unknown as RegionTextureRenderer, device: device as VolumeDevice, walk: () => this.deps.walks.get(this.volumeWorld ?? '') ?? null, level: () => opts.residency?.level() ?? null, look: this.deps.look, ground: this.deps.ground, lamps: () => opts.lamps?.() ?? null, further: () => this.deps.further(), baked: () => this.deps.nearBaked(this.volumeWorld ?? '') });
      // The grids of chunks drawn before it came are not at hand: their bricks bounce the default grey until drawn again.
      this.deps.volumeMade();
      seated = this.seat.light !== before;
    }
    if (step) this.volume.frame();
    return indoorChanged || seated;
  }

  /**
   * A world is about to show `b`. With the first chunk it draws in full detail round the eye the volume lights that
   * world, unless its own has some there too. One world may stay open while another is played in (what is in it is
   * needed again soon, or was until just now): the volume would light it to the end though nobody sees it, and the
   * other from nothing when it closes, with the colours of its chunks long gone by.
   */
  comes(b: Pick<ChunkDrawBatch, 'world' | 'edge' | 'chunks' | 'place'>): void {
    if (this.volume === null || b.world === this.volumeWorld || b.place !== undefined) return;
    const eye = this.deps.eye();
    if (eye === null) return;
    const side = b.edge * VOXEL_SIZE_M;
    const round = (chunk: number, at: number): boolean => Math.abs((chunk + 0.5) * side - at) <= ROUND_EYE_M + side / 2;
    if (!b.chunks.some((c) => (c.level ?? 0) === 0 && c.kind === 'draw' && round(c.cx, eye[0]!) && round(c.cz, eye[2]!))) return;
    if (this.volumeWorld !== null && this.deps.drawsRound(this.volumeWorld, eye, ROUND_EYE_M)) return;
    this.dropVolume();
    this.light(b.world, false);
  }

  /** The volume's world is drawn (false also while it is only named by the scene, its first chunks still to come). */
  drawsVolumeWorld(): boolean {
    return this.volumeWorld !== null && this.deps.drawn(this.volumeWorld);
  }

  /** The sun heights' host, made once a page (`?voxelSun=off` makes none: a comparison draws as before the field); true when it was made now. */
  private sunHost(scene: THREE.Scene, link: SceneShadowLink | null, edge: number): boolean {
    const webgpu = (this.deps.opts.renderer() as { backend?: { isWebGPUBackend?: boolean } } | null)?.backend?.isWebGPUBackend === true;
    if (this.sun !== null || !webgpu || link === null || edge !== SUN_TILE_TEXELS || !voxelSunFromUrl(pageSearch())) return false;
    this.sun = new SunFieldHost(scene, link, edge, VOXEL_SIZE_M, () => this.deps.skies(), () => this.deps.opts.renderer() as unknown as SunFieldRenderer | null, {
      // Its march sits inside every sun-lit program: the measurement's hide skips it there.
      hide: (h) => gpuPassHides.register({ category: 'shadows', name: 'voxel sun march', present: () => (this.sun?.steps ?? 0) > 0, hide: h }),
      bytes: (page, gpu) => {
        const offs = [residentBytes.register('voxelStream', page), residentBytes.register('sunField', gpu)];
        return () => offs.forEach((off) => off());
      },
    });
    return true;
  }

  /** World `name` opens or is named: its lights in the scene, whose programs are built ahead if one joined. Returns the sun field its far nodes are told to (null: none for its chunk edge). */
  open(name: string, edge: number, scene: THREE.Scene): SunFieldHost['field'] | null {
    const link = this.deps.opts.shadows === true && voxelShadowsFromUrl(pageSearch()) ? sceneShadowsOf(scene) : null;
    const sunAdded = this.sunHost(scene, link, edge);
    const lightAdded = this.light(name, false) || sunAdded;
    if (lightAdded) this.deps.opts.warm?.(sceneLightingWarmDraw(scene, () => !this.disposed));
    return link !== null && edge === SUN_TILE_TEXELS ? (this.sun?.field ?? null) : null;
  }

  /** The lights join `scene` from now on as soon as one of its objects names a voxel world. */
  link(): void {
    const scene = this.deps.opts.scene();
    const link = scene === null ? null : voxelWorldDecalsOf(scene);
    if (link === null || this.disposed) return;
    this.unlink?.();
    const before = (): void => this.beforePrograms(link);
    const enter = (camera: THREE.Camera): void => {
      this.sun?.enter(camera);
      this.volume?.enter(camera);
      this.deps.enter(camera);
    };
    link.beforePrograms = before;
    link.enter = enter;
    this.unlink = () => {
      if (link.beforePrograms === before) link.beforePrograms = null;
      if (link.enter === enter) link.enter = null;
    };
  }

  private beforePrograms(link: VoxelWorldDecals): void {
    const { opts } = this.deps;
    const named = link.first;
    const scene = opts.scene();
    // With a world drawn, its own frame does this.
    if (opts.lighting === true && named !== null && scene !== null && opts.renderer() !== null && !this.deps.drawn()) this.open(named, SUN_TILE_TEXELS, scene);
    // An ambient light is realized with its scene's objects, often once a world is drawn already, and the volume has no
    // frame before the first picture: held before the programs are built, or they add its light to the light in the rooms
    // and are all built again once it is.
    this.seat?.hold();
    this.indoor.holdAgain();
  }

  /** World `name` closed: its far heights and its volume go; the lights stay for the next. */
  close(name: string): void {
    if (name === this.volumeWorld) this.dropVolume();
    this.sun?.field.far.removePrefixed(`${name}|`);
  }

  /**
   * The graphics device was lost: the sun heights and the volume, kept on it alone, go. The next world named or drawn
   * makes both again; the volume's light keeps its seat in the scene.
   */
  lost(): void {
    this.sun?.dispose();
    this.sun = null;
    this.dropVolume();
    this.pacing = new VolumePacing();
  }

  /** The volume is no longer the store: it goes, and its light with it. */
  unseat(): void {
    this.dropVolume();
    this.seat?.dispose();
    this.seat = null;
  }

  private dropVolume(): void {
    this.volume?.dispose();
    this.volume = null;
    this.volumeWorld = null;
  }

  dispose(): void {
    this.disposed = true;
    this.unlink?.();
    this.unlink = null;
    this.sun?.dispose();
    this.sun = null;
    this.indoor.drop();
    this.unseat();
  }
}
