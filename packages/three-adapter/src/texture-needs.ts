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
 *
 * What a batch draws has one shape and one material, so the member that is largest on screen asks for all of them: it is
 * found in the list of where they are ({@link SideBySide}), and none of them is looked at itself.
 */
import * as THREE from 'three';

import { BLOCK_FLOATS, COPY_TEXEL_FLOATS } from './copies-prepare';
import { SAMPLED_TEXTURES_KEY } from './material-textures';
import { maxScaleOf } from './view-cull';
import type { ViewLens } from './view-eyes';

/**
 * Mesh user data key: a callback ({@link TextureNeedsMeasure}) that measures the view coverage of a mesh whose own
 * `geometry.boundingSphere` spans more than its drawn surface (for instance scattered copies sharing one geometry).
 */
export const TEXTURE_NEEDS_MEASURE_KEY = '__tlTextureNeedsMeasure';

/** A camera view passed to {@link TextureNeedsMeasure}. */
export interface TextureNeedsView {
  readonly frustum: THREE.Frustum;
  readonly from: THREE.Vector3;
  pixelsPerMetre(x: number, y: number, z: number, radius: number): number;
}

/** The strongest screen coverage found for a mesh across all active views. */
export interface TextureNeedsCoverage {
  /** Pixels per unit of the mesh's own geometry (UV space reference). */
  perUnit: number;
  /** Pixels per world metre (world-mapped texture reference). */
  perMetre: number;
  /** Screen radius in pixels of the largest visible copy or part. */
  weight: number;
}

/** Custom coverage measurement hook stored at {@link TEXTURE_NEEDS_MEASURE_KEY}. Return true when something is visible. */
export type TextureNeedsMeasure = (views: readonly TextureNeedsView[], out: TextureNeedsCoverage) => boolean;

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

/** Where the members of a batch are: the numbers `from` to `from + count` of `spheres`, four each (centre, radius). */
export interface MemberSpheres {
  spheres: Float32Array;
  from: number;
  count: number;
}

/** The batches of a scene with where each of their members is (`batch-members.ts`). */
export interface SideBySide {
  /** How many batches there are. */
  readonly size: number;
  /** One of the members of the `b`-th, all of them in `into` (undefined: it has none). */
  spheresOf(b: number, into: MemberSpheres): THREE.Object3D | undefined;
}

/** A view as the sizes on it are measured. */
interface Sight {
  readonly frustum: THREE.Frustum;
  readonly from: THREE.Vector3;
  /** The pixels a metre covers a metre away, and how near anything is at least; or those it covers however far it is (else 0). */
  perMetre: number;
  near: number;
  flat: number;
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

/** How many pixels of a view a metre of what fills the sphere (`x`, `y`, `z`, `radius`) covers at most. */
function pixelsPerMetre({ from, perMetre, near, flat }: Sight, x: number, y: number, z: number, radius: number): number {
  if (flat > 0) return flat;
  const dx = x - from.x;
  const dy = y - from.y;
  const dz = z - from.z;
  return perMetre / Math.max(near, Math.sqrt(dx * dx + dy * dy + dz * dz) - radius, 1e-4);
}

const streamedIn = (v: unknown): v is Streamed => {
  const t = v as Streamed | null | undefined;
  return t?.isStreamedTexture === true && t.stream != null;
};

/** The meshes of `o` that draw. */
function listVisible(o: THREE.Object3D, out: THREE.Mesh[]): void {
  if (!o.visible) return;
  const mesh = o as THREE.Mesh;
  if (mesh.isMesh === true && mesh.material !== undefined) out.push(mesh);
  const { children } = o;
  for (let i = 0; i < children.length; i += 1) listVisible(children[i]!, out);
}

/**
 * Measure the strongest screen coverage across `views` for a prepared set of scattered copies (`copies-prepare.ts`),
 * updating `out` monotonically so multiple sets can share one measurement. Returns true when any copy is visible.
 */
export function measurePreparedCopies(
  blocks: Float32Array,
  texels: Float32Array,
  reach: number,
  localScale: number,
  world: THREE.Matrix4,
  views: readonly TextureNeedsView[],
  out: TextureNeedsCoverage,
): boolean {
  if (blocks.length === 0 || views.length === 0) return out.perMetre > 0;
  const e = world.elements;
  const ws = maxScaleOf(e);
  const scaleMul = ws * localScale;
  const reachWs = reach * ws;
  const e0 = e[0]!, e1 = e[1]!, e2 = e[2]!;
  const e4 = e[4]!, e5 = e[5]!, e6 = e[6]!;
  const e8 = e[8]!, e9 = e[9]!, e10 = e[10]!;
  const e12 = e[12]!, e13 = e[13]!, e14 = e[14]!;
  for (let o = 0; o < blocks.length; o += BLOCK_FLOATS) {
    const maxScale = blocks[o + 5]!;
    if (maxScale <= 0) continue;
    const lx = blocks[o]!;
    const ly = blocks[o + 1]!;
    const lz = blocks[o + 2]!;
    const bx = e0 * lx + e4 * ly + e8 * lz + e12;
    const by = e1 * lx + e5 * ly + e9 * lz + e13;
    const bz = e2 * lx + e6 * ly + e10 * lz + e14;
    const br = (blocks[o + 3]! + reach * maxScale) * ws;
    const maxR = reachWs * maxScale;
    const first = blocks[o + 6]!;
    const end = first + blocks[o + 7]!;
    for (let vi = 0; vi < views.length; vi += 1) {
      const v = views[vi]!;
      const blockCovers = v.pixelsPerMetre(bx, by, bz, br);
      if (blockCovers <= out.perMetre && blockCovers * scaleMul * maxScale <= out.perUnit && blockCovers * maxR <= out.weight) continue;
      _sphere.center.set(bx, by, bz);
      _sphere.radius = br;
      if (!v.frustum.intersectsSphere(_sphere)) continue;
      for (let s = first; s < end; s += 1) {
        const t = s * COPY_TEXEL_FLOATS;
        const sc = Math.max(Math.abs(texels[t + 8]!), Math.abs(texels[t + 9]!), Math.abs(texels[t + 10]!));
        if (sc <= 0) continue;
        const px = texels[t]!;
        const py = texels[t + 1]!;
        const pz = texels[t + 2]!;
        const wx = e0 * px + e4 * py + e8 * pz + e12;
        const wy = e1 * px + e5 * py + e9 * pz + e13;
        const wz = e2 * px + e6 * py + e10 * pz + e14;
        const cr = reachWs * sc;
        const covers = v.pixelsPerMetre(wx, wy, wz, cr);
        const cu = covers * scaleMul * sc;
        const cw = covers * cr;
        if (covers <= out.perMetre && cu <= out.perUnit && cw <= out.weight) continue;
        _sphere.center.set(wx, wy, wz);
        _sphere.radius = cr;
        if (!v.frustum.intersectsSphere(_sphere)) continue;
        if (covers > out.perMetre) out.perMetre = covers;
        if (cu > out.perUnit) out.perUnit = cu;
        if (cw > out.weight) out.weight = cw;
      }
    }
  }
  return out.perMetre > 0;
}

/** What the meshes of a scene ask of the streamed textures they draw with. */
export class TextureNeeds {
  private readonly meshes: THREE.Mesh[] = [];
  private next = 0;
  private round = 0;
  private readonly sights: Sight[] = [];
  private readonly viewHelpers: TextureNeedsView[] = [];
  private readonly coverage: TextureNeedsCoverage = { perUnit: 0, perMetre: 0, weight: 0 };
  private readonly worn = new WeakMap<THREE.Material, Worn>();
  /** The batches, how many there were as the round began, and how many of them are still to be looked at. */
  private batches: SideBySide | null = null;
  private batchesFirst = 0;
  private batchesLeft = 0;
  private readonly members: MemberSpheres = { spheres: new Float32Array(0), from: 0, count: 0 };

  /** Whether a round has begun and is not through. */
  get going(): boolean {
    return this.next < this.meshes.length || this.batchesLeft > 0;
  }

  /**
   * A round begins: what `scene` draws now is what it looks at, and `also` (meshes drawn through a batch outside the
   * scene's children: each is measured where it is; the batch's own mesh, `userData.tlBatch`, is not), and `batches`
   * (whose members need not be among them).
   */
  begin(scene: THREE.Object3D, also?: Iterable<THREE.Object3D>, batches: SideBySide | null = null): void {
    this.meshes.length = this.next = 0;
    this.round += 1;
    listVisible(scene, this.meshes);
    if (also !== undefined) for (const o of also) listVisible(o, this.meshes);
    this.batches = batches;
    this.batchesFirst = this.batchesLeft = batches?.size ?? 0;
  }

  /** Look at a share of it (0–1) as `views` show it now (`at`: the page's clock); true: the round is through. */
  look(views: readonly ViewLens[], share: number, at: number): boolean {
    this.see(views);
    const { meshes } = this;
    const end = Math.min(meshes.length, this.next + Math.max(1, Math.ceil(meshes.length * share)));
    for (; this.next < end; this.next += 1) this.measure(meshes[this.next]!, at);
    this.lookAtBatches(share, at);
    if (this.going) return false;
    // (Nothing of the scene is held between two rounds.)
    meshes.length = this.next = 0;
    this.batches = null;
    return true;
  }

  /** A share of the batches, the last first: the place of one that goes meanwhile is taken by the last of them, so none is passed over. */
  private lookAtBatches(share: number, at: number): void {
    const { batches } = this;
    if (batches === null) return;
    const to = Math.max(0, this.batchesLeft - Math.max(1, Math.ceil(this.batchesFirst * share)));
    for (let b = Math.min(this.batchesLeft, batches.size) - 1; b >= to; b -= 1) this.measureBatch(batches, b, at);
    this.batchesLeft = to;
  }

  private see(views: readonly ViewLens[]): void {
    const { sights, viewHelpers } = this;
    views.forEach(({ camera, lines }, i) => {
      let v = sights[i];
      if (v === undefined) {
        sights[i] = v = { frustum: new THREE.Frustum(), from: new THREE.Vector3(), perMetre: 0, near: 0, flat: 0 };
        const sight = v;
        viewHelpers[i] = {
          frustum: sight.frustum,
          from: sight.from,
          pixelsPerMetre: (x, y, z, radius) => pixelsPerMetre(sight, x, y, z, radius),
        };
      }
      camera.updateMatrixWorld();
      _screen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      v.frustum.setFromProjectionMatrix(_screen, camera.coordinateSystem, camera.reversedDepth);
      v.from.setFromMatrixPosition(camera.matrixWorld);
      const tall = Math.max(1, lines);
      const persp = camera as THREE.PerspectiveCamera;
      const ortho = camera as THREE.Camera as THREE.OrthographicCamera;
      v.perMetre = persp.isPerspectiveCamera === true ? tall / (2 * Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2)) : tall;
      v.near = persp.isPerspectiveCamera === true ? persp.near : 0.01;
      v.flat = ortho.isOrthographicCamera === true ? (tall * ortho.zoom) / Math.max(1e-6, ortho.top - ortho.bottom) : 0;
    });
    sights.length = views.length;
    viewHelpers.length = views.length;
  }

  private measure(mesh: THREE.Mesh, at: number): void {
    const { material } = mesh;
    const several = Array.isArray(material);
    const custom = mesh.userData[TEXTURE_NEEDS_MEASURE_KEY] as TextureNeedsMeasure | undefined;
    /** The most pixels a metre of it covers in a view (below 0: not worked out yet). */
    let px = -1;
    let perUnit = 0;
    let weight = 0;
    for (let i = 0; i < (several ? material.length : 1); i += 1) {
      const worn = this.wornBy(several ? material[i]! : material);
      if (worn.found.length === 0 && worn.mapped.length === 0) continue;
      if (px < 0) {
        if (mesh.userData['tlBatch'] === true) return;
        if (custom !== undefined) {
          this.coverage.perUnit = 0;
          this.coverage.perMetre = 0;
          this.coverage.weight = 0;
          if (!custom(this.viewHelpers, this.coverage) || this.coverage.perMetre <= 0) return;
          px = this.coverage.perMetre;
          perUnit = this.coverage.perUnit;
          weight = this.coverage.weight;
        } else {
          px = this.pixelsOf(mesh);
          if (px === 0) return;
          perUnit = px * Math.max(1e-6, mesh.matrixWorld.getMaxScaleOnAxis());
          weight = _sphere.radius * px;
        }
      }
      askFor(worn, mesh.geometry, perUnit, px, weight, at);
    }
  }

  /** The `b`-th batch asks for what the member of it asks that is largest in a view. */
  private measureBatch(batches: SideBySide, b: number, at: number): void {
    const { members } = this;
    const one = batches.spheresOf(b, members) as THREE.Mesh | undefined;
    if (one === undefined) return;
    // (Its members' places first: of one no view sees nothing else is touched.)
    let px = 0;
    let size = 0;
    const { spheres } = members;
    for (const v of this.sights) {
      for (let k = 4 * members.from, end = k + 4 * members.count; k < end; k += 4) {
        const radius = spheres[k + 3]!;
        const covers = pixelsPerMetre(v, spheres[k]!, spheres[k + 1]!, spheres[k + 2]!, radius);
        // (Whether it is in the view is asked of few: one that is not larger than those before says nothing new.)
        if (covers <= px && covers * radius <= size) continue;
        _sphere.center.set(spheres[k]!, spheres[k + 1]!, spheres[k + 2]!);
        _sphere.radius = radius;
        if (!v.frustum.intersectsSphere(_sphere)) continue;
        px = Math.max(px, covers);
        size = Math.max(size, covers * radius);
      }
    }
    // (A figure is as large as it is posed: each says that itself.)
    if (px === 0 || (one as THREE.SkinnedMesh).isSkinnedMesh === true) return;
    const worn = this.wornBy(one.material as THREE.Material);
    if (worn.found.length === 0 && worn.mapped.length === 0) return;
    // A member is as many times its shape's size as its sphere is the shape's: the largest on screen has the most pixels to a unit of the shape.
    const bounds = one.geometry.boundingSphere;
    askFor(worn, one.geometry, bounds !== null && bounds.radius > 0 ? size / bounds.radius : px, px, size, at);
  }

  /** How many pixels a metre of a mesh covers in the view that shows it largest (0: none does); its sphere is in `_sphere`. */
  private pixelsOf(mesh: THREE.Mesh): number {
    const g = mesh.geometry;
    const bounds = (mesh as { boundingSphere?: THREE.Sphere | null }).boundingSphere ?? (g.boundingSphere ?? (g.computeBoundingSphere(), g.boundingSphere));
    if (bounds === null || bounds === undefined) return 0;
    const { center, radius } = _sphere.copy(bounds).applyMatrix4(mesh.matrixWorld);
    let px = 0;
    for (const v of this.sights) if (v.frustum.intersectsSphere(_sphere)) px = Math.max(px, pixelsPerMetre(v, center.x, center.y, center.z, radius));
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

/**
 * What wears `worn` asks for its textures: `perUnit` pixels to a unit of its shape `g`, `perMetre` to a metre of the
 * world, `weight` of it on screen.
 */
function askFor({ found, mapped, tile }: Worn, g: THREE.BufferGeometry, perUnit: number, perMetre: number, weight: number, at: number): void {
  for (const tex of found) {
    const density = uvDensity(g, tex.channel);
    if (density <= 0) continue;
    const repeat = Math.max(Math.abs(tex.repeat.x), Math.abs(tex.repeat.y), 1e-6);
    ask(tex.stream, (density * repeat) / perUnit, weight, at);
  }
  for (const tex of mapped) ask(tex.stream, 1 / tile / perMetre, weight, at);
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
