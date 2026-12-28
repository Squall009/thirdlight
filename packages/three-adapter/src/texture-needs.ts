/**
 * Which level of its streamed textures each mesh in view asks for (`texture-streaming.ts` decides what of it is loaded).
 *
 * A mesh's UV density (UV units per unit of its surface, measured once per geometry, as Unity's mesh UV distribution
 * metric) with the texture's size and tiling gives texels per world unit; the camera's pixels per world unit at the
 * mesh's distance (its bounding sphere's nearest point) turn that into texels per pixel, and the level is its base-2
 * logarithm. Of several views (a split screen has one a player) the one that shows the mesh largest decides. A material
 * that samples textures in world space (triplanar or on a build grid, without UVs) names them with their tile
 * ({@link WORLD_MAPPED_TEXTURES_KEY}): their texels per world unit are the texture's edge over the tile.
 *
 * A large scene is looked through over some frames, a share of it in each: what there is to look at is listed as a round
 * begins, and each mesh is measured where it and the views are once its turn comes. What a mesh asks for holds from
 * then on; that nothing asks for a level any more is known when the round is through.
 */
import * as THREE from 'three';

import { knownFlatScene, stillBelow } from './flat-scene';
import { SAMPLED_TEXTURES_KEY } from './material-textures';
import { Rest, restOf } from './resting';
import type { ViewLens } from './view-eyes';

/**
 * Material user data key: textures the material samples in world space, one repeat every `tileMetres` world units
 * ({@link WorldMappedTextures}); their need is measured from that instead of a UV set.
 */
export const WORLD_MAPPED_TEXTURES_KEY = 'worldMappedTextures';

/** What a material lists under {@link WORLD_MAPPED_TEXTURES_KEY}. */
export interface WorldMappedTextures {
  readonly textures: readonly THREE.Texture[];
  /** World units one repeat of the textures spans (the finest tile any of its surfaces draws them at). */
  readonly tileMetres: number;
}

/** What is asked of one streamed texture. */
export interface AskedTexture {
  readonly layout: { readonly width: number; readonly height: number };
  /** (How many levels it has.) */
  readonly levels: { readonly length: number };
  /** The largest level some mesh of this round asked for, and how large that mesh is on screen (px; below 0: none did). */
  asked: number;
  askedWeight: number;
  /** When a mesh in view was last drawn with it (the page's clock). */
  lastSeen: number;
}

/** A texture whose levels stream. */
type Streamed = THREE.Texture & { readonly isStreamedTexture?: boolean; readonly stream?: AskedTexture | null };

/** The streamed textures a material draws with (by UVs, and in world space with their tile), as they were in `round`. */
interface Worn {
  round: number;
  version: number;
  /** Its own properties that hold a texture. */
  readonly keys: string[];
  readonly found: Streamed[];
  readonly mapped: Streamed[];
  tile: number;
}

/** A view as the sizes on it are measured. */
interface Sight {
  readonly frustum: THREE.Frustum;
  readonly from: THREE.Vector3;
  camera: THREE.Camera;
  lines: number;
}

const TRIANGLE_SAMPLES = 4096;
/** Which properties of a material hold textures is looked up again after so many rounds (or once its version is another). */
const KEYS_LAST_ROUNDS = 16;

const uvDensityCache = new WeakMap<THREE.BufferGeometry, Map<number, number>>();
const _screen = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

/** UV units per unit of surface (square root of UV area over surface area) of a geometry's UV set. */
function uvDensity(g: THREE.BufferGeometry, channel: number): number {
  let per = uvDensityCache.get(g);
  if (per === undefined) uvDensityCache.set(g, (per = new Map()));
  const known = per.get(channel);
  if (known !== undefined) return known;
  const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined;
  const uv = g.getAttribute(channel === 0 ? 'uv' : `uv${channel}`) as THREE.BufferAttribute | undefined;
  let density = 0;
  if (pos !== undefined && uv !== undefined && pos.itemSize >= 3) {
    const index = g.index;
    const triangles = Math.floor((index !== null ? index.count : pos.count) / 3);
    const step = Math.max(1, Math.floor(triangles / TRIANGLE_SAMPLES));
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    let world = 0;
    let tex = 0;
    for (let t = 0; t < triangles; t += step) {
      const i0 = index !== null ? index.getX(t * 3) : t * 3;
      const i1 = index !== null ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index !== null ? index.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, i0);
      b.fromBufferAttribute(pos, i1);
      c.fromBufferAttribute(pos, i2);
      world += b.sub(a).cross(c.sub(a)).length() / 2;
      const u0 = uv.getX(i0);
      const v0 = uv.getY(i0);
      tex += Math.abs((uv.getX(i1) - u0) * (uv.getY(i2) - v0) - (uv.getX(i2) - u0) * (uv.getY(i1) - v0)) / 2;
    }
    density = world > 0 ? Math.sqrt(tex / world) : 0;
  }
  per.set(channel, density);
  return density;
}

/** How many pixels of a view a metre of what fills `sphere` covers at most. */
function pixelsPerMetre({ from, camera, lines }: Sight, sphere: THREE.Sphere): number {
  const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true ? (camera as THREE.PerspectiveCamera) : null;
  const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true ? (camera as THREE.OrthographicCamera) : null;
  const dist = Math.max(persp?.near ?? 0.01, from.distanceTo(sphere.center) - sphere.radius, 1e-4);
  return persp !== null ? lines / (2 * dist * Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2)) : ortho !== null ? (lines * ortho.zoom) / Math.max(1e-6, ortho.top - ortho.bottom) : lines / dist;
}

const streamedIn = (v: unknown): v is Streamed => {
  const t = v as Streamed | null | undefined;
  return t?.isStreamedTexture === true && t.stream != null;
};

/** The meshes of `o` that draw, but for those at rest (`resting.ts`: they are listed from the table of those). */
function listVisible(o: THREE.Object3D, out: (THREE.Mesh | Rest)[]): void {
  if (restOf(o) !== null || !o.visible) return;
  const mesh = o as THREE.Mesh;
  if (mesh.isMesh === true && mesh.material !== undefined) out.push(mesh);
  if (stillBelow(o)) return;
  const { children } = o;
  for (let i = 0; i < children.length; i += 1) listVisible(children[i]!, out);
}

/** What the meshes of a scene ask of the streamed textures they draw with. */
export class TextureNeeds {
  /** What the round looks at: meshes, and those at rest by their rest (they are slow to read). */
  private readonly meshes: (THREE.Mesh | Rest)[] = [];
  private next = 0;
  private round = 0;
  private readonly sights: Sight[] = [];
  private readonly worn = new WeakMap<THREE.Material, Worn>();

  /** Whether a round has begun and is not through. */
  get going(): boolean {
    return this.next < this.meshes.length;
  }

  /**
   * A round begins: what `scene` draws now is what it looks at, and `also` (meshes drawn through a batch outside the
   * scene's children: each is measured where it is; the batch's own mesh, `userData.tlBatch`, is not).
   */
  begin(scene: THREE.Object3D, also?: Iterable<THREE.Object3D>): void {
    this.meshes.length = this.next = 0;
    this.round += 1;
    const flat = knownFlatScene(scene);
    if (flat === null) listVisible(scene, this.meshes);
    else if (scene.visible) {
      flat.eachAwake(scene.children, (o) => listVisible(o, this.meshes));
      for (const rest of flat.resting.rests) this.meshes.push(rest);
    }
    if (also !== undefined) for (const o of also) listVisible(o, this.meshes);
  }

  /** Look at a share of it (0–1) as `views` show it now (`at`: the page's clock); true: the round is through. */
  look(views: readonly ViewLens[], share: number, at: number): boolean {
    this.see(views);
    const { meshes } = this;
    const end = Math.min(meshes.length, this.next + Math.max(1, Math.ceil(meshes.length * share)));
    for (; this.next < end; this.next += 1) {
      const m = meshes[this.next]!;
      if (!(m instanceof Rest)) this.measure(m, at);
      else if (m.over) this.measure(m.object, at);
      else this.measureResting(m, at);
    }
    if (this.next < meshes.length) return false;
    // (Nothing of the scene is held between two rounds.)
    meshes.length = this.next = 0;
    return true;
  }

  private see(views: readonly ViewLens[]): void {
    const { sights } = this;
    views.forEach(({ camera, lines }, i) => {
      const v = (sights[i] ??= { frustum: new THREE.Frustum(), from: new THREE.Vector3(), camera, lines });
      camera.updateMatrixWorld();
      _screen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      v.frustum.setFromProjectionMatrix(_screen, camera.coordinateSystem, camera.reversedDepth);
      v.from.setFromMatrixPosition(camera.matrixWorld);
      v.camera = camera;
      v.lines = Math.max(1, lines);
    });
    sights.length = views.length;
  }

  private measure(mesh: THREE.Mesh, at: number): void {
    const { material } = mesh;
    if (!this.wears(material) || mesh.userData['tlBatch'] === true) return;
    const px = this.pixelsOf(mesh);
    if (px > 0) this.askFor(material, mesh.geometry, px, mesh.matrixWorld.getMaxScaleOnAxis(), at);
  }

  /** The same of one at rest: its sphere is at hand, its place need not be looked at. */
  private measureResting({ table, row, material, geometry, object }: Rest, at: number): void {
    if (!this.wears(material)) return;
    const { spheres } = table;
    _sphere.radius = spheres[row * 4 + 3]!;
    _sphere.center.set(spheres[row * 4]!, spheres[row * 4 + 1]!, spheres[row * 4 + 2]!);
    const px = this.pixelsIn(_sphere);
    if (px > 0 && object.userData['tlBatch'] !== true) this.askFor(material, geometry, px, _sphere.radius / (geometry.boundingSphere?.radius || 1), at);
  }

  /** Whether a mesh that wears `material` draws with any streamed texture. */
  private wears(material: THREE.Material | THREE.Material[]): boolean {
    const any = (m: THREE.Material): boolean => {
      const { found, mapped } = this.wornBy(m);
      return found.length + mapped.length > 0;
    };
    return Array.isArray(material) ? material.some(any) : any(material);
  }

  /** What fills `_sphere`, a metre of it `px` pixels at most, `scale` times as large as its geometry, asks for the textures of its material. */
  private askFor(material: THREE.Material | THREE.Material[], geometry: THREE.BufferGeometry, px: number, scale: number, at: number): void {
    const several = Array.isArray(material);
    const weight = _sphere.radius * px;
    for (let i = 0; i < (several ? material.length : 1); i += 1) {
      const { found, mapped, tile } = this.wornBy(several ? material[i]! : material);
      for (const tex of found) {
        const density = uvDensity(geometry, tex.channel);
        if (density <= 0) continue;
        const repeat = Math.max(Math.abs(tex.repeat.x), Math.abs(tex.repeat.y), 1e-6);
        ask(tex.stream, (density * repeat) / Math.max(1e-6, scale) / px, weight, at);
      }
      for (const tex of mapped) ask(tex.stream, 1 / tile / px, weight, at);
    }
  }

  /** How many pixels a metre of a mesh covers in the view that shows it largest (0: none does); its sphere is in `_sphere`. */
  private pixelsOf(mesh: THREE.Mesh): number {
    const g = mesh.geometry;
    const bounds = (mesh as { boundingSphere?: THREE.Sphere | null }).boundingSphere ?? (g.boundingSphere ?? (g.computeBoundingSphere(), g.boundingSphere));
    if (bounds === null || bounds === undefined) return 0;
    return this.pixelsIn(_sphere.copy(bounds).applyMatrix4(mesh.matrixWorld));
  }

  /** The same of what fills a sphere of the world. */
  private pixelsIn(sphere: THREE.Sphere): number {
    let px = 0;
    for (const v of this.sights) if (v.frustum.intersectsSphere(sphere)) px = Math.max(px, pixelsPerMetre(v, sphere));
    return px;
  }

  /** The streamed textures a material draws with, looked up once a round however many meshes wear it. */
  private wornBy(m: THREE.Material): Worn {
    const { round } = this;
    let w = this.worn.get(m);
    if (w === undefined) this.worn.set(m, (w = { round: 0, version: -1, keys: [], found: [], mapped: [], tile: 1 }));
    if (w.round === round) return w;
    w.round = round;
    w.found.length = w.mapped.length = 0;
    const own = m as unknown as Record<string, unknown>;
    if (w.version !== m.version || (round + m.id) % KEYS_LAST_ROUNDS === 0) {
      w.version = m.version;
      w.keys.length = 0;
      for (const k in m) {
        const v = own[k];
        if ((v as { isTexture?: boolean } | null | undefined)?.isTexture !== true) continue;
        w.keys.push(k);
        if (streamedIn(v)) w.found.push(v);
      }
    } else {
      for (const k of w.keys) {
        const v = own[k];
        if (streamedIn(v)) w.found.push(v);
      }
    }
    const said = m.userData as Record<string, unknown> | undefined;
    const sampled = said?.[SAMPLED_TEXTURES_KEY];
    if (Array.isArray(sampled)) for (const v of sampled) if (streamedIn(v)) w.found.push(v);
    const world = said?.[WORLD_MAPPED_TEXTURES_KEY] as WorldMappedTextures | undefined;
    if (world !== undefined && world.tileMetres > 0) {
      w.tile = world.tileMetres;
      for (const v of world.textures) if (streamedIn(v)) w.mapped.push(v);
    }
    return w;
  }
}

/** A mesh asks for a texture: `repeats` of it (its whole edge each) to a pixel, `weight` px of it on screen. */
function ask(s: AskedTexture | null | undefined, repeats: number, weight: number, at: number): void {
  // (Let go since the round's look at the material.)
  if (s == null) return;
  const texels = Math.max(s.layout.width, s.layout.height || 1) * repeats;
  const level = Math.min(s.levels.length - 1, Math.floor(Math.log2(Math.max(1, texels))));
  if (level < s.asked) s.asked = level;
  if (weight > s.askedWeight) s.askedWeight = weight;
  s.lastSeen = at;
}
