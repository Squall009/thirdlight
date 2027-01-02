/**
 * The sky as it is seen, and the light it gives (`sky-light.ts`).
 *
 * One sky is the base: a colour or a picture three draws behind the scene, or a dome round the camera. The others of a
 * cross-fade are domes over it, see-through, each as strong as its weight over the weights drawn so far: the picture is
 * the weighted mix of them. The base stays the one it is for as long as it is part of the look, and a sky of the same
 * kind takes its new numbers in place.
 *
 * A dome needs a program, and a wide picture has to be made into a cube, and neither is waited for. So what was drawn
 * for a sky until now goes on being drawn until the next one can be: the domes that leave stand in for the one that
 * comes (`first-draws.ts`), a colour or a picture stays behind it. The sky was black meanwhile. Domes that left are
 * kept for the next sky of their kind, with their programs.
 */
import * as THREE from 'three';

import type { SkyLike } from './environment';
import { everyShaderWanted } from './every-shader';
import { createSkyMesh, followCamera, gradientSkyMaterial, imageSkyMaterial, setSkyImage } from './environment-nodes';
import { drawnAnew, STAND_INS_KEY } from './first-draws';
import type { TurnsLike } from './light-abilities';
import { heldDraw } from './quality-programs';
import { SkyImages } from './sky-images';
import { SkyLight, type SkyLightRenderer, type SkySource } from './sky-light';
import { physicalSkyParams, setSkyInputs, SKY_COLOR, skyInputs, skyStruct, sunDirectionOf } from './sky-numbers';
import { skyRotationRadians, turnBackground } from './sky-rotation';

/** A sky of a look and its share of it (null: no sky, the scene's own background). */
export interface SkyShare {
  readonly sky: SkyLike | null;
  readonly weight: number;
}

/** What lies below the sky in a recording of a game's shaders, so that the sky is drawn as one that fades in is. */
const BELOW: SkyLike = { mode: 'color', color: '#808080' };
/** The structure of no sky. */
const NO_SKY = 'none';
/** Where the domes over the base come among what is seen through: first, in their order. */
const FIRST_OVER = -1000;

type DomeKind = 'procedural' | 'gradient' | 'colour' | 'wide' | 'cube';

/** A dome round the camera, drawn behind everything (`over`: see-through, over the base). */
interface Dome {
  readonly kind: DomeKind;
  readonly over: boolean;
  readonly mesh: THREE.Mesh;
}

/** The domes there are: one that is not drawn any more waits for the next sky of its kind. */
class Domes {
  private readonly idle: Dome[] = [];
  private readonly all: Dome[] = [];

  constructor(
    private readonly scene: THREE.Scene,
    private readonly drift: unknown,
  ) {}

  /** One in the scene, `image` the picture it shows where it shows one. */
  take(kind: DomeKind, over: boolean, image: THREE.Texture | null): Dome {
    const i = this.idle.findIndex((d) => d.kind === kind && d.over === over);
    let dome = this.idle[i];
    if (dome !== undefined) this.idle.splice(i, 1);
    else {
      dome = { kind, over, mesh: heldDraw(this.make(kind, image)) };
      const material = dome.mesh.material as THREE.Material;
      material.transparent = over;
      this.all.push(dome);
    }
    this.scene.add(dome.mesh);
    // Its program may have gone while it was away.
    drawnAnew(dome.mesh);
    return dome;
  }

  give(dome: Dome): void {
    const { mesh } = dome;
    mesh.removeFromParent();
    delete mesh.userData[STAND_INS_KEY];
    this.idle.push(dome);
  }

  dispose(): void {
    for (const { mesh } of this.all) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.all.length = this.idle.length = 0;
  }

  private make(kind: DomeKind, image: THREE.Texture | null): THREE.Mesh {
    if (kind === 'procedural') return createSkyMesh(physicalSkyParams([1, 1, 1, 1, 0, 1, 0, 0, 0]), this.drift);
    const material =
      kind === 'gradient' ? gradientSkyMaterial(new THREE.Color(), new THREE.Color(), new THREE.Color())
      : kind === 'colour' ? imageSkyMaterial({ color: new THREE.Color() })
      : imageSkyMaterial(kind === 'wide' ? { equirect: image! } : { cube: image as THREE.CubeTexture });
    const dome = followCamera(new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 16), material));
    dome.frustumCulled = false;
    return dome;
  }
}

/** A sky of the look as it is drawn. */
interface Shown {
  readonly struct: string;
  readonly sky: SkyLike | null;
  weight: number;
}

export interface EnvironmentSkyDeps {
  readonly renderer: SkyLightRenderer & { readonly backend?: { readonly isWebGPUBackend?: boolean } };
  readonly scene: THREE.Scene;
  readonly drift: unknown;
  readonly loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
  /** A frame is to be drawn (a picture came). */
  readonly onChange?: () => void;
  readonly ahead?: { readonly turns: TurnsLike; toCome(): Iterable<{ readonly sky?: SkyLike }> };
}

export class EnvironmentSky {
  private readonly scene: THREE.Scene;
  /** The scene's own background: what is behind it without a sky. */
  private readonly own: THREE.Scene['background'];
  private readonly domes: Domes;
  private readonly images: SkyImages;
  private readonly light: SkyLight;
  private keyLight: readonly [number, number, number] | null = null;
  private look: readonly SkyShare[] = [{ sky: null, weight: 1 }];
  /** Each sky's weight in the look before, and those that gained since. */
  private weights = new Map<string, number>();
  private readonly gaining = new Set<string>();
  /** The base (`dome` null: three draws it behind the scene), and whether it was drawn (or nothing has to be, for it to be seen). */
  private base: { readonly struct: string; readonly dome: Dome | null } = { struct: NO_SKY, dome: null };
  private drawn = true;
  /** The sky three draws behind the scene: the base, or the one before it until that is drawn. */
  private behind = NO_SKY;
  /** The domes over it, by their sky. */
  private readonly over = new Map<string, Dome>();
  /** What is drawn in the base's place until it is: the domes before it, and whether the last frame had them. */
  private before: { readonly struct: string; readonly dome: Dome }[] = [];
  private stoodIn = false;
  private readonly inputs: number[] = [];
  private readonly everyShader = everyShaderWanted();

  constructor(private readonly d: EnvironmentSkyDeps) {
    this.scene = d.scene;
    this.own = d.scene.background;
    this.domes = new Domes(d.scene, d.drift);
    this.images = new SkyImages({ renderer: d.renderer, loadTexture: d.loadTexture, arrived: () => d.onChange?.(), ...(d.ahead !== undefined ? { turns: d.ahead.turns } : {}) });
    this.light = new SkyLight({ renderer: d.renderer, scene: d.scene, drift: d.drift, ...(d.ahead !== undefined ? { turns: d.ahead.turns, toCome: () => d.ahead!.toCome() } : {}) });
  }

  /** Lights made again of a sky whose numbers moved (diagnostics). */
  get remadeLights(): number {
    return this.light.remade;
  }

  /** The heaviest physical sky of the look (null: it has none). */
  get physical(): SkyLike | null {
    let most: SkyShare | null = null;
    for (const s of this.look) if (s.sky?.mode === 'procedural' && s.weight > (most?.weight ?? 0)) most = s;
    return most?.sky ?? null;
  }

  /** Toward the sun: away from the key light, or where the look's physical sky has it (null: there is none). */
  towardSun(): THREE.Vector3 | null {
    if (this.keyLight !== null) return new THREE.Vector3(...this.keyLight).negate();
    const sky = this.physical;
    return sky === null ? null : sunDirectionOf(sky, null);
  }

  setKeyLight(direction: readonly [number, number, number] | null): void {
    this.keyLight = direction;
    this.apply();
    this.lightUp();
  }

  /** The look's sky, or the skies it fades between: each change of it. */
  show(look: readonly SkyShare[]): void {
    this.look = this.everyShader && look.length === 1 && look[0]!.sky !== null ? [{ sky: BELOW, weight: 0.4 }, { sky: look[0]!.sky, weight: 0.6 }] : look;
    this.apply();
    const weights = new Map<string, number>();
    for (const { struct, weight } of this.skies()) {
      const was = this.weights.get(struct) ?? 0;
      if (weight > was) this.gaining.add(struct);
      else if (weight < was) this.gaining.delete(struct);
      weights.set(struct, weight);
    }
    for (const struct of this.gaining) if (!weights.has(struct)) this.gaining.delete(struct);
    this.weights = weights;
    this.lightUp();
  }

  /** Before a frame is drawn. Whether more of them are to come for it (a view drawn on demand draws on). */
  frame(now: number): boolean {
    // With nothing on the screen, or where nothing is made beside the frames: all of it now.
    const whole = this.d.renderer.backend?.isWebGPUBackend !== true || (this.d.ahead?.turns.over(Number.POSITIVE_INFINITY) ?? true);
    const cubes = this.images.frame(whole);
    this.follow();
    // One thing at a time: the light is made once no cube is.
    const light = this.light.frame(now, whole ? 'whole' : cubes ? 'later' : 'some');
    return cubes || light || !this.drawn;
  }

  /** The next picture waits for its programs: what there is of its sky is there with it. */
  settle(now: number): void {
    this.images.frame(true);
    this.follow();
    this.light.settle(now);
  }

  /** A frame was drawn: a new base that nothing stood in for is on the screen, and what it took the place of goes. */
  frameDrawn(): void {
    if (this.drawn) return;
    if (this.stoodIn) {
      this.stoodIn = false;
      return;
    }
    this.drawn = true;
    for (const { dome } of this.before) this.domes.give(dome);
    this.before = [];
    delete this.scene.userData[STAND_INS_KEY];
    if (this.base.dome !== null) {
      this.behind = NO_SKY;
      this.scene.background = null;
    }
    this.keepImages();
  }

  dispose(): void {
    this.over.clear();
    this.before = [];
    this.domes.dispose();
    this.light.dispose();
    this.images.dispose();
    const { scene } = this;
    scene.background = this.own;
    scene.backgroundIntensity = 1;
    turnBackground(scene, 0);
  }

  /** A picture came, or its cube is whole. */
  private follow(): void {
    if (!this.images.takeChange()) return;
    this.apply();
    this.lightUp();
  }

  /** The skies of the look, one of each structure; one whose picture cannot be loaded is none. */
  private skies(): Shown[] {
    const out: Shown[] = [];
    for (const { sky, weight } of this.look) {
      const there = sky !== null && !(sky.mode === 'texture' && this.images.of(sky).failed) ? sky : null;
      const struct = there === null ? NO_SKY : skyStruct(there);
      const same = out.find((s) => s.struct === struct);
      if (same !== undefined) same.weight += weight;
      else out.push({ struct, sky: there, weight });
    }
    return out;
  }

  private apply(): void {
    const skies = this.skies();
    let base = skies.find((s) => s.struct === this.base.struct);
    if (base === undefined) {
      base = skies.find((s) => s.sky?.mode !== 'texture' || this.images.of(s.sky).background !== null);
      if (base !== undefined) this.rebase(base);
    }
    if (base !== undefined) this.setBase(base.sky);
    let weight = base?.weight ?? 0;
    let order = FIRST_OVER;
    for (const s of skies) {
      if (s === base) continue;
      weight += s.weight;
      order += 1;
      const dome = this.domeOver(s);
      if (dome === null) continue;
      this.setDome(dome, s.sky);
      const material = dome.mesh.material as THREE.Material;
      material.opacity = weight > 0 ? s.weight / weight : 0;
      dome.mesh.visible = material.opacity > 0;
      dome.mesh.renderOrder = order;
    }
    // While nothing of the look can be drawn yet, all that was goes on being drawn.
    if (base !== undefined) {
      for (const [struct, dome] of this.over) {
        if (skies.some((s) => s.struct === struct)) continue;
        this.over.delete(struct);
        this.domes.give(dome);
      }
    }
    this.keepImages();
  }

  /** Another sky is the base: until it can be drawn, what was drawn is drawn in its place. */
  private rebase(s: Shown): void {
    const { base, scene } = this;
    let shown = this.before;
    if (base.dome !== null) {
      if (this.drawn) shown = [{ struct: base.struct, dome: base.dome }];
      else this.domes.give(base.dome);
    }
    shown.push(...[...this.over].map(([struct, dome]) => ({ struct, dome })));
    this.over.clear();
    for (const b of shown) b.dome.mesh.removeFromParent();
    this.before = shown;
    this.stoodIn = false;
    const standIns = (): THREE.Mesh[] => {
      this.stoodIn = true;
      return this.before.filter((b) => b.dome.mesh.visible).map((b) => b.dome.mesh);
    };
    const mode = s.sky?.mode;
    if (mode === 'procedural' || mode === 'gradient') {
      const dome = this.domes.take(mode, false, null);
      dome.mesh.userData[STAND_INS_KEY] = standIns;
      this.base = { struct: s.struct, dome };
      this.drawn = false;
      return;
    }
    this.base = { struct: s.struct, dome: null };
    this.behind = s.struct;
    // A colour is there with the frame that clears to it; a picture is drawn by a program of its own.
    this.drawn = mode !== 'texture' || shown.length === 0;
    if (this.drawn) {
      for (const b of shown) this.domes.give(b.dome);
      this.before = [];
      delete scene.userData[STAND_INS_KEY];
    } else scene.userData[STAND_INS_KEY] = standIns;
    scene.background = s.sky === null ? this.own : mode === 'color' ? new THREE.Color() : this.images.of(s.sky).background;
  }

  private setBase(sky: SkyLike | null): void {
    const { base, scene } = this;
    for (const b of this.before) {
      if (b.struct !== base.struct) continue;
      this.setDome(b.dome, sky);
      (b.dome.mesh.material as THREE.Material).opacity = 1;
      b.dome.mesh.visible = true;
    }
    if (base.dome !== null) return this.setDome(base.dome, sky);
    scene.backgroundIntensity = sky?.intensity ?? 1;
    turnBackground(scene, skyRotationRadians(sky));
    if (sky?.mode === 'color') (scene.background as THREE.Color).set(sky.color ?? SKY_COLOR);
  }

  /** The dome `s` is drawn with over the base (null: its picture is not there yet). */
  private domeOver(s: Shown): Dome | null {
    const had = this.over.get(s.struct);
    if (had !== undefined) return had;
    const mode = s.sky?.mode ?? 'color';
    const image = mode === 'texture' ? this.images.of(s.sky!).image : null;
    if (mode === 'texture' && image === null) return null;
    const kind: DomeKind = mode === 'texture' ? ((image as THREE.CubeTexture).isCubeTexture === true ? 'cube' : 'wide') : mode === 'color' ? 'colour' : mode;
    const dome = this.domes.take(kind, true, image);
    if (image !== null) setSkyImage(dome.mesh.material as THREE.Material, image);
    this.over.set(s.struct, dome);
    return dome;
  }

  /** `dome` draws `sky` with its numbers of now (uniforms: no new program). */
  private setDome(dome: Dome, sky: SkyLike | null): void {
    const { mesh, kind } = dome;
    if (kind === 'procedural' || kind === 'gradient') {
      skyInputs(sky!, this.keyLight, this.inputs);
      setSkyInputs(mesh, this.inputs);
    } else if (kind === 'colour') {
      const own = this.own as THREE.Color | null;
      const { color } = mesh.material as THREE.MeshBasicMaterial;
      if (sky !== null) color.set(sky.color ?? SKY_COLOR);
      else if (own?.isColor === true) color.copy(own);
      else color.set(0);
    } else if (mesh.rotation.y !== skyRotationRadians(sky)) {
      // A dome samples by its local direction: turning the mesh turns the image as the background's rotation does.
      mesh.rotation.y = skyRotationRadians(sky);
      mesh.updateMatrixWorld(true);
    }
  }

  /** The heaviest sky lights the scene. */
  private lightUp(): void {
    const skies = this.skies();
    const heaviest = skies.reduce((a, b) => (b.weight > a.weight ? b : a));
    let next: Shown | null = null;
    for (const s of skies) if (s !== heaviest && this.gaining.has(s.struct) && s.weight > (next?.weight ?? 0)) next = s;
    this.light.follow(this.source(heaviest), next !== null ? this.source(next) : null, this.keyLight);
  }

  private source(s: Shown): SkySource {
    return { sky: s.sky, picture: s.sky?.mode === 'texture' ? this.images.of(s.sky).image : null };
  }

  private keepImages(): void {
    const used = new Set(this.before.map((b) => b.struct)).add(this.behind);
    for (const { sky } of this.look) if (sky !== null) used.add(skyStruct(sky));
    for (const struct of this.over.keys()) used.add(struct);
    this.images.keep(used);
  }
}
