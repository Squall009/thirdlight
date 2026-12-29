/**
 * Drawing effect particles — the Output blocks of a system as
 * three.js node materials, fed by either executor:
 *
 * - `CpuParticleSource`: the CPU evaluator's typed arrays copied each frame
 *   into instanced attributes (the living particles, back to front when the
 *   output blends with alpha);
 * - `GpuParticleSource`: the WebGPU executor's storage read in the vertex
 *   stage where its passes left it (in the order of its sort pass; dead slots
 *   collapse).
 *
 * Renderers: billboards (camera-facing, velocity-aligned or turning around
 * a fixed axis; flipbook frames over the life or at a frame rate; blending
 * modes; soft particles against the scene depth on WebGPU), mesh particles
 * (a model asset per particle, scaled by its size, upright or facing the way
 * it goes, its wings beating or its body waving: `effects-mesh-motion.ts`),
 * ribbons/trails (strips laid on the CPU, turned to the camera in the vertex
 * stage) and lights (a shared pool of point lights on the oldest
 * particles). Shading: built-in unlit or lit particle materials, or a
 * project material (its graph; the particle colour multiplies it).
 *
 * Every mesh here sits at the identity transform: the vertex stage computes
 * world positions (a local-space system through its origin matrix).
 *
 * Several pictures of one frame draw the same meshes: what is written here is
 * the same whoever looks, but for the order of the particles that blend
 * order-dependently (`fill`, the executor's sort), brought in line before
 * each picture.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { billboardAxes, flipbookFrame, flipbookRect, lightParticles, ribbonOrder, type CompiledNode, type SystemState } from '@thirdlight/effects';
import { LIGHT_LAYERS_ALL, lightLayerMaskOf } from '@thirdlight/project-model';

import { EffectLights, EffectLightSlot } from './effect-lights';
import type { GpuPlaySystem } from './effects-gpu-batch';
import { dressEffect, drawValue, EffectDrawValues, particleInPixels, particleNodes, particleGeometry, setDrawValues, storedKey, storedParticleNodes, takeParticles, type EffectDrawNodes, type EffectShapes, type ParticleAttributes, type ParticleData, type StoredParticles } from './effects-share';
import type { N } from './effects-tsl';
import { drawnAnew } from './first-draws';
import { frameDepth } from './frame-copy';
import { countBeats, measureBody, meshAxes, meshMotion, type MeshMotion, type MeshOrient } from './effects-mesh-motion';
import { GraphBank, textureShape } from './graph-share';
import { motionFrameSeconds, needsPreviousPlace, OWN_PREVIOUS_POSITION_KEY } from './motion-vectors';
import { isDrawnPart } from './pieces';
import { DECAL_LAYERS_KEY } from './projected-decals';
import { addLight } from './sprite-mark';
import { DRAWN_WITHIN_KEY } from './vertex-reach';
import { hideInViews } from './view-hidden';
import { VOLUME_PARTICLE_CENTRE_KEY, VOLUME_READ_KIND_KEY } from './voxel-light-volume-layout';

const TSL: N = TSLTyped;
const { float, vec2, vec3, vec4, select, varying } = TSL;

export interface ParticleSource {
  readonly kind: 'cpu' | 'gpu';
  readonly capacity: number;
  readonly space: 'local' | 'world';
  /** The particles' buffers, for the geometries that draw them (null: they are {@link stored}). */
  attributes(): ParticleAttributes | null;
  /** Where the graphics card's passes have them (null: they are on the geometries). */
  readonly stored: StoredParticles | null;
  /** Instances to draw this frame. */
  count(): number;
}

/** The CPU evaluator's particles as instanced attributes (refilled by `fill`). */
export class CpuParticleSource implements ParticleSource {
  readonly kind = 'cpu' as const;
  readonly capacity: number;
  readonly space: 'local' | 'world';
  readonly stored = null;
  private readonly attrs: ParticleAttributes;
  private order: number[] = [];

  constructor(readonly sys: SystemState) {
    this.capacity = sys.capacity;
    this.space = sys.program.space;
    // (Of three's static kind, as every buffer written here: a dynamic one is sent whole again for every picture that draws it.)
    const make = (): THREE.InstancedBufferAttribute => new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, this.capacity) * 4), 4);
    this.attrs = { posAge: make(), velLife: make(), color: make(), sizeRot: make() };
  }

  attributes(): ParticleAttributes {
    return this.attrs;
  }

  /** (All that live: they are filled in before they are drawn.) */
  count(): number {
    return this.sys.count;
  }

  /** Copy the living particles (back to front from `eye` when sorted; `toWorld` maps a local position). */
  fill(sorted: boolean, eye: THREE.Vector3, toWorld: THREE.Matrix4 | null): void {
    const s = this.sys;
    const n = s.count;
    const order = this.order;
    order.length = n;
    for (let i = 0; i < n; i++) order[i] = i;
    if (sorted && n > 1) {
      const d = new Float32Array(n);
      const v = new THREE.Vector3();
      for (let i = 0; i < n; i++) {
        v.set(s.position[i * 3]!, s.position[i * 3 + 1]!, s.position[i * 3 + 2]!);
        if (toWorld !== null) v.applyMatrix4(toWorld);
        d[i] = v.distanceToSquared(eye);
      }
      order.sort((a, b) => d[b]! - d[a]!);
    }
    const pa = this.attrs.posAge.array as Float32Array;
    const vl = this.attrs.velLife.array as Float32Array;
    const co = this.attrs.color.array as Float32Array;
    const sr = this.attrs.sizeRot.array as Float32Array;
    for (let k = 0; k < n; k++) {
      const i = order[k]!;
      pa[k * 4] = s.position[i * 3]!;
      pa[k * 4 + 1] = s.position[i * 3 + 1]!;
      pa[k * 4 + 2] = s.position[i * 3 + 2]!;
      pa[k * 4 + 3] = s.age[i]!;
      vl[k * 4] = s.velocity[i * 3]!;
      vl[k * 4 + 1] = s.velocity[i * 3 + 1]!;
      vl[k * 4 + 2] = s.velocity[i * 3 + 2]!;
      vl[k * 4 + 3] = s.lifetime[i]!;
      co[k * 4] = s.color[i * 4]!;
      co[k * 4 + 1] = s.color[i * 4 + 1]!;
      co[k * 4 + 2] = s.color[i * 4 + 2]!;
      co[k * 4 + 3] = s.color[i * 4 + 3]!;
      sr[k * 4] = s.size[i]!;
      sr[k * 4 + 1] = s.baseSize[i]!;
      sr[k * 4 + 2] = s.rotation[i]!;
      sr[k * 4 + 3] = s.random[i]!;
    }
    for (const a of Object.values(this.attrs)) {
      a.clearUpdateRanges();
      if (n > 0) a.addUpdateRange(0, n * 4);
      a.needsUpdate = true;
    }
  }
}

/** The WebGPU executor's particles (slot order from its sort pass when it has one). */
export class GpuParticleSource implements ParticleSource {
  readonly kind = 'gpu' as const;
  readonly capacity: number;
  readonly space: 'local' | 'world';
  readonly stored: StoredParticles;

  constructor(gpu: GpuPlaySystem) {
    this.capacity = gpu.capacity;
    this.space = gpu.program.space;
    this.stored = gpu;
  }

  attributes(): null {
    return null;
  }

  count(): number {
    return this.capacity;
  }
}

/** The nodes a draw of `src` reads its particles by, and what of them its shape's name says; `values` are told where they begin. */
function readParticles(src: ParticleSource, values: EffectDrawValues): { nodes(): ParticleData; key: string } {
  const { stored } = src;
  if (stored === null) return { nodes: particleNodes, key: '' };
  values.first = stored.state.first;
  values.firstOfOrder = stored.order?.first ?? 0;
  return { nodes: () => storedParticleNodes(stored), key: storedKey(stored) };
}

export interface DrawContext {
  /** WebGPU: soft particles read the scene depth. */
  webgpu: boolean;
  loadTexture(assetId: string): Promise<THREE.Texture | null>;
  loadModel(assetId: string): Promise<THREE.Object3D | null>;
  /** A project material's compiled material (null: none / not a graph or shader material yet). */
  projectMaterial(materialId: string): THREE.Material | null;
  /** The shared point-light pool. */
  lights: LightPool;
  /** The nodes the draws share. */
  shapes: EffectShapes;
}

/** An Output block drawn for one system of one playing effect. */
export interface OutputRenderer {
  readonly object: THREE.Object3D | null;
  /** Once per frame, after the step (CPU sources are already filled). */
  update(frame: FrameInfo): void;
  /** Whether it blends order-dependently (its source is sorted back to front). */
  readonly sorted: boolean;
  /** Whether it draws its source's buffers (a strip and a light read the particles themselves). */
  readonly drawsSource: boolean;
  dispose(): void;
}

export interface FrameInfo {
  /** Local → world of the effect (identity for world-space systems). */
  originMatrix: THREE.Matrix4;
  /** Some picture sees it; `leftOut`: those that do not (bits by their numbers). */
  visible: boolean;
  leftOut: number;
  /** Seconds the effect was stepped since its last frame (0 while paused). */
  seconds: number;
  /** An Output input read once per frame (its field or its wire; see `EffectInstance.outputInput`). */
  input(block: CompiledNode, key: string): number[];
}

const BLEND_SORTED = new Set(['alpha', 'premultiplied']);

/** Whether an output block blends order-dependently (alpha or premultiplied over). */
export function outputSorted(block: CompiledNode): boolean {
  if (block.type === 'output.light') return false;
  return BLEND_SORTED.has(String(block.fields['blend'] ?? 'alpha'));
}

/** An effect output's blend (`blend` field) on its material. */
export function applyBlend(m: THREE.Material, blend: string): void {
  m.transparent = blend !== 'opaque';
  m.depthWrite = blend === 'opaque';
  m.side = THREE.DoubleSide;
  // Both sides in one draw: three draws a two-sided thing that is seen through twice, its back faces first. A picture
  // that stands before the camera shows one of its sides, and of many small models the back faces of all would come
  // before the front ones of any.
  m.forceSinglePass = true;
  switch (blend) {
    case 'additive':
      addLight(m);
      break;
    case 'premultiplied':
      m.blending = THREE.CustomBlending;
      m.blendSrc = THREE.OneFactor;
      m.blendDst = THREE.OneMinusSrcAlphaFactor;
      break;
    case 'multiply':
      m.blending = THREE.CustomBlending;
      m.blendSrc = THREE.DstColorFactor;
      m.blendDst = THREE.OneMinusSrcAlphaFactor;
      break;
    case 'opaque':
      m.blending = THREE.NoBlending;
      m.alphaTest = 0.5;
      break;
    default:
      m.blending = THREE.NormalBlending;
  }
}

/**
 * A particle's vertex, `place`d round its `center` (world space); under
 * motion vectors its last place is round the centre a frame back along its
 * velocity (its turn and size as now; `before` asks for the shape it had).
 * Blended particles write no motion (`motion-vectors.ts`), so this serves
 * opaque ones.
 */
function withParticleMotion(center: N, velocity: N, place: (c: N, before: boolean) => N): N {
  return TSL.Fn((builder: unknown) => {
    if (needsPreviousPlace(builder)) TSL.positionPrevious.assign(place(center.sub(velocity.mul(motionFrameSeconds)), true));
    return place(center, false);
  })();
}

/** Camera axes in world space from the view matrix rows. */
function cameraAxes(): { right: N; up: N; forward: N } {
  const V = TSL.cameraViewMatrix;
  const right = vec3(V.element(0).x, V.element(1).x, V.element(2).x);
  const up = vec3(V.element(0).y, V.element(1).y, V.element(2).y);
  const back = vec3(V.element(0).z, V.element(1).z, V.element(2).z);
  return { right, up, forward: back.negate() };
}

/**
 * A particle material reads the light volume as a particle (when it is lit at all): once a vertex at `centre` (the
 * particle's centre in world space; absent: each vertex where it is), not once a pixel.
 */
function particleRead(m: THREE.Material, centre?: N): void {
  m.userData[VOLUME_READ_KIND_KEY] = 'particle';
  if (centre !== undefined) m.userData[VOLUME_PARTICLE_CENTRE_KEY] = centre;
}

/** The shading of a particle material: built-in unlit/lit, or a project material. */
function shadedMaterial(ctx: DrawContext, block: CompiledNode): { material: THREE.NodeMaterial; base: N | null; baseOpacity: N | null } {
  const shading = String(block.fields['shading'] ?? 'unlit');
  if (shading === 'material') {
    const src = ctx.projectMaterial(String(block.fields['material'] ?? ''));
    if (src !== null && (src as { isNodeMaterial?: boolean }).isNodeMaterial === true) {
      const m = (src as THREE.NodeMaterial).clone() as THREE.NodeMaterial;
      const own = m as unknown as { colorNode: N; opacityNode: N };
      return { material: m, base: own.colorNode ?? null, baseOpacity: own.opacityNode ?? null };
    }
  }
  if (shading === 'lit') {
    const m = new THREE.MeshStandardNodeMaterial();
    m.roughness = 1;
    m.metalness = 0;
    return { material: m, base: null, baseOpacity: null };
  }
  return { material: new THREE.MeshBasicNodeMaterial(), base: null, baseOpacity: null };
}

/** The nodes a particle material multiplies in (a project material's own), or null. */
interface ShadingBase {
  readonly base: N | null;
  readonly baseOpacity: N | null;
}

/** What a billboard's shader is written from. */
interface BillboardShape extends ShadingBase {
  readonly local: boolean;
  readonly orient: string;
  /** `none`, `overLife` or `fps`. */
  readonly flipbook: string;
  readonly blend: string;
  readonly soft: boolean;
  /** Shaded by light: it needs a normal. */
  readonly lit: boolean;
  /** The buffers its particles are read from (`readParticles`). */
  readonly from: string;
}

/** A billboard's nodes: everything one draw has of its own is read from the drawn object. */
function billboardNodes(o: BillboardShape, d: ParticleData, texture: THREE.Texture): EffectDrawNodes {
  const M = drawValue(new THREE.Matrix4(), (v) => v.origin);
  const center = o.local ? M.mul(vec4(d.posAge.xyz, 1)).xyz : d.posAge.xyz;
  const velW = o.local ? M.mul(vec4(d.velLife.xyz, 0)).xyz : d.velLife.xyz;
  const cam = cameraAxes();
  let right: N = cam.right;
  let up: N = cam.up;
  if (o.orient === 'velocity' || o.orient === 'axis') {
    const axis = drawValue(new THREE.Vector3(0, 1, 0), (v) => v.axis);
    const dirW = o.orient === 'velocity' ? velW : o.local ? M.mul(vec4(axis, 0)).xyz : axis;
    const lenDir = TSL.length(dirW);
    const upA = dirW.div(TSL.max(lenDir, 1e-12));
    const r = TSL.cross(upA, cam.forward);
    const lenR = TSL.length(r);
    const ok = lenDir.greaterThan(1e-6).and(lenR.greaterThan(1e-9));
    right = select(ok, r.div(TSL.max(lenR, 1e-12)), cam.right);
    up = select(ok, upA, cam.up);
  }
  const rot = d.sizeRot.z.mul(Math.PI / 180);
  const corner = TSL.positionGeometry.xy;
  const c = TSL.cos(rot);
  const s = TSL.sin(rot);
  const q = vec2(corner.x.mul(c).sub(corner.y.mul(s)), corner.x.mul(s).add(corner.y.mul(c))).mul(d.sizeRot.x);
  const position = withParticleMotion(center, velW, (at) => at.add(right.mul(q.x)).add(up.mul(q.y)));
  // (One for all of a picture's corners: handed on to its pixels.)
  const normal = o.lit ? TSL.normalize(TSL.cameraViewMatrix.mul(vec4(varying(TSL.cross(right, up)), 0)).xyz) : null;
  // A texture's first row is its picture's top (images and compressed files alike, none is flipped at the upload), and a plane's v runs up.
  const down = vec2(TSL.uv().x, float(1).sub(TSL.uv().y));
  // Flipbook frame (over the life or at a frame rate) → the UV rectangle (frames left→right, top→bottom).
  let uvNode: N = down;
  if (o.flipbook !== 'none') {
    const book = drawValue(new THREE.Vector3(1, 1, 0), (v) => v.flipbook);
    const cols = book.x;
    const rows = book.y;
    const frames = cols.mul(rows);
    const age = d.posAge.w;
    const life = d.velLife.w;
    const frame = o.flipbook === 'overLife' ? TSL.min(frames.sub(1), TSL.floor(TSL.clamp(select(life.greaterThan(0), age.div(life), float(1)), 0, 1).mul(frames))) : TSL.mod(TSL.floor(TSL.max(age, 0).mul(book.z)), frames);
    const col = TSL.mod(frame, cols);
    const row = TSL.mod(TSL.floor(frame.div(cols)), rows);
    uvNode = vec2(col.div(cols), row.div(rows)).add(down.div(vec2(cols, rows)));
  }
  const vColor = varying(d.color);
  const bank = new GraphBank();
  const texel = bank.node(texture).sample(varying(uvNode));
  const rgb = vColor.xyz.mul(texel.xyz);
  const alpha = vColor.w.mul(texel.w);
  const tinted = o.base !== null ? vec4(o.base).xyz.mul(rgb) : rgb;
  let opacity: N = alpha;
  if (o.baseOpacity !== null) opacity = opacity.mul(o.baseOpacity);
  // Soft particles (WebGPU): fade where the quad meets the scene, over the soft distance.
  if (o.soft) {
    const softness = drawValue(0.25, (v) => v.soft);
    const sceneZ = TSL.perspectiveDepthToViewZ(frameDepth().x, TSL.cameraNear, TSL.cameraFar);
    opacity = opacity.mul(TSL.clamp(TSL.positionView.z.sub(sceneZ).div(softness), 0, 1));
  }
  return { position, normal, color: vec4(o.blend === 'multiply' ? tinted.mul(alpha) : tinted, 1), opacity, centre: center, bank };
}

/** Billboards: one quad per particle. */
class BillboardRenderer implements OutputRenderer {
  readonly object: THREE.Mesh;
  readonly sorted: boolean;
  readonly drawsSource = true;
  private readonly material: THREE.NodeMaterial;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly values = new EffectDrawValues();
  private readonly shapes: EffectShapes;
  /** Its nodes' key (null: its own, made from a project material's). */
  private shape: string | null = null;
  private drawn = false;
  private disposed = false;

  constructor(private readonly src: ParticleSource, private readonly block: CompiledNode, ctx: DrawContext) {
    const f = block.fields;
    this.shapes = ctx.shapes;
    this.sorted = outputSorted(block);
    const { material, base, baseOpacity } = shadedMaterial(ctx, block);
    this.material = material;
    const cols = Math.max(1, Math.round(Number(f['columns'] ?? 1)));
    const rows = Math.max(1, Math.round(Number(f['rows'] ?? 1)));
    this.values.flipbook.set(cols, rows, Number(f['fps'] ?? 12));
    const shading = String(f['shading'] ?? 'unlit');
    const particles = readParticles(src, this.values);
    const shape: BillboardShape = {
      local: src.space === 'local',
      orient: String(f['orient'] ?? 'camera'),
      flipbook: cols * rows > 1 ? String(f['flipbook']) : 'none',
      blend: String(f['blend'] ?? 'alpha'),
      soft: f['soft'] === true && ctx.webgpu,
      lit: material instanceof THREE.MeshStandardNodeMaterial || shading === 'material',
      from: particles.key,
      base,
      baseOpacity,
    };
    const dress = (t: THREE.Texture): void => {
      const own = base !== null || baseOpacity !== null;
      const make = (): EffectDrawNodes => billboardNodes(shape, particles.nodes(), t);
      this.shape = own ? null : `billboard|${JSON.stringify(shape)}|${textureShape(t)}`;
      const nodes = this.shape === null ? make() : ctx.shapes.get(this.shape, make);
      material.userData[OWN_PREVIOUS_POSITION_KEY] = true;
      particleRead(material, nodes.centre);
      dressEffect(material, nodes, t);
    };
    dress(WHITE);
    loadInto(ctx, String(f['texture'] ?? ''), () => this.disposed, () => this.object, material, dress);
    applyBlend(material, shape.blend);
    this.geometry = particleGeometry(new THREE.PlaneGeometry(1, 1), src.attributes());
    this.object = new THREE.Mesh(this.geometry, material);
    this.object.frustumCulled = false;
    this.object.matrixAutoUpdate = false;
    this.object.name = `effect billboard ${block.id}`;
    setDrawValues(this.object, this.values);
  }

  update(frame: FrameInfo): void {
    this.values.origin.copy(frame.originMatrix);
    const axis = frame.input(this.block, 'axis');
    this.values.axis.set(axis[0] ?? 0, axis[1] ?? 1, axis[2] ?? 0);
    this.values.soft = Math.max(0.001, frame.input(this.block, 'softDistance')[0] ?? 0.25);
    const n = this.src.count();
    this.geometry.instanceCount = n;
    this.object.visible = frame.visible && n > 0;
    hideInViews(this.object, frame.leftOut);
    this.drawn ||= this.object.visible;
  }

  dispose(): void {
    this.disposed = true;
    this.object.removeFromParent();
    disposeParticleGeometry(this.geometry, this.src);
    this.shapes.retire(this.shape, this.material, this.drawn);
  }
}

/**
 * A 1×1 white texture: an untextured particle reads white. Filtered as images are, so what it is read by is what the
 * image that takes its place is (`textureShape`): one program before and after it loads.
 */
const WHITE = (() => {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
})();

/** Read a block's texture asset, then dress its material in it (nothing when it has none, or its draw ended first). */
function loadInto(ctx: DrawContext, assetId: string, ended: () => boolean, draw: () => THREE.Object3D, material: THREE.Material, dress: (t: THREE.Texture) => void): void {
  if (assetId === '') return;
  void ctx.loadTexture(assetId).then((t) => {
    if (t === null || ended()) return;
    t.colorSpace = THREE.SRGBColorSpace;
    dress(t);
    material.needsUpdate = true;
    drawnAnew(draw());
  });
}

/**
 * Say that what `root` draws of a play is within `box` (the world's). Its draws stand at the origin whatever their
 * particles do, and three puts what is see-through in order by where the middle of its geometry is: a play is as far
 * off as the middle of its box, and its draws keep their own order. A mark on a wall does not run over what flies past.
 */
export function placeEffectDraws(root: THREE.Object3D, box: THREE.Box3): void {
  root.traverse((o) => {
    const geometry = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (geometry === undefined) return;
    let within = o.userData[DRAWN_WITHIN_KEY] as THREE.Box3 | undefined;
    if (within === undefined) {
      within = new THREE.Box3();
      Object.assign(o.userData, { [DRAWN_WITHIN_KEY]: within, [DECAL_LAYERS_KEY]: 0 });
    }
    box.getBoundingSphere((geometry.boundingSphere ??= new THREE.Sphere()));
    within.copy(box);
  });
}

/** Dispose a draw's geometry, with the particle buffers on it. */
function disposeParticleGeometry(geometry: THREE.BufferGeometry, src: ParticleSource): void {
  geometry.dispose();
  // A kept material's render object still holds the geometry: not the particles' memory with it.
  if (src.stored === null) takeParticles(geometry);
}

/** What a mesh particle's shader is written from. */
interface MeshShape extends ShadingBase {
  readonly local: boolean;
  readonly orient: MeshOrient;
  readonly motion: MeshMotion;
  readonly particles: ParticleData;
}

/** A mesh particle's nodes: the model's own material (or `base`) under the particle's colour, standing and moving as its output says. */
function meshParticleNodes(o: MeshShape): EffectDrawNodes {
  const { local, base, baseOpacity } = o;
  const d = o.particles;
  // What its pixels work out of a particle they are given by its vertices.
  const seen = particleInPixels(d);
  const M = drawValue(new THREE.Matrix4(), (v) => v.origin);
  const center = local ? M.mul(vec4(d.posAge.xyz, 1)).xyz : d.posAge.xyz;
  const velocityOf = (p: ParticleData): N => (local ? M.mul(vec4(p.velLife.xyz, 0)).xyz : p.velLife.xyz);
  const velocity = velocityOf(d);
  const beat = drawValue(new THREE.Vector4(0, 0, 1, 0), (v) => v.beat);
  const beatBefore = drawValue(new THREE.Vector4(0, 0, 1, 0), (v) => v.beatBefore);
  const moved = (at: N, p = d): { position: N; normal: N } => meshMotion(o.motion, p, velocityOf(p), at, TSL.positionGeometry, TSL.normalGeometry);
  const vColor = varying(d.color);
  return {
    // Local → world scale of a local-space system (uniform scale assumed for the model).
    position: withParticleMotion(center, velocity, (at, before) => at.add(meshAxes(o.orient, d, velocity)(moved(before ? beatBefore : beat).position).mul(d.sizeRot.x))),
    normal: TSL.Fn(() => TSL.normalize(TSL.cameraViewMatrix.mul(vec4(meshAxes(o.orient, seen, velocityOf(seen))(moved(beat, seen).normal), 0)).xyz))(),
    color: vec4(vec4(base ?? TSL.materialColor).xyz.mul(vColor.xyz), 1),
    opacity: (baseOpacity ?? TSL.materialOpacity).mul(vColor.w),
    centre: center,
    bank: null,
  };
}

/** Mesh particles: every mesh of a model asset's nearest level drawn per particle. */
class MeshParticleRenderer implements OutputRenderer {
  readonly object = new THREE.Group();
  readonly sorted: boolean;
  readonly drawsSource = true;
  private readonly values = new EffectDrawValues();
  private readonly shapes: EffectShapes;
  private readonly orient: MeshOrient;
  private readonly motion: MeshMotion;
  /** The beats of its motion so far. */
  private beats = 0;
  private readonly parts: { mesh: THREE.Mesh; material: THREE.Material; shape: string | null; geometry: THREE.InstancedBufferGeometry }[] = [];
  private drawn = false;
  private disposed = false;

  constructor(private readonly src: ParticleSource, private readonly block: CompiledNode, ctx: DrawContext) {
    this.shapes = ctx.shapes;
    this.sorted = outputSorted(block);
    this.orient = block.fields['orient'] === 'velocity' ? 'velocity' : 'upright';
    const motion = block.fields['motion'];
    this.motion = motion === 'flap' || motion === 'swim' ? motion : 'none';
    this.object.name = `effect meshes ${block.id}`;
    this.object.matrixAutoUpdate = false;
    const model = String(block.fields['model'] ?? '');
    if (model === '') return;
    void ctx.loadModel(model).then((root) => {
      if (root === null || this.disposed) return;
      root.updateMatrixWorld(true);
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh !== true || !isDrawnPart(m, root)) return;
        const geometry = particleGeometry(m.geometry, this.src.attributes());
        geometry.applyMatrix4(m.matrixWorld);
        geometry.computeBoundingBox();
        const own = Array.isArray(m.material) ? m.material[0]! : m.material;
        const { material, shape } = this.material(ctx, own);
        const mesh = new THREE.Mesh(geometry, material);
        setDrawValues(mesh, this.values);
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        this.parts.push({ mesh, material, shape, geometry });
        this.object.add(mesh);
      });
      measureBody(this.parts.map((p) => p.geometry.boundingBox!), this.values.body);
    });
  }

  private material(ctx: DrawContext, own: THREE.Material): { material: THREE.NodeMaterial; shape: string | null } {
    const f = this.block.fields;
    const shading = String(f['shading'] ?? 'unlit');
    let m: THREE.NodeMaterial;
    let base: N | null = null;
    let baseOpacity: N | null = null;
    const project = shading === 'material' ? ctx.projectMaterial(String(f['material'] ?? '')) : null;
    if (project !== null && (project as { isNodeMaterial?: boolean }).isNodeMaterial === true) {
      m = (project as THREE.NodeMaterial).clone() as THREE.NodeMaterial;
      const n = m as unknown as { colorNode: N; opacityNode: N };
      if (n.colorNode) base = n.colorNode;
      if (n.opacityNode) baseOpacity = n.opacityNode;
    } else if (shading === 'lit') {
      m = new THREE.MeshStandardNodeMaterial();
      THREE.MeshStandardMaterial.prototype.copy.call(m, own as THREE.MeshStandardMaterial);
    } else {
      const b = new THREE.MeshBasicNodeMaterial();
      const src = own as THREE.MeshStandardMaterial;
      if (src.map) b.map = src.map;
      if (src.color) b.color.copy(src.color);
      b.vertexColors = src.vertexColors;
      m = b;
    }
    const particles = readParticles(this.src, this.values);
    const drawn: MeshShape = { local: this.src.space === 'local', orient: this.orient, motion: this.motion, particles: particles.nodes(), base, baseOpacity };
    const make = (): EffectDrawNodes => meshParticleNodes(drawn);
    const shape = base !== null || baseOpacity !== null ? null : `mesh|${drawn.local}|${drawn.orient}|${drawn.motion}|${particles.key}`;
    const nodes = shape === null ? make() : ctx.shapes.get(shape, make);
    m.userData[OWN_PREVIOUS_POSITION_KEY] = true;
    particleRead(m, nodes.centre);
    dressEffect(m, nodes, WHITE);
    applyBlend(m, String(f['blend'] ?? 'alpha'));
    // One material kept a program: the model's own values and maps are part of it.
    return { material: m, shape: shape === null ? null : `${shape}|${shading}|${String(f['blend'] ?? 'alpha')}|${own.uuid}` };
  }

  update(frame: FrameInfo): void {
    this.values.origin.copy(frame.originMatrix);
    if (this.motion !== 'none') {
      const one = (key: string): number => frame.input(this.block, key)[0] ?? 0;
      this.beats = countBeats(this.values, this.beats, { beats: one('beats'), amount: one('amount'), glide: one('glide'), seconds: frame.seconds });
    }
    const n = this.src.count();
    for (const p of this.parts) {
      p.geometry.instanceCount = n;
      hideInViews(p.mesh, frame.leftOut);
    }
    this.object.visible = frame.visible && n > 0;
    this.drawn ||= this.object.visible && this.parts.length > 0;
  }

  dispose(): void {
    this.disposed = true;
    this.object.removeFromParent();
    for (const p of this.parts) {
      disposeParticleGeometry(p.geometry, this.src);
      this.shapes.retire(p.shape, p.material, this.drawn);
    }
  }
}

/** A strip's vertex: which way the strip goes there, and how far to the side of its point it is (m; below 0: to the other side). */
const RIBBON_SIDE = 'stripSide';

/** A project material's own vertex stage (`move`), begun at `place`. */
const movedFrom = (place: N, move: N): N =>
  TSL.Fn(() => {
    TSL.positionLocal.assign(place);
    return move;
  })();

/**
 * A strip's nodes: its colour is its geometry's, and so is its line, widened to the side as the camera sees it (and
 * moved as its project material moves its vertices: `move`).
 */
function ribbonNodes(blend: string, lit: boolean, base: N | null, move: N | null, texture: THREE.Texture): EffectDrawNodes {
  const [point, along] = [TSL.positionGeometry, TSL.attribute(RIBBON_SIDE, 'vec4')];
  const across = TSL.cross(along.xyz, TSL.cameraPosition.sub(point));
  const l2 = TSL.dot(across, across);
  // (Seen along its own line it has no side: upward then.)
  const side = select(l2.lessThan(1e-12), vec3(0, 1, 0), across.mul(TSL.inverseSqrt(TSL.max(l2, 1e-12))));
  const place = point.add(side.mul(along.w));
  const bank = new GraphBank();
  const texel = bank.node(texture).sample(TSL.uv());
  const vc = TSL.attribute('color', 'vec4');
  const rgb = vc.xyz.mul(texel.xyz);
  const tinted = base !== null ? vec4(base).xyz.mul(rgb) : rgb;
  const alpha = vc.w.mul(texel.w);
  return { position: move === null ? place : movedFrom(place, move), normal: lit ? vec3(0, 0, 1) : null, color: vec4(blend === 'multiply' ? tinted.mul(alpha) : tinted, 1), opacity: alpha, centre: null, bank };
}

/**
 * Ribbons and trails (CPU particles): trail = a strip through each
 * particle's recorded positions (newest first, fading to the tail); ribbon =
 * one strip joining the particles in birth order. Strips face the camera
 * that draws them; width = the particle size × the block's width.
 */
class RibbonRenderer implements OutputRenderer {
  readonly object: THREE.Mesh;
  readonly sorted = false;
  readonly drawsSource = false;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.NodeMaterial;
  private readonly positions: Float32Array;
  private readonly sides: Float32Array;
  private readonly colors: Float32Array;
  private readonly uvs: Float32Array;
  private readonly indices: Uint32Array;
  private readonly maxPoints: number;
  private readonly shapes: EffectShapes;
  private shape: string | null = null;
  private drawn = false;
  private disposed = false;

  constructor(private readonly sys: SystemState, private readonly block: CompiledNode, ctx: DrawContext) {
    const trail = block.fields['mode'] !== 'ribbon';
    const segs = trail ? Math.max(2, sys.trailSegments) : 1;
    this.maxPoints = trail ? sys.capacity * segs : sys.capacity;
    const verts = this.maxPoints * 2;
    this.positions = new Float32Array(verts * 3);
    this.sides = new Float32Array(verts * 4);
    this.colors = new Float32Array(verts * 4);
    this.uvs = new Float32Array(verts * 2);
    this.indices = new Uint32Array(Math.max(1, this.maxPoints) * 6);
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute(RIBBON_SIDE, new THREE.BufferAttribute(this.sides, 4));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 4));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setIndex(new THREE.BufferAttribute(this.indices, 1));
    this.geometry.setDrawRange(0, 0);
    const { material, base } = shadedMaterial(ctx, block);
    const move: N | null = material.positionNode ?? null;
    this.material = material;
    this.shapes = ctx.shapes;
    const blend = String(block.fields['blend'] ?? 'alpha');
    const lit = material instanceof THREE.MeshStandardNodeMaterial;
    const dress = (t: THREE.Texture): void => {
      const make = (): EffectDrawNodes => ribbonNodes(blend, lit, base, move, t);
      this.shape = base !== null || String(block.fields['shading']) === 'material' ? null : `ribbon|${blend}|${lit}|${textureShape(t)}`;
      const nodes = this.shape === null ? make() : ctx.shapes.get(this.shape, make);
      dressEffect(material, nodes, t);
    };
    dress(WHITE);
    loadInto(ctx, String(block.fields['texture'] ?? ''), () => this.disposed, () => this.object, material, dress);
    particleRead(material);
    applyBlend(material, blend);
    this.object = new THREE.Mesh(this.geometry, material);
    this.object.frustumCulled = false;
    this.object.matrixAutoUpdate = false;
    this.object.name = `effect ribbon ${block.id}`;
  }

  update(frame: FrameInfo): void {
    const s = this.sys;
    const width = frame.input(this.block, 'width')[0] ?? 1;
    const M = s.program.space === 'local' ? frame.originMatrix : null;
    const trail = this.block.fields['mode'] !== 'ribbon';
    const strips: { points: THREE.Vector3[]; colors: number[][]; widths: number[] }[] = [];
    const pointOf = (x: number, y: number, z: number): THREE.Vector3 => {
      const v = new THREE.Vector3(x, y, z);
      return M !== null ? v.applyMatrix4(M) : v;
    };
    if (trail && s.trail !== null && s.trailCount !== null) {
      const S = s.trailSegments;
      for (let i = 0; i < s.count; i++) {
        const n = s.trailCount[i]!;
        if (n < 1) continue;
        const points = [pointOf(s.position[i * 3]!, s.position[i * 3 + 1]!, s.position[i * 3 + 2]!)];
        for (let k = 0; k < n; k++) points.push(pointOf(s.trail[(i * S + k) * 3]!, s.trail[(i * S + k) * 3 + 1]!, s.trail[(i * S + k) * 3 + 2]!));
        const c = [s.color[i * 4]!, s.color[i * 4 + 1]!, s.color[i * 4 + 2]!, s.color[i * 4 + 3]!];
        // Fading to the tail: alpha × (1 − k / n).
        const colors = points.map((_, k) => [c[0]!, c[1]!, c[2]!, c[3]! * (1 - k / points.length)]);
        strips.push({ points, colors, widths: points.map(() => s.size[i]! * width) });
      }
    } else {
      const order = ribbonOrder(s);
      if (order.length >= 2) {
        strips.push({
          points: order.map((i) => pointOf(s.position[i * 3]!, s.position[i * 3 + 1]!, s.position[i * 3 + 2]!)),
          colors: order.map((i) => [s.color[i * 4]!, s.color[i * 4 + 1]!, s.color[i * 4 + 2]!, s.color[i * 4 + 3]!]),
          widths: order.map((i) => s.size[i]! * width),
        });
      }
    }
    let v = 0;
    let idx = 0;
    const tangent = new THREE.Vector3();
    for (const st of strips) {
      const n = st.points.length;
      if (n < 2 || v + n * 2 > this.maxPoints * 2) continue;
      const first = v;
      for (let k = 0; k < n; k++) {
        const p = st.points[k]!;
        const a = st.points[Math.max(0, k - 1)]!;
        const b = st.points[Math.min(n - 1, k + 1)]!;
        tangent.subVectors(b, a);
        const half = (st.widths[k] ?? 0.1) / 2;
        const c = st.colors[k]!;
        for (let e = 0; e < 2; e++) {
          p.toArray(this.positions, v * 3);
          tangent.toArray(this.sides, v * 4);
          this.sides[v * 4 + 3] = e === 0 ? half : -half;
          this.colors.set([c[0]!, c[1]!, c[2]!, c[3]!], v * 4);
          this.uvs[v * 2] = k / (n - 1);
          this.uvs[v * 2 + 1] = e;
          v += 1;
        }
      }
      for (let k = 0; k < n - 1; k++) {
        const a = first + k * 2;
        this.indices.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], idx);
        idx += 6;
      }
    }
    for (const name of ['position', RIBBON_SIDE, 'color', 'uv']) {
      const a = this.geometry.getAttribute(name) as THREE.BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, v * a.itemSize);
      a.needsUpdate = true;
    }
    const ix = this.geometry.getIndex()!;
    ix.clearUpdateRanges();
    ix.addUpdateRange(0, idx);
    ix.needsUpdate = true;
    this.geometry.setDrawRange(0, idx);
    hideInViews(this.object, frame.leftOut);
    this.object.visible = frame.visible && idx > 0;
    this.drawn ||= this.object.visible;
  }

  dispose(): void {
    this.disposed = true;
    this.object.removeFromParent();
    this.geometry.dispose();
    this.shapes.retire(this.shape, this.material, this.drawn);
  }
}

/**
 * The effects' lights: one `EffectLights` pool (`effect-lights.ts`) the
 * light clusters list, added before the first frame of a game whose effects
 * emit light (`reserve`), so the clustered lights' node is in the lit
 * programs from the start and the first effect light builds nothing. Each
 * frame the slots are filled from the oldest particles of the light
 * renderers in play order; the pool grows to whatever they ask for (no
 * count: the clusters' budget is memory). A game without light-emitting
 * effects carries no pool.
 */
export class LightPool {
  private group: EffectLights | null = null;
  private used = 0;
  constructor(private readonly scene: THREE.Object3D) {}
  /**
   * Add the pool to the scene (once), able to shade what `defs`' light
   * outputs ask for (layer masks). A later call with definitions asking for
   * more widens the abilities: the lit programs are built again once (an edit
   * in the editor; a game's definitions are known before its first frame).
   */
  reserve(defs: readonly EffectLightDefLike[] = []): void {
    if (this.group === null) {
      this.group = new EffectLights();
      this.scene.add(this.group);
    }
    const a = this.group.abilities;
    for (const d of defs) for (const s of d.systems) for (const n of s.graph.nodes) {
      if (n.type !== 'output.light') continue;
      if (lightOutputSettings(n.data ?? {}).mask !== LIGHT_LAYERS_ALL) a.layered = true;
    }
  }
  /** The pool's object in the scene (null before `reserve`). */
  get object(): EffectLights | null {
    return this.group;
  }
  begin(): void {
    this.used = 0;
  }
  /** The next slot (null when the pool was never reserved: adding it now would build the lit programs again). */
  take(): EffectLightSlot | null {
    if (this.group === null) return null;
    const l = this.group.slot(this.used);
    l.mask = LIGHT_LAYERS_ALL;
    this.used += 1;
    return l;
  }
  end(): void {
    if (this.group !== null) this.group.count = this.used;
  }
  get active(): number {
    return this.used;
  }
  /** Slots the pool holds (0 before `reserve`; it grows with the lights asked for). */
  get size(): number {
    return this.group?.slots.length ?? 0;
  }
  dispose(): void {
    if (this.group === null) return;
    this.group.dispose();
    this.group = null;
  }
}

/** What the pool needs of an effect definition (project-model `EffectDef`). */
export interface EffectLightDefLike {
  readonly systems: readonly { readonly graph: { readonly nodes: readonly { readonly type: string; readonly data?: Readonly<Record<string, unknown>> }[] } }[];
}

/** A Lights output's layer mask (absent or invalid: every layer). */
export function lightOutputSettings(fields: Readonly<Record<string, unknown>>): { mask: number } {
  const m = fields['lightMask'];
  return { mask: lightLayerMaskOf(typeof m === 'number' ? Math.round(m) : m) };
}

/** Lights (CPU particles): the oldest living particles, up to the block's max, coloured by the particle. */
class LightRenderer implements OutputRenderer {
  readonly object = null;
  readonly sorted = false;
  readonly drawsSource = false;
  private readonly mask: number;
  constructor(private readonly sys: SystemState, private readonly block: CompiledNode, private readonly pool: LightPool) {
    ({ mask: this.mask } = lightOutputSettings(block.fields));
  }
  update(frame: FrameInfo): void {
    // A light in no layer lights nothing: it takes no slot.
    if (!frame.visible || this.mask === 0) return;
    const s = this.sys;
    const max = Math.round(Number(this.block.fields['maxLights'] ?? 4));
    const intensity = frame.input(this.block, 'intensity')[0] ?? 1;
    const range = frame.input(this.block, 'range')[0] ?? 2;
    const M = s.program.space === 'local' ? frame.originMatrix : null;
    for (const i of lightParticles(s, max)) {
      const l = this.pool.take();
      if (l === null) return;
      l.position.set(s.position[i * 3]!, s.position[i * 3 + 1]!, s.position[i * 3 + 2]!);
      if (M !== null) l.position.applyMatrix4(M);
      l.color.setRGB(s.color[i * 4]!, s.color[i * 4 + 1]!, s.color[i * 4 + 2]!, THREE.LinearSRGBColorSpace);
      l.intensity = intensity * s.color[i * 4 + 3]!;
      l.distance = range;
      l.mask = this.mask;
    }
  }
  dispose(): void {}
}

/** The renderer of one Output block (null for a block this source cannot draw). */
export function createOutputRenderer(block: CompiledNode, src: ParticleSource, cpu: SystemState | null, ctx: DrawContext): OutputRenderer | null {
  switch (block.type) {
    case 'output.billboard':
      return new BillboardRenderer(src, block, ctx);
    case 'output.mesh':
      return new MeshParticleRenderer(src, block, ctx);
    case 'output.ribbon':
      return cpu !== null ? new RibbonRenderer(cpu, block, ctx) : null;
    case 'output.light':
      return cpu !== null ? new LightRenderer(cpu, block, ctx.lights) : null;
    default:
      return null;
  }
}

// Re-exported for tests: the output maths the renderers follow.
export { billboardAxes, flipbookFrame, flipbookRect };

/** Whether an effect has a light output (its plays need the light pool). */
export function emitsLight(def: { readonly systems: readonly { readonly graph: { readonly nodes: readonly { readonly type: string }[] } }[] }): boolean {
  return def.systems.some((s) => s.graph.nodes.some((n) => n.type === 'output.light'));
}
