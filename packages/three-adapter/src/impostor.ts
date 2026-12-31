/**
 * Octahedral impostors — a far copy of a model drawn as one quad that
 * shows the model as it looks from that side, so a landscape's distant
 * trees cost two triangles each instead of their coarsest mesh.
 *
 * The bake: the model's most detailed level, wearing its own materials, is
 * drawn once from {@link IMPOSTOR_FRAMES}² directions over the upper
 * hemisphere (a hemi-octahedral grid) into an atlas of two textures: its
 * albedo with its coverage, and its normal in the model's frame. Drawn
 * with the page's renderer, so the look is the project's materials, once
 * their textures are in; once per model while it is used, its views spread over
 * frames by the frame arbiter's slice.
 *
 * The draw: the quad stands at the copy's bounding sphere facing the camera;
 * the three grid frames around the view direction (in the copy's own frame,
 * so a turned copy shows its turned side) are sampled where the quad's point
 * projects into each and blended by the view's place between them; the
 * blend's normal lights it as a mesh is lit. A scatter rule's or an
 * instance set's `impostorSize` puts the quad in as the copies' farthest level.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { frameArbiter, residentBytes } from '@thirdlight/shared';

import { instanceColumn } from './attribute-instancing';
import { compressedAtlasBytes, type ImpostorCompressor } from './impostor-compress';
import { releaseMrtContexts } from './dispose';
import type { N } from './effects-tsl';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import { KEEP_MATERIAL_KEY } from './material-keys';
import { declareVertexReach } from './vertex-reach';
import { maxScaleOf } from './view-cull';
import type { ModelInstance } from './visual';

const TSL: N = TSLTyped;

/** Frames per side of the atlas (an even count: no frame looks straight down, where a frame's basis turns). */
export const IMPOSTOR_FRAMES = 8;
/** Pixels per side of a frame. */
export const IMPOSTOR_FRAME_PIXELS = 128;

/** The unit direction (y up) a point of the hemi-octahedral square [0, 1]² stands for. */
export function hemiOctDecode(u: number, v: number): [number, number, number] {
  const x = u * 2 - 1;
  const y = v * 2 - 1;
  const px = (x + y) / 2;
  const pz = (x - y) / 2;
  const d: [number, number, number] = [px, 1 - Math.abs(px) - Math.abs(pz), pz];
  const l = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** A direction's point in the hemi-octahedral square (directions below the horizon are taken at it). */
export function hemiOctEncode(x: number, y: number, z: number): [number, number] {
  const s = Math.abs(x) + Math.max(0, y) + Math.abs(z) || 1;
  const px = x / s;
  const pz = z / s;
  return [(px + pz) * 0.5 + 0.5, (px - pz) * 0.5 + 0.5];
}

/** A baked model: its atlas, its frames per side and the sphere the frames frame (model space). */
export interface ImpostorAtlas {
  /** What its quad reads: the colour with the coverage, and the normals. */
  readonly albedo: THREE.Texture;
  readonly normals: THREE.Texture;
  /**
   * What they were drawn into, whose textures they are. Null: they were compressed out of it (impostor-compress.ts), the
   * colour no more times its coverage and the normals as two numbers, and it is gone.
   */
  readonly target: THREE.RenderTarget | null;
  readonly frames: number;
  readonly center: THREE.Vector3;
  readonly radius: number;
  /** Milliseconds the bake took on the main thread. */
  readonly ms: number;
}

/** The bytes an atlas of `frames`² frames of `framePixels` takes on the GPU: two RGBA8 textures with their mips (a third more). */
export function impostorAtlasBytes(frames = IMPOSTOR_FRAMES, framePixels = IMPOSTOR_FRAME_PIXELS): number {
  const size = frames * framePixels;
  return Math.round((size * size * 4 * 2 * 4) / 3);
}

/** What a bake draws with: the page's renderer, as far as the bake uses it. */
export type ImpostorRenderer = Pick<THREE.WebGPURenderer, 'setClearColor' | 'clear' | 'render'> & OwnTargetRenderer;

/**
 * One model's bake, drawn a few frames of the grid at a time: the atlas's
 * views are independent draws into their own viewports, so a page spreads
 * them over its frames ({@link step}) instead of drawing all of them in one.
 * The target is cleared at the first step; its mips are made once, with the
 * last view (made with every view, they would be made again for each).
 * `into`: an atlas's own target, drawn again on another renderer.
 */
export class ImpostorBake {
  readonly target: THREE.RenderTarget;
  readonly center: THREE.Vector3;
  readonly radius: number;
  /** Views drawn so far (of `frames`²), and the steps taken. */
  drawn = 0;
  steps = 0;
  /** Milliseconds the steps took on the main thread, summed, and the longest step. */
  ms = 0;
  stepMsMax = 0;
  private readonly sphere: THREE.Sphere;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly outputs: N;
  private released = false;

  constructor(private readonly source: THREE.Object3D, readonly frames = IMPOSTOR_FRAMES, private readonly framePixels = IMPOSTOR_FRAME_PIXELS, into: THREE.RenderTarget | null = null) {
    source.updateMatrixWorld(true);
    this.sphere = new THREE.Box3().setFromObject(source).getBoundingSphere(new THREE.Sphere());
    this.radius = Math.max(this.sphere.radius, 1e-3);
    this.center = this.sphere.center.clone();
    const size = frames * framePixels;
    this.target = into ?? new THREE.RenderTarget(size, size, { count: 2, type: THREE.UnsignedByteType, depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    this.target.textures[0]!.name = 'output';
    this.target.textures[1]!.name = 'normal';
    for (const t of this.target.textures) {
      t.colorSpace = THREE.NoColorSpace;
      t.mipmapsAutoUpdate = false;
    }
    // Albedo (sRGB-encoded: 8 bits keep the darks) with full coverage where the model is, and the surface normal in
    // the model's frame (its meshes' own normals turned by their place in it: the normal maps' detail is far below
    // a far copy's pixels).
    const normal = TSL.normalize(TSL.modelWorldMatrix.mul(TSL.vec4(TSL.normalLocal, 0)).xyz);
    this.outputs = TSL.mrt({ output: TSL.vec4(TSL.pow(TSL.max(TSL.diffuseColor.rgb, 0), TSL.vec3(1 / 2.2)), 1), normal: TSL.vec4(normal.mul(0.5).add(0.5), 1) });
    this.camera = new THREE.OrthographicCamera(-this.radius, this.radius, this.radius, -this.radius, this.radius * 0.01, this.radius * 4);
  }

  get done(): boolean {
    return this.drawn >= this.frames * this.frames;
  }

  /** The bake as a finished atlas (once {@link done}). */
  atlas(): ImpostorAtlas {
    const [albedo, normals] = this.target.textures as [THREE.Texture, THREE.Texture];
    return { albedo, normals, target: this.target, frames: this.frames, center: this.center, radius: this.radius, ms: this.ms };
  }

  /**
   * Draw views until `budgetMs` have passed by `now` (at least one, so a bake
   * always ends); returns whether every view is drawn. Call outside any draw.
   */
  step(renderer: ImpostorRenderer, budgetMs: number, now: () => number = () => performance.now()): boolean {
    if (this.done) return true;
    const t0 = now();
    const n = this.frames;
    const px = this.framePixels;
    const target = this.target;
    const r = renderer as unknown as { autoClear: boolean; getClearColor(c: THREE.Color): THREE.Color; getClearAlpha(): number };
    const autoClear0 = r.autoClear;
    const clearColor0 = r.getClearColor(new THREE.Color());
    const clearAlpha0 = r.getClearAlpha();
    this.scene.add(this.source);
    try {
      drawIntoOwnTarget(
        renderer,
        target,
        () => {
          if (this.drawn === 0) {
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
          }
          r.autoClear = false;
          do {
            const i = this.drawn % n;
            const j = Math.floor(this.drawn / n);
            const [dx, dy, dz] = hemiOctDecode(i / (n - 1), j / (n - 1));
            const c = this.sphere.center;
            this.camera.position.set(c.x + dx * this.radius * 2, c.y + dy * this.radius * 2, c.z + dz * this.radius * 2);
            this.camera.up.set(0, 1, 0);
            this.camera.lookAt(c);
            this.camera.updateMatrixWorld();
            target.viewport.set(i * px, j * px, px, px);
            target.scissor.set(i * px, j * px, px, px);
            const last = this.drawn === n * n - 1;
            if (last) for (const t of target.textures) t.mipmapsAutoUpdate = true;
            renderer.render(this.scene, this.camera);
            this.drawn += 1;
          } while (!this.done && now() - t0 < budgetMs);
        },
        { mrt: this.outputs },
      );
    } finally {
      target.viewport.set(0, 0, target.width, target.height);
      target.scissor.set(0, 0, target.width, target.height);
      r.autoClear = autoClear0;
      renderer.setClearColor(clearColor0, clearAlpha0);
      this.scene.remove(this.source);
      const ms = now() - t0;
      this.ms += ms;
      this.stepMsMax = Math.max(this.stepMsMax, ms);
      this.steps += 1;
    }
    if (this.done) this.release(renderer);
    return this.done;
  }

  /** Let the renderer's contexts for the bake's outputs go (when it ends, or is dropped unfinished). */
  release(renderer: unknown): void {
    if (this.released) return;
    this.released = true;
    releaseMrtContexts(renderer, this.outputs);
  }
}

/**
 * Bake `source` (the model's most detailed meshes in its own frame, wearing
 * its materials) into an atlas with `renderer`, every view at once (the store
 * spreads a bake over frames instead: {@link ImpostorBake}).
 */
export function bakeImpostor(renderer: THREE.WebGPURenderer, source: THREE.Object3D, frames = IMPOSTOR_FRAMES, framePixels = IMPOSTOR_FRAME_PIXELS): ImpostorAtlas {
  const bake = new ImpostorBake(source, frames, framePixels);
  bake.step(renderer, Number.POSITIVE_INFINITY);
  return bake.atlas();
}

/** The impostor's direction encoding in the shader (`hemiOctEncode`). */
function encodeNode(d: N): N {
  const s = TSL.abs(d.x).add(TSL.max(d.y, 0)).add(TSL.abs(d.z)).max(1e-6);
  const px = d.x.div(s);
  const pz = d.z.div(s);
  return TSL.vec2(px.add(pz).mul(0.5).add(0.5), px.sub(pz).mul(0.5).add(0.5));
}

/** `hemiOctDecode` in the shader. */
function decodeNode(uv: N): N {
  const x = uv.x.mul(2).sub(1);
  const y = uv.y.mul(2).sub(1);
  const px = x.add(y).mul(0.5);
  const pz = x.sub(y).mul(0.5);
  return TSL.normalize(TSL.vec3(px, TSL.float(1).sub(TSL.abs(px)).sub(TSL.abs(pz)), pz));
}

/** The direction two numbers stand for (`flat_` in impostor-compress-wgsl.ts: the octahedron laid flat, y up in its middle). */
function facingOf(flat: N): N {
  const p = flat.mul(2).sub(1);
  const y = TSL.float(1).sub(TSL.abs(p.x)).sub(TSL.abs(p.y));
  const under = TSL.max(y.negate(), 0);
  const inward = (v: N): N => v.sub(TSL.select(v.greaterThanEqual(0), under, under.negate()));
  return TSL.normalize(TSL.vec3(inward(p.x), y, inward(p.y)));
}

/** A frame's right and up in the model's frame: the bake camera's (`lookAt` with +y up). */
function frameBasis(d: N): { right: N; up: N } {
  const right = TSL.normalize(TSL.vec3(d.z, 0, d.x.negate()).add(TSL.vec3(1e-6, 0, 0)));
  return { right, up: TSL.cross(d, right) };
}

/** `frameBasis` on the CPU (the shader's twin, so a test can hold it to the bake camera's). */
export function impostorFrameBasis(d: readonly [number, number, number]): { right: [number, number, number]; up: [number, number, number] } {
  const rx = d[2] + 1e-6;
  const rz = -d[0];
  const l = Math.hypot(rx, rz);
  const right: [number, number, number] = [rx / l, 0, rz / l];
  const up: [number, number, number] = [d[1] * right[2] - d[2] * right[1], d[2] * right[0] - d[0] * right[2], d[0] * right[1] - d[1] * right[0]];
  return { right, up };
}

/** How far inside its frame a sample is held, so the linear filter does not reach the next frame. */
const ATLAS_EDGE = 0.002;

/**
 * Where the point (`cu`, `cv`) of frame (`fx`, `fy`) lies in the atlas, as the
 * shader samples it (its `at`, on the CPU). WebGPU puts a viewport's and a
 * texture's origin at the top left and the image's top at the viewport's top,
 * and three does not flip a render target's v under WGSL: frame `fy` is the
 * `fy`-th row of frames from the top and its v runs downwards. Flipping the
 * whole atlas instead reads frame `frames − 1 − fy`, the view with x and z
 * swapped: the model mirrored, right only along the x = z diagonal.
 */
export function impostorAtlasUv(fx: number, fy: number, cu: number, cv: number, frames: number): [number, number] {
  const u = Math.min(Math.max(cu, ATLAS_EDGE), 1 - ATLAS_EDGE);
  const v = Math.min(Math.max(cv, ATLAS_EDGE), 1 - ATLAS_EDGE);
  return [(fx + u) / frames, (fy + 1 - v) / frames];
}

/**
 * The quad that draws `atlas` as a far level of an instance set (a part
 * at the model's origin: the set's copy matrices place it). Its geometry's
 * bounding sphere is the model's, so the draws cull it as they cull the mesh.
 */
export function impostorMesh(atlas: ImpostorAtlas, name: string): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(2, 2);
  geometry.boundingSphere = new THREE.Sphere(atlas.center.clone(), atlas.radius);
  geometry.boundingBox = new THREE.Box3().setFromCenterAndSize(atlas.center, new THREE.Vector3(2, 2, 2).multiplyScalar(atlas.radius));
  const material = new THREE.MeshStandardNodeMaterial();
  material.name = `impostor:${name}`;
  material.roughness = 0.9;
  material.metalness = 0;
  material.alphaTest = 0.5;
  const n = atlas.frames;
  const { albedo, normals } = atlas;
  const center = TSL.uniform(atlas.center.clone());
  const radius = TSL.uniform(atlas.radius);
  // The copy's matrix columns (the instance set's): its place, turn and size in the set's chunk.
  const c0 = (instanceColumn(0) as N).xyz;
  const c1 = (instanceColumn(1) as N).xyz;
  const c2 = (instanceColumn(2) as N).xyz;
  const c3 = (instanceColumn(3) as N).xyz;
  const scale = TSL.length(c0).max(1e-6);
  const toLocal = (v: N): N => TSL.vec3(TSL.dot(c0, v), TSL.dot(c1, v), TSL.dot(c2, v)).div(scale.mul(scale));
  // The sphere's centre in the chunk's space, the camera there, and the quad facing it (world up).
  const mid = c0.mul(center.x).add(c1.mul(center.y)).add(c2.mul(center.z)).add(c3);
  const eye = TSL.modelWorldMatrixInverse.mul(TSL.vec4(TSL.cameraPosition, 1)).xyz;
  const toEye = TSL.normalize(eye.sub(mid));
  const bRight = TSL.normalize(TSL.cross(TSL.vec3(0, 1, 0), toEye).add(TSL.vec3(1e-5, 0, 0)));
  const bUp = TSL.cross(toEye, bRight);
  const corner = TSL.attribute('position', 'vec3');
  const offset = bRight.mul(corner.x).add(bUp.mul(corner.y)).mul(radius).mul(scale);
  (material as unknown as { positionNode: N }).positionNode = mid.add(offset);
  // The quad's corners stand √2 radii from the sphere's centre (the model's level-0 sphere, which its copies are
  // culled by): they pass it by (√2 − 1) radii at the copy's size. Undeclared, nothing would bound the quad and no
  // copy of its set would ever be culled by the view or the occluders.
  declareVertexReach(material, (mesh, copyScale = 1) => (Math.SQRT2 - 1) * atlas.radius * copyScale * (mesh === undefined ? 1 : maxScaleOf(mesh.matrixWorld.elements)));
  // The view direction in the copy's own frame picks the frames; the three around it, and how much of each.
  const viewLocal = TSL.normalize(toLocal(toEye));
  const grid = encodeNode(viewLocal).mul(n - 1);
  const f0 = TSL.clamp(TSL.floor(grid), TSL.vec2(0, 0), TSL.vec2(n - 2, n - 2));
  const fr = grid.sub(f0);
  const upper = fr.x.add(fr.y).greaterThan(1);
  const fa = TSL.select(upper, f0.add(TSL.vec2(1, 1)), f0);
  const fb = f0.add(TSL.vec2(1, 0));
  const fc = f0.add(TSL.vec2(0, 1));
  // Where the quad's point falls in each frame (an orthographic view along the frame's direction).
  const local = toLocal(offset);
  const frameUv = (f: N): N => {
    const { right, up } = frameBasis(decodeNode(f.div(n - 1)));
    return TSL.vec2(TSL.dot(local, right), TSL.dot(local, up)).div(radius.mul(2)).add(0.5);
  };
  const uvA = frameUv(fa);
  const uvB = frameUv(fb);
  const uvC = frameUv(fc);
  // Transform the copy's basis into view space in the vertex stage and pack the frame coordinates so total vertex outputs stay within WebGPU's 16-location limit.
  const mv0 = TSL.modelViewMatrix.mul(TSL.vec4(c0, 0)).xyz;
  const mv1 = TSL.modelViewMatrix.mul(TSL.vec4(c1, 0)).xyz;
  const mv2 = TSL.modelViewMatrix.mul(TSL.vec4(c2, 0)).xyz;
  const vGrid = TSL.varying(TSL.vec4(f0, fr));
  const vUvAB = TSL.varying(TSL.vec4(uvA, uvB));
  const vC0U = TSL.varying(TSL.vec4(mv0, uvC.x));
  const vC1V = TSL.varying(TSL.vec4(mv1, uvC.y));
  const vC2 = TSL.varying(mv2);
  // Reconstruct the triangle frames and barycentric weights in the fragment stage.
  const f0f = TSL.floor(vGrid.xy.add(0.5));
  const frf = TSL.clamp(vGrid.zw, 0, 1);
  const upperF = frf.x.add(frf.y).greaterThan(1);
  const faF = TSL.select(upperF, f0f.add(TSL.vec2(1, 1)), f0f);
  const fbF = f0f.add(TSL.vec2(1, 0));
  const fcF = f0f.add(TSL.vec2(0, 1));
  const wF = TSL.select(upperF, TSL.vec3(frf.x.add(frf.y).sub(1), TSL.float(1).sub(frf.y), TSL.float(1).sub(frf.x)), TSL.vec3(TSL.float(1).sub(frf.x).sub(frf.y), frf.x, frf.y));
  const uvAf = vUvAB.xy;
  const uvBf = vUvAB.zw;
  const uvCf = TSL.vec2(vC0U.w, vC1V.w);
  // Each frame's texel (outside its frame: nothing), weighted by coverage, where `impostorAtlasUv` says: the frame's
  // own row of frames from the top, its v turned within it (only within it: turning the whole atlas mirrors the view).
  const at = (f: N, uv: N): N => {
    const c = TSL.clamp(uv, ATLAS_EDGE, 1 - ATLAS_EDGE);
    return TSL.vec2(f.x.add(c.x), f.y.add(1).sub(c.y)).div(n);
  };
  const inside = (uv: N): N => TSL.step(0, uv.x).mul(TSL.step(uv.x, 1)).mul(TSL.step(0, uv.y)).mul(TSL.step(uv.y, 1));
  // The atlas is drawn over a cleared (zero) background, so its mip levels hold colour and normal times
  // coverage: summed as they are and divided by the summed coverage, a small far copy keeps its colour.
  // A compressed one holds them straight: each read is taken times its coverage here.
  const compressed = atlas.target === null;
  const wa = wF.x.mul(inside(uvAf));
  const wb = wF.y.mul(inside(uvBf));
  const wc = wF.z.mul(inside(uvCf));
  const read = (t: THREE.Texture): [N, N, N] => [TSL.texture(t, at(faF, uvAf)), TSL.texture(t, at(fbF, uvBf)), TSL.texture(t, at(fcF, uvCf))];
  const [sa, sb, sc] = read(albedo);
  const cover = sa.a.mul(wa).add(sb.a.mul(wb)).add(sc.a.mul(wc));
  const [ka, kb, kc] = compressed ? [wa.mul(sa.a), wb.mul(sb.a), wc.mul(sc.a)] : [wa, wb, wc];
  const encoded = sa.rgb.mul(ka).add(sb.rgb.mul(kb)).add(sc.rgb.mul(kc)).div(cover.max(1e-4));
  material.colorNode = TSL.vec4(TSL.pow(TSL.clamp(encoded, 0, 1), TSL.vec3(2.2)), 1);
  (material as unknown as { opacityNode: N }).opacityNode = cover;
  // The normals' coverage is the albedo's (their own alpha is not cleared with them).
  const [na, nb, nc] = read(normals).map((n) => (compressed ? facingOf(n.rg) : n.rgb)) as [N, N, N];
  const facing = na.mul(ka).add(nb.mul(kb)).add(nc.mul(kc));
  const nLocal = TSL.normalize((compressed ? facing : facing.div(cover.max(1e-4)).mul(2).sub(1)).add(TSL.vec3(0, 1e-4, 0)));
  const nView = vC0U.xyz.mul(nLocal.x).add(vC1V.xyz.mul(nLocal.y)).add(vC2.mul(nLocal.z));
  (material as unknown as { normalNode: N }).normalNode = TSL.normalize(nView);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `impostor:${name}`;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  // Its material is its own: a project's material mapping never dresses it.
  mesh.userData[KEEP_MATERIAL_KEY] = true;
  return mesh;
}

/** Have the quad the sets draw read another atlas of its model, compressed or not (on another renderer, which builds its program anyway). */
function readAtlas(mesh: THREE.Mesh, atlas: ImpostorAtlas): void {
  const other = impostorMesh(atlas, '');
  const [to, from] = [mesh.material, other.material] as unknown as Record<string, N>[];
  for (const k of ['positionNode', 'colorNode', 'opacityNode', 'normalNode']) to![k] = from![k];
  (mesh.material as THREE.Material).needsUpdate = true;
  other.geometry.dispose();
  (other.material as THREE.Material).dispose();
}

/** Free a baked atlas and its quad's material and geometry. */
export function disposeImpostor(atlas: ImpostorAtlas, mesh: THREE.Mesh | null): void {
  if (atlas.target !== null) atlas.target.dispose();
  else for (const t of [atlas.albedo, atlas.normals]) t.dispose();
  if (mesh !== null) {
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  }
}

/** What the store needs from its host. */
export interface ImpostorStoreDeps {
  /** The page's renderer (null: none yet; the bake waits). */
  renderer(): ImpostorRenderer | null;
  /** The model (null while it loads; `onReady` then). */
  template(assetId: string, piece: string | undefined, onReady: () => void): ModelInstance | null;
  /** Dress the bake's meshes with the asset's materials; returns what takes them off. */
  dress?(root: THREE.Object3D, assetId: string): (() => void) | null;
  /**
   * Whether a texture of the materials worn under `root` is still on its way
   * (a bake then waits: drawn now, the atlas would keep the colour the
   * material has without it, white, for the page's life).
   */
  arriving?(root: THREE.Object3D): boolean;
  /** The bytes the page's atlases may take (the tier's `impostors` memory budget). */
  budgetBytes(): number;
  /** Who compresses the atlases a renderer has drawn (absent, or null for that renderer: they stay as drawn). */
  compressor?(renderer: ImpostorRenderer): Pick<ImpostorCompressor, 'ready' | 'compress'> | null;
  /** The clock a step is timed by (absent: `performance.now`). */
  now?(): number;
  /** A problem for the game's author (a model whose atlas does not fit the budget), once a model. */
  onProblem?(code: string, message: string): void;
}

/** What the store holds (diagnostics). */
export interface ImpostorStoreDiagnostics {
  baked: number;
  waiting: number;
  failed: number;
  /** Models whose atlas did not fit the budget (their far copies keep their last model level). */
  overBudget: number;
  /** The atlases' bytes on the GPU (with their mips; a bake under way counts whole), and the budget they are held to. */
  bytes: number;
  budgetBytes: number;
  /** The longest bake (ms on the main thread, its steps summed) and the longest step of any bake. */
  bakeMsMax: number;
  stepMsMax: number;
  /** The models baked as `assetId` or `assetId:piece`, each with its steps (frames it was drawn over). */
  steps: Record<string, number>;
  /** Frames a model's bake waited for its materials' textures (drawn then, its atlas would have lacked them). */
  texturesWaited: number;
  /** Sets drawing a quad now, summed over the models ({@link ImpostorStore.hold}). */
  held: number;
}

interface Entry {
  readonly assetId: string;
  readonly piece: string | undefined;
  state: 'waiting' | 'baking' | 'ready' | 'failed' | 'over';
  /** The model's meshes being baked (dressed), and what takes their materials off. */
  source: THREE.Object3D | null;
  undress: (() => void) | null;
  bake: ImpostorBake | null;
  atlas: ImpostorAtlas | null;
  mesh: THREE.Mesh | null;
  readonly waiters: Set<() => void>;
  /** Sets drawing its quad now ({@link ImpostorStore.hold}). */
  users: number;
  /** The author was told it did not fit (once a model, however often it is refused). */
  told: boolean;
}

const nameOf = (e: { assetId: string; piece: string | undefined }): string => `${e.assetId}${e.piece !== undefined ? `:${e.piece}` : ''}`;

/**
 * The page's impostors, one per model: baked when first asked for, once its
 * materials' textures are in, one model at a time and spread over frames
 * (`update`, before the frame's draw: the bake draws with the page's
 * renderer, at most the arbiter's `impostorBake` slice a frame), kept while
 * a set draws its quad or the page still asks for it (`update`'s `wanted`),
 * and let go after: a species whose model changes, or that goes, frees its
 * atlas. The atlases are held to the tier's memory budget: a model whose
 * atlas would pass it is not baked, and its far copies keep the model's last
 * level (a Problems line says so, once); it is tried again whenever one more
 * atlas fits (an atlas let go, a tier with more room). Another renderer (the
 * graphics device was lost) has none of the atlases: each is drawn again
 * into its own target, which the quads the sets hold go on reading.
 */
export class ImpostorStore {
  private readonly entries = new Map<string, Entry>();
  private bakeMsMax = 0;
  private stepMsMax = 0;
  private readonly steps: Record<string, number> = {};
  private texturesWaited = 0;
  /** The renderer the atlases are drawn on (null: none yet). */
  private by: ImpostorRenderer | null = null;
  /** Who compresses what it draws (undefined: not asked yet; null: nobody). */
  private compressor: ReturnType<NonNullable<ImpostorStoreDeps['compressor']>> | undefined;
  private readonly unregister: () => void;

  constructor(private readonly deps: ImpostorStoreDeps) {
    this.unregister = residentBytes.register('impostors', () => this.bytes());
  }

  /** The impostor quad of a model (null while it is baked, or when it cannot be: `onReady` once it is there). */
  get(assetId: string, piece: string | undefined, onReady: () => void): THREE.Mesh | null {
    const key = `${assetId}\u0000${piece ?? ''}`;
    let e = this.entries.get(key);
    if (e === undefined) this.entries.set(key, (e = { assetId, piece, state: 'waiting', source: null, undress: null, bake: null, atlas: null, mesh: null, waiters: new Set(), users: 0, told: false }));
    if (e.mesh === null && e.state !== 'failed') e.waiters.add(onReady);
    return e.mesh;
  }

  /**
   * A set draws `mesh` (a quad {@link get} gave): its atlas is kept until the
   * returned call says the set no longer does. A quad no longer the store's
   * (let go meanwhile) holds nothing.
   */
  hold(mesh: THREE.Mesh): () => void {
    const e = [...this.entries.values()].find((x) => x.mesh === mesh);
    if (e === undefined) return () => undefined;
    e.users += 1;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      e.users -= 1;
    };
  }

  /**
   * One step of the bake under way, or the start of the next model's whose
   * model has loaded and whose textures are in (call once a frame, outside
   * any draw); returns whether a bake drew this frame (more frames are
   * wanted while one is under way).
   */
  update(wanted?: (assetId: string, piece: string | undefined) => boolean): boolean {
    if (wanted !== undefined) this.letGo(wanted);
    const renderer = this.deps.renderer();
    if (renderer === null) return false;
    if (renderer !== this.by) this.drawAgain(renderer);
    let e = [...this.entries.values()].find((x) => x.state === 'baking');
    if (e === undefined) {
      // Atlases the page no longer asks for, still drawn by sets about to be made again (a species' model swapped):
      // the room they hold is coming, so a model that fits once they go waits for them instead of being refused.
      const leaving = wanted === undefined ? 0 : this.bytes((x) => !wanted(x.assetId, x.piece));
      for (const x of this.entries.values()) {
        if (x.state !== 'waiting' && x.state !== 'over') continue;
        // Room first: a model refused for it is tried again (dressed again) only once one more atlas fits. One drawn
        // again has its own.
        if (x.atlas === null && this.bytes() + impostorAtlasBytes() > this.deps.budgetBytes()) {
          if (x.state === 'waiting' && this.bytes() - leaving + impostorAtlasBytes() > this.deps.budgetBytes()) this.refuse(x);
          continue;
        }
        x.state = 'waiting';
        if (!this.dressed(x)) continue;
        if (this.deps.arriving?.(x.source!) === true) {
          this.texturesWaited += 1;
          continue;
        }
        e = x;
        break;
      }
      if (e === undefined) return false;
      try {
        e.bake = new ImpostorBake(e.source!, undefined, undefined, e.atlas?.target ?? null);
        // (Asked for with the first bake: its program is built while the views are drawn.)
        if (this.compressor === undefined) this.compressor = this.deps.compressor?.(renderer) ?? null;
        e.state = 'baking';
      } catch (err) {
        this.fail(e, err);
        return true;
      }
    }
    const bake = e.bake!;
    try {
      const slice = frameArbiter.grant('impostorBake');
      if (slice <= 0) return true;
      const now = this.deps.now ?? (() => performance.now());
      const t0 = now();
      const done = bake.step(renderer, slice, now);
      frameArbiter.took('impostorBake', now() - t0);
      this.stepMsMax = Math.max(this.stepMsMax, bake.stepMsMax);
      if (!done || this.compressor?.ready === false) return true;
      const before = e.atlas;
      e.atlas = this.kept(bake);
      if (e.mesh === null) e.mesh = impostorMesh(e.atlas, nameOf(e));
      else if (before !== null && before.albedo !== e.atlas.albedo) {
        // The sets go on drawing the same quad.
        readAtlas(e.mesh, e.atlas);
        disposeImpostor(before, null);
      }
      e.state = 'ready';
      this.bakeMsMax = Math.max(this.bakeMsMax, bake.ms);
      this.steps[nameOf(e)] = bake.steps;
      e.bake = null;
      this.undress(e);
      this.notify(e);
    } catch (err) {
      this.fail(e, err);
    }
    return true;
  }

  diagnostics(): ImpostorStoreDiagnostics {
    let baked = 0;
    let waiting = 0;
    let failed = 0;
    let overBudget = 0;
    let held = 0;
    for (const e of this.entries.values()) {
      held += e.users;
      if (e.state === 'ready') baked += 1;
      else if (e.state === 'waiting' || e.state === 'baking') waiting += 1;
      else if (e.state === 'over') overBudget += 1;
      else failed += 1;
    }
    const round = (ms: number): number => Math.round(ms * 100) / 100;
    return { baked, waiting, failed, overBudget, bytes: this.bytes(), budgetBytes: this.deps.budgetBytes(), bakeMsMax: round(this.bakeMsMax), stepMsMax: round(this.stepMsMax), steps: { ...this.steps }, texturesWaited: this.texturesWaited, held };
  }

  dispose(): void {
    this.unregister();
    const renderer = this.deps.renderer();
    for (const e of this.entries.values()) {
      if (e.bake !== null) {
        e.bake.release(renderer);
        this.dropBake(e);
      }
      if (e.atlas !== null) disposeImpostor(e.atlas, e.mesh);
      this.undress(e);
    }
    this.entries.clear();
  }

  /** A finished bake as it is kept: compressed where it can be, else as drawn. */
  private kept(bake: ImpostorBake): ImpostorAtlas {
    const drawn = bake.atlas();
    if (this.compressor == null) return drawn;
    const { width } = bake.target;
    const { albedo, normals } = this.compressor.compress(drawn.albedo, drawn.normals, width);
    bake.target.dispose();
    return { ...drawn, albedo, normals, target: null };
  }

  /** Let an entry's bake go, with what it draws into unless that is the atlas its quads read. */
  private dropBake(e: Entry): void {
    if (e.bake !== null && e.bake.target !== e.atlas?.target) e.bake.target.dispose();
    e.bake = null;
  }

  /** The atlases are blank on `renderer`: each waits to be drawn again, a bake under way from its first view. */
  private drawAgain(renderer: ImpostorRenderer): void {
    this.by = renderer;
    this.compressor = undefined;
    for (const e of this.entries.values()) {
      if (e.state !== 'ready' && e.state !== 'baking') continue;
      this.dropBake(e);
      e.state = 'waiting';
    }
  }

  /**
   * Let go of every model no set draws and `wanted` no longer names: a baked
   * one's atlas and quad are freed (its bytes leave the memory report), one
   * waiting or refused is forgotten. Asked for again, it is baked again.
   */
  private letGo(wanted: (assetId: string, piece: string | undefined) => boolean): void {
    for (const [key, e] of this.entries) {
      if (e.users > 0 || e.state === 'baking' || wanted(e.assetId, e.piece)) continue;
      if (e.atlas !== null) disposeImpostor(e.atlas, e.mesh);
      this.undress(e);
      this.entries.delete(key);
    }
  }

  /** The atlases' bytes on the GPU: every one made (a bake under way has made its target), or those `which` names. */
  private bytes(which: (e: Entry) => boolean = () => true): number {
    let bytes = 0;
    for (const e of this.entries.values()) {
      if (!which(e)) continue;
      const own = e.atlas?.target ?? null;
      const drawn = e.bake?.target ?? own;
      if (drawn !== null) bytes += impostorAtlasBytes(1, drawn.width);
      if (e.atlas !== null && own === null) bytes += compressedAtlasBytes((e.atlas.albedo.image as { width: number }).width);
    }
    return bytes;
  }

  /** The model's most detailed meshes in its own frame (shared geometry and materials), dressed as the copies are; false while it loads. */
  private dressed(e: Entry): boolean {
    if (e.source !== null) return true;
    const template = this.deps.template(e.assetId, e.piece, () => undefined);
    if (template === null) return false;
    template.glbRoot.updateMatrixWorld(true);
    const rootInverse = new THREE.Matrix4().copy(template.glbRoot.matrixWorld).invert();
    const source = new THREE.Group();
    const add = (mesh: THREE.Mesh): void => {
      const copy = new THREE.Mesh(mesh.geometry, mesh.material);
      copy.matrixAutoUpdate = false;
      copy.matrix.multiplyMatrices(rootInverse, mesh.matrixWorld);
      source.add(copy);
    };
    const walk = (node: THREE.Object3D): void => {
      const lod = node as THREE.LOD;
      if (lod.isLOD === true && lod.levels.length > 0) {
        lod.levels[0]!.object.traverse((o) => void ((o as THREE.Mesh).isMesh === true && add(o as THREE.Mesh)));
        return;
      }
      if ((node as THREE.Mesh).isMesh === true) add(node as THREE.Mesh);
      for (const c of node.children) walk(c);
    };
    walk(template.glbRoot);
    e.source = source;
    e.undress = this.deps.dress?.(source, e.assetId) ?? null;
    return true;
  }

  private undress(e: Entry): void {
    e.undress?.();
    e.undress = null;
    e.source = null;
  }

  private refuse(e: Entry): void {
    e.state = 'over';
    this.undress(e);
    // Its waiters stay: they are told when it is baked once there is room.
    if (e.told) return;
    e.told = true;
    const budget = this.deps.budgetBytes();
    this.deps.onProblem?.('impostor_budget', `The impostor of model "${nameOf(e)}" is not made: the impostors' atlases hold ${this.bytes()} of the ${budget} bytes this quality level gives them and one more takes ${impostorAtlasBytes()}; its far copies draw the model's last level instead`);
  }

  private fail(e: Entry, err: unknown): void {
    console.warn(`impostor of ${e.assetId}: ${err instanceof Error ? err.message : String(err)}; its copies keep their meshes`);
    e.state = 'failed';
    if (e.bake !== null) {
      e.bake.release(this.deps.renderer());
      this.dropBake(e);
    }
    this.undress(e);
    this.notify(e);
  }

  private notify(e: Entry): void {
    const waiters = [...e.waiters];
    e.waiters.clear();
    for (const w of waiters) w();
  }
}
