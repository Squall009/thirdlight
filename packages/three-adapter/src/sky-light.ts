/**
 * The light of the sky: three's light map of it (the sky as every roughness sees it), which gives each lit surface its
 * ambient light and its reflections.
 *
 * Such a map is 42 draws, and of a sky's picture some of them read it hundreds of millions of times: made in one frame,
 * each time the sun had moved half a degree, it was a late one. Here it is made a few draws a frame (`draw-slices.ts`)
 * into a map nothing reads yet, while the scene stays lit as it was, and copied into the one that lights it once it is
 * whole. That one stays the same texture whatever sky it is of: another texture is another program for everything lit
 * (`lighting-turns.ts`), so only a light map of another size takes its place.
 *
 * A look without a light of its sky (a colour, or none) keeps the map in the programs and turns it down, and where a
 * look to come has such a sky it is in them from the start. While two skies fade into each other the one that gains is
 * made ahead: its light is there when it is the heavier one.
 *
 * With nothing on the screen (the start, a picture held for its programs), in a view without turns (an editor's) and on
 * WebGL 2 a map is made at once (`environment-sky.ts` says which it is).
 */
import * as THREE from 'three';
import { PMREMGenerator } from 'three/webgpu';
import { frameArbiter } from '@thirdlight/shared';

import { DrawSlices, type DrawingRenderer, type RunShare } from './draw-slices';
import type { SkyLike } from './environment';
import { createSkyMesh, gradientSkyMaterial } from './environment-nodes';
import { LightAbilities, NO_TURNS, type TurnsLike } from './light-abilities';
import type { PmremLike } from './own-target-draw';
import { physicalSkyParams, setSkyInputs, skyInputs, skyInputsDiffer, skyStruct } from './sky-numbers';
import { skyRotationRadians, turnEnvironment } from './sky-rotation';
import { countEnvironmentBake, lightByColour, skyLightDue } from './surface-probe-sky';

/** The width of a light map's faces where its sky is no picture (a picture's: a quarter of its width). */
const PLAIN_SIZE = 256;
/**
 * And the width of one a picture is still to come for: that of the common picture, 4,096 wide. A picture of another
 * width replaces the map, and every lit program with it.
 */
const EXPECTED_PICTURE_SIZE = 1024;
/** What one texel of three's light map reads: its sharpest level is the sky itself, its three roughest are summed over the whole sky. */
const LEVEL_READS = { sharpest: 1, between: 256, roughest: 768, roughestLevels: 3 } as const;
/** What one texel of the sky costs, in such reads: the physical sky's air and clouds, a picture's four. */
const SKY_READS = 16;
const PICTURE_READS = 4;
/** What one texel copied costs. */
const COPY_READS = 2;
/** The width of the faces of a light map's last, roughest level. */
const LAST_SIZE = 8;
/** The reads a frame makes for it: one face of a plain map's second level, about half a millisecond of an integrated GPU. */
const FRAME_READS = 128 * 128 * 256;
/** The most frames one map is spread over: past them (a large picture's) each makes more. */
const MOST_FRAMES = 60;
/** The least frames between two makings of the light of one sky whose numbers move (a blend, the time of day). */
const REMAKE_FRAMES = 30;

type Target = ReturnType<PmremLike['fromScene']>;

/** A light map and its faces' width. */
interface LightMap {
  readonly target: Target;
  readonly size: number;
}

/** A sky as its light is made from it. */
interface Light {
  readonly struct: string;
  readonly mode: 'gradient' | 'procedural' | 'texture';
  /** Its numbers (`skyInputs`; a picture's: none). */
  readonly inputs: number[];
  /** Its picture (null: it has none, or it is not loaded yet). */
  readonly picture: THREE.Texture | null;
}

/** A light on its way: `made` once its map is whole. */
interface Making {
  readonly of: Light;
  readonly into: LightMap;
  readonly reads: number;
  made: boolean;
}

/** A sky and its picture (null: it has none, or it is not loaded yet). */
export interface SkySource {
  readonly sky: SkyLike | null;
  readonly picture: THREE.Texture | null;
}

export interface SkyLightRenderer extends DrawingRenderer {
  copyTextureToTexture?(from: THREE.Texture, to: THREE.Texture, region: THREE.Box3, at: null, fromLevel: number, toLevel: number): void;
}

export interface SkyLightDeps {
  readonly renderer: SkyLightRenderer;
  readonly scene: THREE.Scene;
  /** The clouds' travel every physical sky of this renderer reads (`cloudDriftUniform`). */
  readonly drift: unknown;
  /** When the programs of what is on the screen may change (absent: a view that changes them where it draws). */
  readonly turns?: TurnsLike;
  /** The looks the game may go to as it stands. */
  readonly toCome?: () => Iterable<{ readonly sky?: SkyLike }>;
  readonly now?: () => number;
}

const givesLight = (sky: SkyLike | null | undefined): boolean => sky !== null && sky !== undefined && sky.mode !== 'color';
/** The same sky, whatever its numbers. */
const sameSky = (a: Light | null, b: Light | null): boolean => a !== null && b !== null && a.struct === b.struct && a.picture === b.picture;
/** Whether a light can be made of it now. */
const isThere = (l: Light | null): l is Light => l !== null && (l.mode !== 'texture' || l.picture !== null);
/** Whether `l`'s numbers are further from those `made` was made with than its light shows. */
const moved = (made: Light, l: Light): boolean => l.mode !== 'texture' && skyInputsDiffer(l.mode, l.inputs, made.inputs);

/** The width three makes a light map's faces of `picture` with. */
function sizeOf(picture: THREE.Texture | null): number {
  if (picture === null) return PLAIN_SIZE;
  const image = picture.image as { width: number } | readonly { width?: number; image?: { width: number } }[];
  const width = Array.isArray(image) ? (image[0]?.width ?? image[0]?.image?.width ?? 0) : (image as { width: number }).width / 4;
  return Math.max(PLAIN_SIZE, width > 0 ? THREE.MathUtils.floorPowerOfTwo(width) : 0);
}

const readsOf = (size: number, level: number): number => {
  const last = Math.log2(size / LAST_SIZE);
  return level === 0 ? LEVEL_READS.sharpest : level > last - LEVEL_READS.roughestLevels ? LEVEL_READS.roughest : LEVEL_READS.between;
};

/** All the reads a map takes. */
function wholeReads(size: number, sky: number): number {
  let n = sky * size * size;
  for (let level = 0; size >> level >= LAST_SIZE; level += 1) n += readsOf(size, level) * (size >> level) ** 2;
  return 6 * n;
}

export class SkyLight {
  /** Lights made again of a sky whose numbers moved (diagnostics). */
  remade = 0;
  private readonly slices: DrawSlices;
  private generator: PmremLike;
  private readonly turns: TurnsLike;
  private readonly abilities: LightAbilities<'sky'>;
  private readonly need = { sky: false };
  private readonly now: () => number;
  /** What a sky that is no picture is drawn from for its light: its numbers are the ones its light is made with, not those on the screen. */
  private readonly skies = new Map<Light['mode'], { readonly scene: THREE.Scene; readonly mesh: THREE.Mesh; readonly far: number }>();
  /** The map the scene is lit by, and the light it holds (null: none, it is black). */
  private map: LightMap | null = null;
  private held: Light | null = null;
  /** Whether the scene is lit by what the map holds. */
  private lit = false;
  /** One of the map's size, where the next light is made. */
  private back: LightMap | null = null;
  /** The sky that lights the scene, and the one that will if it goes on as it does. */
  private wanted: Light | null = null;
  private next: Light | null = null;
  private making: Making | null = null;
  private frames = REMAKE_FRAMES;
  /** The reads a texel of the sky costs in the light being made. */
  private skyReads = SKY_READS;
  /** How strong the wanted sky's light is, and its turn (radians); and what the scene has of the light it is lit by. */
  private readonly how = { intensity: 1, turn: 0 };
  private readonly shown = { intensity: 1, turn: 0 };
  /** The turn the draws take to a map of another size (null: all have the one there is). */
  private turning: number | null = null;

  constructor(private readonly d: SkyLightDeps) {
    this.slices = new DrawSlices(d.renderer, (target, level) => {
      const side = target.width >> level;
      return side * side * ((target.texture as { isPMREMTexture?: boolean }).isPMREMTexture === true ? readsOf(target.width, level) : this.skyReads);
    });
    this.generator = this.freshGenerator();
    this.turns = d.turns ?? NO_TURNS;
    this.abilities = new LightAbilities(['sky'], this.turns, new Set(['sky'] as const));
    this.now = d.now ?? (() => performance.now());
  }

  /** The scene is lit by `now`'s sky, and by `next`'s soon if the fade it is in goes on (null: no other one gains). */
  follow(now: SkySource, next: SkySource | null, keyLight: readonly [number, number, number] | null): void {
    this.wanted = this.lightOf(this.wanted, now, keyLight);
    this.next = next === null ? null : this.lightOf(this.next, next, keyLight);
    this.how.intensity = now.sky?.environmentIntensity ?? 1;
    this.how.turn = skyRotationRadians(now.sky);
  }

  /**
   * Before a frame is drawn, which has room for the `whole` of a light, for `some` of it, or for none (`later`).
   * Whether more frames are to come for it (a view drawn on demand draws on).
   */
  frame(now: number, room: 'whole' | 'some' | 'later'): boolean {
    this.frames += 1;
    const whole = room === 'whole';
    this.arm(now);
    // Before anything is under way: three keeps one set of the images it works with, for the size asked for last.
    if (!whole && this.abilities.asked.sky) this.map ??= this.black();
    this.begin(whole, false);
    if (this.making !== null && room !== 'later') this.goOn(this.making, whole);
    this.show();
    const { making } = this;
    return (making !== null && (!making.made || this.lands(making))) || this.abilities.coming || this.turning !== null || this.behind;
  }

  /** The next picture waits for its programs: its light is there with it. */
  settle(now: number): void {
    this.arm(now);
    this.begin(true, true);
    if (this.making !== null) this.goOn(this.making, true);
    this.show();
  }

  dispose(): void {
    this.drop();
    this.free();
    this.generator.dispose();
    for (const s of this.skies.values()) {
      s.mesh.geometry.dispose();
      (s.mesh.material as THREE.Material).dispose();
    }
    this.skies.clear();
    const { scene } = this.d;
    scene.environment = null;
    scene.environmentIntensity = 1;
    turnEnvironment(scene, 0);
    lightByColour(scene, null);
    skyLightDue(scene, false);
  }

  /** The lit sky's numbers moved, and its light waits its turn. */
  private get behind(): boolean {
    return this.lit && isThere(this.wanted) && sameSky(this.held, this.wanted) && moved(this.held!, this.wanted);
  }

  private lightOf(was: Light | null, of: SkySource, keyLight: readonly [number, number, number] | null): Light | null {
    const { sky, picture } = of;
    if (sky === null || sky.mode === 'color') return null;
    const struct = skyStruct(sky);
    const l = was !== null && was.struct === struct && was.picture === picture ? was : { struct, mode: sky.mode, inputs: [], picture };
    skyInputs(sky, keyLight, l.inputs);
    return l;
  }

  /** The lit programs read a sky's light where a look has one, or one to come. */
  private arm(now: number): void {
    let need = this.wanted !== null || this.next !== null;
    if (!need) for (const l of this.d.toCome?.() ?? []) need ||= givesLight(l.sky);
    this.need.sky = need;
    this.abilities.follow(this.need, now);
  }

  /** What is to be made next is begun; what is being made and of no use any more is dropped. (`held`: the picture waits for it.) */
  private begin(whole: boolean, held: boolean): void {
    const { wanted } = this;
    // The map holds this sky's light, maybe with older numbers: nearer to it than none.
    if (wanted === null) this.lit = false;
    else if (sameSky(this.held, wanted)) this.lit = true;
    const other = isThere(wanted) && !sameSky(this.held, wanted) ? wanted : null;
    if (this.making !== null) {
      if (sameSky(this.making.of, wanted) || (other === null && sameSky(this.making.of, this.next))) return;
      this.drop();
    }
    const ahead = !whole && isThere(this.next) && !(sameSky(this.held, this.next) && !moved(this.held!, this.next)) ? this.next : null;
    const again = this.behind && (held || this.frames >= REMAKE_FRAMES) ? wanted : null;
    const of = other ?? ahead ?? again;
    if (of === null) return;
    if (sameSky(of, this.held)) this.remade += 1;
    this.frames = 0;
    this.skyReads = of.picture !== null ? PICTURE_READS : SKY_READS;
    const l = { ...of, inputs: [...of.inputs] };
    if (l.mode !== 'texture') setSkyInputs(this.skyOf(l).mesh, l.inputs);
    const size = sizeOf(l.picture);
    this.making = { of: l, into: this.place(l, size, whole), reads: Math.max(FRAME_READS, wholeReads(size, this.skyReads) / MOST_FRAMES), made: false };
    if (this.making.into === this.map) this.held = null;
  }

  /** Where `l`'s light is made: in the map itself while nobody sees it (or all of it at once), else beside it. */
  private place(l: Light, size: number, whole: boolean): LightMap {
    if (this.map?.size === size) {
      if (whole || !this.lit) return this.map;
      return (this.back ??= { target: this.slices.dry(() => this.make(l, null)), size });
    }
    return { target: this.slices.dry(() => this.make(l, null)), size };
  }

  /** A map nothing was drawn into: it gives no light. As large as the one that is to be made in it, as far as that is known. */
  private black(): LightMap {
    const { wanted } = this;
    let size = PLAIN_SIZE;
    if (wanted !== null) size = isThere(wanted) ? sizeOf(wanted.picture) : EXPECTED_PICTURE_SIZE;
    else for (const l of this.d.toCome?.() ?? []) if (l.sky?.mode === 'texture') size = EXPECTED_PICTURE_SIZE;
    return { target: this.slices.dry(() => this.generator.fromScene(new THREE.Scene(), 0, 0.1, 100, { size })), size };
  }

  private freshGenerator(): PmremLike {
    return new PMREMGenerator(this.slices.renderer as never) as unknown as PmremLike;
  }

  private make(l: Light, into: Target | null): Target {
    if (l.picture !== null) return (l.picture as THREE.CubeTexture).isCubeTexture === true ? this.generator.fromCubemap(l.picture as THREE.CubeTexture, into) : this.generator.fromEquirectangular(l.picture, into);
    const { scene, far } = this.skyOf(l);
    return this.generator.fromScene(scene, 0, 0.1, far, into !== null ? { renderTarget: into } : {});
  }

  private skyOf(l: Light): { readonly scene: THREE.Scene; readonly mesh: THREE.Mesh; readonly far: number } {
    let s = this.skies.get(l.mode);
    if (s === undefined) {
      const physical = l.mode === 'procedural';
      const mesh = physical ? createSkyMesh(physicalSkyParams(l.inputs), this.d.drift) : new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), gradientSkyMaterial(new THREE.Color(), new THREE.Color(), new THREE.Color()));
      const scene = new THREE.Scene();
      scene.add(mesh);
      this.skies.set(l.mode, (s = { scene, mesh, far: physical ? 10_000 : 100 }));
    }
    return s;
  }

  /** Whether `m`, made, takes its place: its sky lights the scene, or nothing of the map is seen. */
  private lands(m: Making): boolean {
    return !this.lit || sameSky(m.of, this.wanted);
  }

  private goOn(m: Making, whole: boolean): void {
    if (m.made && !this.lands(m)) return;
    const { slices } = this;
    let share: RunShare | null = null;
    const t0 = this.now();
    if (!whole) {
      const ms = slices.waits ? 0 : frameArbiter.grant('skyLight');
      if (ms <= 0) return;
      share = { cost: m.reads, goesOn: () => this.now() - t0 < ms };
    }
    try {
      if (!m.made) {
        m.made = slices.run(() => void this.make(m.of, m.into.target), share);
        if (!whole || !this.lands(m)) return;
      }
      if (this.land(m, share)) this.making = null;
    } catch (e) {
      // Not made again and again: the scene keeps the light it has. What three was in the middle of is not to be gone on with.
      this.drop();
      this.held = m.of;
      this.generator.dispose();
      this.generator = this.freshGenerator();
      throw e;
    } finally {
      if (!whole) frameArbiter.took('skyLight', this.now() - t0);
    }
  }

  /** The scene is lit by `m`, whole. Whether it is there. */
  private land(m: Making, share: RunShare | null): boolean {
    const { map } = this;
    if (map === null || map.size !== m.into.size) this.replace(m.into);
    else if (m.into !== map) {
      if (!this.slices.run(() => this.copy(m.into, map), share)) return false;
      // A picture's is large, and made once.
      if (map.size > PLAIN_SIZE) this.freeBack();
    }
    countEnvironmentBake(this.map!.target.texture);
    this.held = m.of;
    this.lit = sameSky(m.of, this.wanted);
    return true;
  }

  /** Copy a light map, the levels that light the most first. */
  private copy(from: LightMap, to: LightMap): void {
    const { renderer } = this.d;
    for (let level = Math.log2(from.size / LAST_SIZE); level >= 0; level -= 1) {
      const side = from.size >> level;
      this.slices.step(6 * side * side * COPY_READS, () => renderer.copyTextureToTexture!(from.target.texture, to.target.texture, new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(side, side, 6)), null, level, level));
    }
  }

  /** A map of another size lights the scene: every lit program is another one for it, and what is on the screen turns to it. */
  private replace(by: LightMap): void {
    const was = this.map;
    this.map = by;
    this.freeBack();
    if (was === null) return;
    if (this.lit) this.turning = this.turns.stamp;
    this.turns.retire(() => was.target.dispose());
  }

  /** The light's own numbers on the scene (uniforms). */
  private show(): void {
    const { how, shown } = this;
    const { scene } = this.d;
    const on = this.abilities.asked.sky;
    if (this.turning !== null && this.turns.over(this.turning)) this.turning = null;
    if (this.lit && sameSky(this.held, this.wanted)) {
      // Draws of both maps have one strength: the lower of the two skies' until all have the new one, so none flares up.
      if (this.turning !== null) shown.intensity = Math.min(shown.intensity, how.intensity);
      else {
        shown.intensity = how.intensity;
        shown.turn = how.turn;
      }
    }
    if (on) this.map ??= this.black();
    else if (this.map !== null && this.map.size > PLAIN_SIZE) this.free();
    const environment = on ? this.map!.target.texture : null;
    if (scene.environment !== environment) scene.environment = environment;
    // Dark until every draw has it: it would come up object by object.
    const lights = this.lit && this.abilities.shown.sky;
    scene.environmentIntensity = !on ? how.intensity : lights ? shown.intensity : 0;
    turnEnvironment(scene, lights ? shown.turn : how.turn);
    lightByColour(scene, this.wanted === null ? how.intensity : null);
    skyLightDue(scene, this.wanted !== null && !(lights && sameSky(this.held, this.wanted) && this.turning === null));
  }

  private drop(): void {
    const { making } = this;
    this.making = null;
    this.slices.restart();
    if (making !== null && making.into !== this.map && making.into !== this.back) making.into.target.dispose();
  }

  private freeBack(): void {
    this.back?.target.dispose();
    this.back = null;
  }

  /** Nothing reads the map any more. */
  private free(): void {
    this.freeBack();
    this.map?.target.dispose();
    this.map = null;
    this.held = null;
    this.lit = false;
  }
}
