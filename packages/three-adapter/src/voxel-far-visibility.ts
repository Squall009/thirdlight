/**
 * The far bricks drawn as a visibility pass and one shade (WebGPU): the
 * march writes, per pixel, only what its hit is shaded from, into a target
 * of its own; one full-screen draw in the frame shades every far pixel
 * once from it, with the scene's lights, environment and fog, and writes
 * the hit's depth and motion. Where the march shaded each fragment itself,
 * every node box a ray met behind the first hit (the ground behind a ridge
 * is hit at once, inside its solid) paid the normal's six reads, the colour
 * and the lighting before the depth test threw it away.
 *
 * - **The pass.** The brick groups live in this pass's own scene. Right
 *   before the shade draws (its `onBeforeRender`, inside the frame's render,
 *   so the culled lists and the depth pyramid of the frame's first pass are
 *   ready), they are drawn into the target with the frame's camera: a node
 *   box a node, culled and depth-rejected as before, the nearest hit kept by
 *   the target's depth. The pictures of a split screen draw into the one
 *   target one after the other, each shaded before the next is drawn. The shade names the pass as its own
 *   (own-target-draw.ts), so a precompile of the shade builds the march's
 *   program too, for this scene and this target; the precompile itself
 *   draws nothing here.
 * - **The texel** ({@link packFarVisibility}): the hit's brick (its atlas
 *   region, a byte an axis in bricks), the hit in that brick's cells (12 bits
 *   an axis), its view depth, the face the ray entered the brick by (the
 *   normal where the field has no gradient) and whether the brick is a fine
 *   one (its samples hold look words, not colours); 0 where nothing was hit.
 *   One RGBA float texel, the integers exact in its 24-bit mantissas.
 * - **Fine hits** are textured as the near surface draws its own
 *   (voxel-far-fine-shade.ts), fading to the far palette's colour with
 *   distance; only their pixels pay the texture reads.
 * - **The shade** reads its own pixel's texel (no filtering: one texel is
 *   one pixel), places the hit on the pixel's ray at its depth, reads the
 *   normal and the colour from the atlas there, and is lit as a far draw:
 *   the standard material, the scene's lights and environment, the scene's
 *   fog at the hit's own depth. Its depth is the far draws' (behind the near
 *   field in its edge ring, voxel-far-common.ts) and its motion the hit's
 *   own, so the temporal upscale reprojects the far field by where the
 *   surface was, not where the box's back face was.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial, NodeMaterial } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { DISTANCE_BRICK_CELLS, FAR_BRICK_LIP_CELLS, VOXEL_SIZE_M, type FloatingOrigin } from '@thirdlight/voxel';

import { seenOf } from './aimed-camera';
import { INSTANCE_CULLER_KEY } from './attribute-instancing';
import { cameraRelative, cameraRelativeModelView } from './camera-relative';
import type { N } from './effects-tsl';
import { collectsDraws } from './node-builds';
import { drawIntoOwnTarget, OWN_PASS_KEY, type OwnPass, type OwnTargetRenderer } from './own-target-draw';
import { motionFrame, OWN_MOTION_KEY, worldMotion } from './motion-vectors';
import { AFTER_PYRAMID_KEY, wantPyramidPath } from './occlusion-passes';
import { drawInPart, textureSizeOf, type TargetRoom } from './picture-part';
import { oneByProgramKey, programKeyOf } from './program-warmer';
import { DECALS_REACH_KEY } from './projected-decals';
import { markOwnMatrices } from './scene-matrices';
import { texelTexture } from './texel-texture-node';
import { FAR_PAGE_CELLS, faceOfCode, INSIDE_FACE_CODE, type FarBrickTextures } from './voxel-far-brick-field';
import { farFragmentDepth, type FarCover } from './voxel-far-common';
import type { FarFineShade } from './voxel-far-fine-shade';
import { viewNumberOf } from './view-hidden';
import { VOLUME_READ_KEY } from './voxel-light-volume-layout';
import { LOCAL_LIGHTS_KEY } from './local-lights';
import type { FarLightUniforms } from './voxel-far-baked-light';
import { SUN_BAKED_KEY, SUN_FIELD_NORMAL_KEY } from './voxel-sun-field';
import { sceneOf } from './voxel-warm';

const TSL: N = TSLTyped;
const { Discard, Fn, If, cameraProjectionMatrixInverse, cameraViewMatrix, cameraWorldMatrix, clamp, context, dot, float, floor, int, ivec2, max, mod, normalize, positionGeometry, positionView, property, round, screenCoordinate, uniform, vec3, vec4 } = TSL;

/** The page flag for comparisons: `?farPass=direct` shades each brick fragment in the frame (the march's own shading) instead of the visibility pass. */
export const FAR_PASS_URL_PARAM = 'farPass';

/** Whether a page's query string leaves the far bricks on the visibility pass (anything but `direct`). */
export function farVisibilityFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(FAR_PASS_URL_PARAM) !== 'direct';
}

/** Where a hit's brick cells start in the texel (the box's lip on a node face and a cell of slack below 0). */
export const FAR_VIS_CELL_FROM = -(FAR_BRICK_LIP_CELLS + 1);
/** The span of brick cells the texel holds (from {@link FAR_VIS_CELL_FROM}). */
export const FAR_VIS_CELL_SPAN = DISTANCE_BRICK_CELLS + 2 * (FAR_BRICK_LIP_CELLS + 1);
/** Steps a hit's cell coordinate is held in (12 bits). */
export const FAR_VIS_CELL_STEPS = 4095;
/** A face code's place in the last float (above the third coordinate's 12 bits): a texel whose last float is below it holds no hit. */
export const FAR_VIS_FACE_SCALE = 4096;
const FACE_SCALE = FAR_VIS_FACE_SCALE;
/** What a fine brick's hit adds to its face code (face codes are 1–7). */
export const FAR_VIS_FINE_CODE = 8;

const NONE_BUILT: ReadonlySet<string> = new Set();

/** A far hit as the visibility texel holds it. */
export interface FarVisibilityHit {
  /** The hit's brick: its node's page and its place in the node ({@link farHitBrick}). */
  readonly brick: number;
  /** The hit in its brick's cells. */
  readonly at: readonly [number, number, number];
  /** Its view depth (metres, negative in front). */
  readonly viewZ: number;
  /** The face its ray entered the brick by: 1–6 (axis × 2 + 1, +1 on the positive side). */
  readonly face: number;
  /** Whether its brick is a fine one (absent: no). */
  readonly fine?: boolean;
}

/**
 * A hit's brick as the texel's first float names it (the CPU form of `FarBrickTextures.hitBrick`): its node's page
 * (its origin in pages, `dims` the page store's pages a side) and its place in the node (0–3 an axis).
 */
export function farHitBrick(page: readonly [number, number, number], cell: readonly [number, number, number], dims: readonly [number, number, number]): number {
  return (page[0] + dims[0] * (page[1] + dims[1] * page[2])) * FAR_PAGE_CELLS + cell[0] + 4 * cell[1] + 16 * cell[2];
}

/** {@link farHitBrick} back to its page (in pages) and its place in the node. */
export function farHitBrickOf(code: number, dims: readonly [number, number, number]): { page: [number, number, number]; cell: [number, number, number] } {
  const c = code % FAR_PAGE_CELLS;
  const lin = Math.floor(code / FAR_PAGE_CELLS);
  return { page: [lin % dims[0], Math.floor(lin / dims[0]) % dims[1], Math.floor(lin / (dims[0] * dims[1]))], cell: [c % 4, Math.floor(c / 4) % 4, Math.floor(c / 16)] };
}

const cellStep = (c: number): number => Math.round(Math.min(1, Math.max(0, (c - FAR_VIS_CELL_FROM) / FAR_VIS_CELL_SPAN)) * FAR_VIS_CELL_STEPS);
const stepCell = (q: number): number => (q / FAR_VIS_CELL_STEPS) * FAR_VIS_CELL_SPAN + FAR_VIS_CELL_FROM;

/** A hit as its texel (the CPU form of the march's output; the shade reads it back with {@link unpackFarVisibility}). */
export function packFarVisibility(h: FarVisibilityHit): [number, number, number, number] {
  if (h.face < 1 || h.face > 6) throw new RangeError(`far visibility: face ${h.face}`);
  if (!Number.isInteger(h.brick) || h.brick < 0 || h.brick >= 2 ** 24) throw new RangeError(`far visibility: brick ${h.brick}`);
  return [h.brick, cellStep(h.at[0]) * 4096 + cellStep(h.at[1]), h.viewZ, cellStep(h.at[2]) + FACE_SCALE * (h.face + (h.fine === true ? FAR_VIS_FINE_CODE : 0))];
}

/** A texel back to its hit (null: nothing hit there). */
export function unpackFarVisibility(t: readonly number[]): FarVisibilityHit | null {
  const w = t[3]!;
  if (w < FACE_SCALE) return null;
  const r = t[0]!;
  const xy = t[1]!;
  const code = Math.floor(w / FACE_SCALE);
  return { brick: r, at: [stepCell(Math.floor(xy / 4096)), stepCell(xy % 4096), stepCell(w % FACE_SCALE)], viewZ: t[2]!, face: code % FAR_VIS_FINE_CODE, ...(code >= FAR_VIS_FINE_CODE ? { fine: true } : {}) };
}

/** The march's output (TSL): `brick` its code (`FarBrickTextures.hitBrick`), `p` the hit in its cells, `face` its code, `fine` 1 for a fine brick (else 0). */
export function farVisibilityOutput(brick: N, p: N, viewZ: N, face: N, fine: N): N {
  const q = round(clamp(p.sub(FAR_VIS_CELL_FROM).div(FAR_VIS_CELL_SPAN), 0, 1).mul(FAR_VIS_CELL_STEPS));
  return vec4(round(brick), q.x.mul(4096).add(q.y), viewZ, q.z.add(face.add(fine.mul(FAR_VIS_FINE_CODE)).mul(FACE_SCALE)));
}

/**
 * The shade's read of a texel (TSL): the brick's node page and place in the node, its region (texels, from the
 * page), the hit in its cells, the view depth, the face's normal and whether it is fine.
 */
function readTexel(t: N, textures: FarBrickTextures): { page: N; cell: N; region: N; p: N; viewZ: N; face: N; inside: N; fine: N } {
  const { page, cell: brickCell } = textures.hitBrickOf(t.x);
  const cell = (q: N): N => q.div(FAR_VIS_CELL_STEPS).mul(FAR_VIS_CELL_SPAN).add(FAR_VIS_CELL_FROM);
  const p = vec3(cell(floor(t.y.div(4096))), cell(mod(t.y, 4096)), cell(mod(t.w, FACE_SCALE)));
  const coded = floor(t.w.div(FACE_SCALE)).toVar();
  const code = mod(coded, FAR_VIS_FINE_CODE).toVar();
  return { page, cell: brickCell, region: textures.regionOfEntry(textures.pageEntry(page, brickCell)), p, viewZ: t.z, face: faceOfCode(code), inside: code.equal(INSIDE_FACE_CODE), fine: coded.greaterThan(FAR_VIS_FINE_CODE - 0.5) };
}

/** What the pass draws with (three's WebGPU renderer). */
export interface FarVisibilityRenderer extends OwnTargetRenderer {
  getDrawingBufferSize(target: THREE.Vector2): THREE.Vector2;
  getClearColor(target: THREE.Color): THREE.Color;
  getClearAlpha(): number;
  setClearColor(color: THREE.ColorRepresentation, alpha?: number): void;
  autoClear: boolean;
  autoClearColor: boolean;
  autoClearDepth: boolean;
  autoClearStencil: boolean;
  render(scene: THREE.Object3D, camera: THREE.Camera): void;
}

/** Which of its frame's passes one is: its first, and its last (the first picture's, which every frame draws last); one picture's is both. */
export interface FramePass {
  readonly first: boolean;
  readonly last: boolean;
}

/** A material for the march into the visibility target: unlit, its output the texel. */
export function farVisibilityMaterial(): NodeMaterial {
  const m = new NodeMaterial();
  m.fog = false;
  m.lights = false;
  return m;
}

/** The far bricks' visibility pass and its shade. */
export class FarVisibility {
  /** The brick draws' own scene (the far view puts its brick groups in {@link root}). */
  readonly scene = new THREE.Scene();
  /** The brick groups' parent in {@link scene}: placed as the far view's root is. */
  readonly root = new THREE.Group();
  /** The full-screen shade in the frame. */
  readonly shade: THREE.Mesh;
  private readonly target = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  /** The far view's root rotation into the world (a brick's cells are its axes). */
  private readonly rootWorld = uniform(new THREE.Matrix4());
  /** A hit's world place this frame to its place on the last (a floating-origin re-base moves the far field's draws). */
  private readonly lastFromNow = uniform(new THREE.Matrix4());
  /** What the target's texture is made for: the frame's own, which the frame may draw part of (picture-part.ts), and the largest of its pictures'. */
  private readonly room: TargetRoom = { width: 1, height: 1 };
  /** The largest any picture of this frame has asked for so far. */
  private readonly asked: TargetRoom = { width: 1, height: 1 };
  /** The frame the last pass was drawn in ({@link motionFrame}). */
  private frame = -1;
  private readonly size = new THREE.Vector2();
  private readonly clear = new THREE.Color();
  private readonly lastRoot = new THREE.Matrix4();
  private readonly lastOrigin = new THREE.Vector3();
  private seen = false;
  /** Told after each pass, its target drawn (the visibility feedback reduces it then: voxel-far-feedback.ts). */
  onPass: ((renderer: FarVisibilityRenderer, target: THREE.RenderTarget, of: FramePass) => void) | null = null;
  private readonly scratch = new THREE.Matrix4();
  private readonly scratch2 = new THREE.Matrix4();
  /** Passes drawn. */
  passes = 0;

  constructor(
    textures: FarBrickTextures,
    cover: FarCover,
    /** The far view's root: the groups are placed as if below it. */
    private readonly source: THREE.Object3D,
    private readonly origin: FloatingOrigin,
    /** How fine bricks' hits are shaded (their samples hold look words). */
    private readonly fine: FarFineShade,
    /** The baked light over the bricks that have it. */
    baked: FarLightUniforms,
  ) {
    this.target.texture.colorSpace = THREE.NoColorSpace;
    drawInPart(this.target, this.room);
    this.scene.add(this.root);
    this.scene.matrixWorldAutoUpdate = false;
    this.root.matrixAutoUpdate = false;
    markOwnMatrices(this.root);
    const m = cameraRelative(new MeshStandardNodeMaterial());
    m.name = 'voxel far shade';
    m.metalness = 0;
    m.roughness = 1;
    // A plane in front of the camera (the mesh is placed at the camera): each pixel's ray, along which its hit lies.
    m.positionNode = Fn(() => {
      const p = cameraProjectionMatrixInverse.mul(vec4(positionGeometry.xy, 0.5, 1));
      return p.xyz.div(p.w);
    })();
    m.vertexNode = vec4(positionGeometry.xy, 0, 1);
    const vis = texelTexture(this.target.texture);
    const colourOut = property('vec3', 'farShadeColour');
    const glowOut = property('vec3', 'farShadeGlow');
    const normalOut = property('vec3', 'farShadeNormal');
    const hitViewZ = property('float', 'farShadeViewZ');
    const roughOut = property('float', 'farShadeRoughness');
    const aoOut = property('float', 'farShadeAo');
    const bakedOut = property('float', 'farShadeBaked');
    const sunOut = property('float', 'farShadeSun');
    const hitWorld = property('vec3', 'farShadeWorld');
    const hitView = property('vec3', 'farShadeView');
    const hitNormalWorld = property('vec3', 'farShadeNormalWorld');
    const rootWorld = this.rootWorld;
    const fineShade = this.fine;
    m.depthNode = Fn(() => {
      const t = vis.load(ivec2(int(screenCoordinate.x), int(screenCoordinate.y))).toVar();
      If(t.w.lessThan(FACE_SCALE - 0.5), () => {
        Discard();
      });
      const hit = readTexel(t, textures);
      const region = hit.region.toVar();
      const p = hit.p.toVar();
      hitViewZ.assign(hit.viewZ);
      // The pixel's ray (its plane point, view space) to the hit's depth.
      const ray = positionView.toVar();
      const view = ray.mul(hitViewZ.div(ray.z)).toVar();
      hitView.assign(view);
      hitWorld.assign(cameraWorldMatrix.mul(vec4(view, 1)).xyz);
      const shaded = textures.shade(region, p, hit.face, hit.inside, hit.page.toVar(), hit.cell.toVar());
      const normal = vec3(shaded.normal).toVar();
      colourOut.assign(shaded.colour);
      glowOut.assign(shaded.glow);
      roughOut.assign(1);
      aoOut.assign(1);
      bakedOut.assign(0);
      sunOut.assign(1);
      const open = vec3(shaded.open).toVar();
      // A fine brick's samples hold look words: its hit is textured (only these pixels read the texture sets).
      If(hit.fine, () => {
        const look = fineShade.shade({ region, p, n: normal, view, inside: hit.inside });
        colourOut.assign(look.colour);
        glowOut.assign(look.glow);
        normal.assign(look.normal);
        roughOut.assign(look.roughness);
        aoOut.assign(look.ao);
        // The light over a fine hit was baked at coarser samples: its own creases darken it as they do the live light.
        open.assign(vec3(look.colour).mul(look.ao));
      });
      hitNormalWorld.assign(normalize(rootWorld.mul(vec4(normal, 0)).xyz));
      // The baked light in place of the flat one (its corners are in it: the coarse colour's own darkening is left
      // out), added as what the surface sends back; the sun's share goes to its shadow, or, where the sun casts none,
      // takes away the part of its light that is shut out.
      If(baked.strength.greaterThan(0), () => {
        const l = textures.bakedLight(hit.page, hit.cell, p);
        const k = l.held.mul(baked.strength).toVar();
        bakedOut.assign(k);
        sunOut.assign(l.light.a);
        aoOut.mulAssign(k.oneMinus());
        const shut = baked.openSun.mul(max(dot(hitNormalWorld, baked.sunDir), 0)).mul(sunOut.oneMinus());
        glowOut.addAssign(open.mul(l.light.rgb.mul(baked.max)).sub(vec3(colourOut).mul(shut)).mul(k.div(Math.PI)));
      });
      normalOut.assign(normalize(cameraViewMatrix.mul(vec4(hitNormalWorld, 0)).xyz));
      return farFragmentDepth(cover.behindNear(hitWorld, hitViewZ, dot(normalOut, normalize(hitView))));
    })();
    m.colorNode = vec4(colourOut, 1);
    // The far glow, unlit (three adds the emissive after the light, so it reads what the depth stage wrote).
    m.emissiveNode = glowOut;
    m.normalNode = normalOut;
    m.roughnessNode = roughOut;
    m.aoNode = aoOut;
    // Fog at the hit's depth, not the plane's (three's fog reads the context's view depth where given), and every
    // light lit at the hit: three's analytic lights read the context's view position, its spot projections the world
    // one; the plane's position lies at the camera, kilometres from what the pixel shows.
    m.contextNode = context({ modelViewMatrix: cameraRelativeModelView, getViewZ: () => hitViewZ, positionView: hitView, positionWorld: hitWorld });
    m.userData[OWN_MOTION_KEY] = worldMotion(hitWorld, this.lastFromNow.mul(vec4(hitWorld, 1)).xyz);
    // The sun's shadow at the hit: its maps where they reach, the sun field's march past them (voxel-sun-field.ts),
    // from the hit's own normal.
    m.receivedShadowPositionNode = hitWorld;
    m.userData[SUN_FIELD_NORMAL_KEY] = hitNormalWorld;
    m.userData[SUN_BAKED_KEY] = { share: sunOut, weight: bakedOut };
    // Not the voxel light volume's read: it finds cells by the geometry's position (a quad's here), and past the
    // volume's windows it would keep the flat term anyway.
    m.userData[VOLUME_READ_KEY] = false;
    // Nor the clustered local lights: its hits lie past the near rings, beyond a local light's reach, and their lists,
    // light tables and shadow atlas would take three of the sixteen textures its fragment stage may sample.
    m.userData[LOCAL_LIGHTS_KEY] = 'none';
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
    quad.name = 'voxel-far shade';
    quad.frustumCulled = false;
    quad.matrixAutoUpdate = false;
    quad.matrixWorldAutoUpdate = false;
    quad.castShadow = false;
    quad.receiveShadow = true;
    quad.visible = false;
    // Drawn after the frame's depth pyramid (the march it starts reads it), in the frame's second pass.
    quad.userData[AFTER_PYRAMID_KEY] = true;
    // It goes where the camera goes, and what it shows is far from there: a mark the camera stands in is none of its.
    quad.userData[DECALS_REACH_KEY] = false;
    quad.userData[OWN_PASS_KEY] = { scene: this.scene, target: this.target, draws: (frame) => this.programs(frame) } satisfies OwnPass;
    quad.onBeforeRender = (renderer, scene, camera) => {
      quad.matrixWorld.copy(camera.matrixWorld);
      this.fine.frame(camera, this.source, this.origin);
      if (!collectsDraws(renderer)) this.draw(renderer as unknown as FarVisibilityRenderer, scene, camera);
    };
    this.shade = quad;
  }

  /** Bytes the target holds (the texel and its depth a pixel). */
  get gpuBytes(): number {
    const { width, height } = textureSizeOf(this.target);
    return width * height * (16 + 4);
  }

  /** The groups' world matrices again (the far view's root moved, or a group was placed). */
  sync(): void {
    if (this.root.matrixWorld.equals(this.source.matrixWorld)) return;
    this.root.matrixWorld.copy(this.source.matrixWorld);
    for (const c of this.root.children) c.updateMatrixWorld(true);
  }

  /** Shown while it has brick groups to draw. */
  update(): void {
    const shown = this.root.children.length > 0;
    // Asked for before its first draw: the march's program is built ahead of it, for the lists the culler draws it by.
    const scene = shown && !this.shade.visible ? sceneOf(this.shade) : null;
    if (scene !== null) wantPyramidPath(scene);
    this.shade.visible = shown;
  }

  /** The culler is the frame's scene's: the brick draws find it through their own scene. */
  private follow(frame: THREE.Object3D): void {
    this.scene.userData[INSTANCE_CULLER_KEY] = frame.userData[INSTANCE_CULLER_KEY];
  }

  /** One brick draw for each program they are drawn with. */
  private programs(frame: THREE.Object3D): THREE.Object3D[] {
    this.follow(frame);
    return oneByProgramKey(this.root.children as THREE.Mesh[], programKeyOf, NONE_BUILT);
  }

  /** The march into the target, for `camera` in the frame drawing into the renderer's target now. */
  private draw(r: FarVisibilityRenderer, scene: THREE.Object3D, camera: THREE.Camera): void {
    const now = r.getRenderTarget();
    if (now !== null) this.size.set(now.width, now.height);
    else r.getDrawingBufferSize(this.size);
    const w = Math.max(1, this.size.x);
    const h = Math.max(1, this.size.y);
    const made = now !== null ? textureSizeOf(now) : { width: w, height: h };
    const frame = motionFrame();
    const first = frame !== this.frame;
    this.frame = frame;
    if (first) {
      // A texture for the last frame's largest picture: made for each picture's own size it would be another at every pass.
      Object.assign(this.room, this.asked);
      this.asked.width = this.asked.height = 1;
      this.motion();
    }
    for (const side of ['width', 'height'] as const) {
      this.asked[side] = Math.max(this.asked[side], made[side]);
      this.room[side] = Math.max(this.room[side], made[side]);
    }
    this.target.setSize(w, h);
    seenOf(camera)?.cut(this.target);
    this.sync();
    this.follow(scene);
    if ((scene as THREE.Scene).overrideMaterial == null) wantPyramidPath(scene);
    r.getClearColor(this.clear);
    const alpha = r.getClearAlpha();
    const flags = [r.autoClear, r.autoClearColor, r.autoClearDepth, r.autoClearStencil] as const;
    r.setClearColor(0x000000, 0);
    r.autoClear = r.autoClearColor = r.autoClearDepth = true;
    r.autoClearStencil = false;
    try {
      drawIntoOwnTarget(r, this.target, () => {
        r.render(this.scene, camera);
        // The pass is submitted: what reads its target now runs after it on the GPU.
        this.onPass?.(r, this.target, { first, last: viewNumberOf(camera) === 0 });
      });
    } finally {
      [r.autoClear, r.autoClearColor, r.autoClearDepth, r.autoClearStencil] = flags;
      r.setClearColor(this.clear, alpha);
    }
    this.passes++;
  }

  /** The root's rotation and the last frame's place of this frame's world points (rolled once a frame, as object motion is). */
  private motion(): void {
    const root = this.source.matrixWorld;
    (this.rootWorld.value as THREE.Matrix4).extractRotation(root);
    const o = this.origin.origin;
    if (!this.seen) {
      this.lastRoot.copy(root);
      this.lastOrigin.set(o.x, o.y, o.z);
      this.seen = true;
    }
    // A fixed point's world place is root · (cell − origin) · size: last = lastRoot · (inverse(root) · now + (origin − lastOrigin) · size).
    const shift = this.scratch.makeTranslation((o.x - this.lastOrigin.x) * VOXEL_SIZE_M, (o.y - this.lastOrigin.y) * VOXEL_SIZE_M, (o.z - this.lastOrigin.z) * VOXEL_SIZE_M);
    (this.lastFromNow.value as THREE.Matrix4).copy(this.lastRoot).multiply(shift).multiply(this.scratch2.copy(root).invert());
    this.lastRoot.copy(root);
    this.lastOrigin.set(o.x, o.y, o.z);
  }

  dispose(): void {
    this.target.dispose();
    this.shade.geometry.dispose();
    (this.shade.material as THREE.Material).dispose();
  }
}
