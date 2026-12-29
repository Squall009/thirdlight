/**
 * The foliage shader type's vertex stage: the wind bends a plant.
 *
 * COLOR_0 is data (R bend weight root→tip, G phase, B flutter, A thinness:
 * a small translucency term). The bend is the wind field's strength (gusts
 * included) where the vertex stands, times its bend weight squared, times
 * its height above the plant's root (a GPU copy's place, an instance's
 * origin, else the object's), so tall grass and scaled-up copies bend
 * further than short ones. A mesh without COLOR_0 sways by its height share
 * of the first metre instead. On top of the wind, the plant gives way to what
 * presses into the interaction field at the foot of the vertex's stem
 * (`plant-stems.ts`): each stem leans as one and turns about its foot by its
 * weights, so what it carries keeps its shape (`interaction-field.ts`; WebGL 2
 * runs no field and bends round the view's few subjects instead,
 * `subject-bend.ts`). Both faces are shaded with the model's normal (no turn
 * on a back face). A draw marked as lying wholly past the material's
 * `windDistance` (a plant's far level, `wind-reach.ts`) builds no wind term at
 * all.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import type { MeshStandardNodeMaterial, NodeBuilder } from 'three/webgpu';

import type { N } from './effects-tsl';
import { carryGraphOnClone, drawThroughBank, GraphBank } from './graph-share';
import { OBJECT_FRAME_KEY } from './static-merge';
import { declareVertexReach } from './vertex-reach';
import { needsPreviousPlace, OWN_PREVIOUS_POSITION_KEY } from './motion-vectors';
import type { InteractionField } from './interaction-field';
import { copyBend, copyPoint, copyRoot, copySurface, ROOT_COLOUR_KEY } from './node-materials';
import { FOLIAGE_FALLBACK_HEIGHT_M, PLANT_STEM_ATTRIBUTE } from './plant-stems';
import type { EyeNodes } from './view-eyes';
import type { WindField } from './wind-field';
import { TRIM_DATA_ATTRIBUTE } from './trim-data-attribute';
import { WIND_REACH_KEY, WIND_STILL_ATTRIBUTE } from './wind-reach';

/**
 * The foliage shader's sway: metres a vertex bends by at full strength and bend, the share of that it sags, and
 * metres it flutters along its normal. Its reach (how far a vertex may move, which occlusion culling's bounds take)
 * is worked out from the same numbers.
 */
const FOLIAGE_BEND_M = 0.12;
const FOLIAGE_SAG = 0.35;
const FOLIAGE_FLUTTER_M = 0.015;
/** A vertex this near its copy's root (m) is one of a copy left out (its placement puts them all there), or holds still. */
const LEFT_OUT_M = 1e-4;

/** A mesh's height and half its width in the world (its geometry's bounds times its world scale): the most a vertex stands above its root and beside its stem's foot. */
function meshSize(mesh: THREE.Mesh): { tall: number; across: number } {
  const g = mesh.geometry;
  if (g.boundingBox === null) g.computeBoundingBox();
  const b = g.boundingBox!;
  const e = mesh.matrixWorld.elements;
  return { tall: Math.max(0, b.max.y - Math.min(0, b.min.y)) * Math.hypot(e[4]!, e[5]!, e[6]!), across: Math.hypot((b.max.x - b.min.x) * Math.hypot(e[0]!, e[1]!, e[2]!), (b.max.z - b.min.z) * Math.hypot(e[8]!, e[9]!, e[10]!)) / 2 };
}

/** The library's shared uniforms the foliage reads: the clock (and its value a frame ago) and the view's eyes. */
export interface FoliageGlobals {
  readonly time: N;
  /** The clock as the last frame drawn read it: the sway's previous place, for motion vectors. */
  readonly timePrevious: N;
  readonly eyes: EyeNodes;
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** COLOR_0 as data (a missing attribute reads (0, 0, 0, 1), as WebGL's default vertex attribute does). */
const vertexData = TSL.Fn((builder: NodeBuilder) => ((builder as unknown as { geometry: THREE.BufferGeometry }).geometry.hasAttribute('color') ? TSL.attribute('color', 'vec4') : TSL.vec4(0, 0, 0, 1)));

/** Whether a program is built for three's WebGL 2 backend (no compute: the interaction field never runs there, its subjects' push does). */
const webglBuild = (builder: NodeBuilder): boolean => (builder as unknown as { renderer?: { backend?: { isWebGLBackend?: boolean } } }).renderer?.backend?.isWebGLBackend === true;

/** Whether the drawn geometry carries COLOR_0 (the wind's weights). */
const hasVertexData = (builder: NodeBuilder): boolean => (builder as unknown as { geometry: THREE.BufferGeometry }).geometry.hasAttribute('color');

/**
 * The foot (world) of the stem a vertex belongs to and how high the stem stands (m; under 0: a wide one, 0: a crown), as
 * `plant-stems.ts` worked them out. A mesh without stems (no model's) is a crown: it gives way where it is touched.
 */
function stemOf(builder: NodeBuilder, world: N, root: N): { foot: N; stand: N } {
  if (!(builder as unknown as { geometry: THREE.BufferGeometry }).geometry.hasAttribute(PLANT_STEM_ATTRIBUTE)) return { foot: TSL.vec3(world.x, root.y, world.z), stand: TSL.float(0) };
  const stem = TSL.attribute(PLANT_STEM_ATTRIBUTE, 'vec4');
  const at = (p: N): N => TSL.modelWorldMatrix.mul(TSL.vec4(copyPoint(builder, p) as N, 1)).xyz;
  const foot = at(stem.xyz).toVar();
  // As high as the copy is scaled.
  const high = TSL.distance(at(stem.xyz.add(TSL.vec3(0, stem.w, 0))), foot);
  return { foot, stand: high.mul(TSL.sign(stem.w)) };
}

/** The nodes a material library's foliage materials share, by its wind field: a set without and one with a root colour (made when first worn). */
const nodesOf = new WeakMap<WindField, Map<boolean, FoliageNodes>>();

interface FoliageNodes {
  readonly bank: GraphBank;
  readonly position: N;
  readonly normal: N;
  readonly emissive: N;
  readonly color: N;
  readonly ao: N;
}

/** What differs between two foliage materials' programs' inputs: read from the drawn material, never written in a shader. */
const foliageValues = (p: Readonly<Record<string, unknown>>) => ({
  bend: num(p['windBend'], 1),
  flutter: num(p['windFlutter'], 1),
  flutterFreq: num(p['flutterFrequency'], 6),
  subsurface: num(p['subsurface'], 0.3),
  // Wind only near the camera (0: everywhere): past it a vertex skips the wind's work and stands still.
  windDistance: num(p['windDistance'], 0),
  rootColour: Math.min(1, Math.max(0, num(p['rootColour'], 0))),
  rootColourHeight: Math.min(1, Math.max(0.01, num(p['rootColourHeight'], 0.4))),
});

/** Whether {@link installFoliage} made `m` a foliage material. */
export const isFoliage = (m: THREE.Material): boolean => m.userData[WIND_REACH_KEY] !== undefined;

/**
 * Make `m` a foliage material. Every plant of one library (its clock, wind and interaction field) draws
 * through the same nodes, its own numbers read as it is drawn, so a world of plants builds one program a pass and
 * vertex layout instead of one a plant.
 */
export function installFoliage(m: THREE.MeshStandardMaterial, p: Readonly<Record<string, unknown>>, g: FoliageGlobals, windField: WindField, field: InteractionField): void {
  const values = foliageValues(p);
  const rooted = values.rootColour > 0;
  let cache = nodesOf.get(windField);
  if (cache === undefined) nodesOf.set(windField, (cache = new Map()));
  let nodes = cache.get(rooted);
  if (nodes === undefined) cache.set(rooted, (nodes = foliageNodes(g, windField, field, rooted)));
  const nm = m as unknown as MeshStandardNodeMaterial;
  // The height above the root reads the object's own frame: never merged into world space with others.
  m.userData[OBJECT_FRAME_KEY] = true;
  // The draws of a plant's levels read it to tell whether a level lies wholly past the reach.
  m.userData[WIND_REACH_KEY] = values.windDistance;
  // Motion vectors: the sway's own motion is the offset now against the offset at the last frame's clock (the wind
  // field and the interaction field's push read as they are now: they change slowly against the sway).
  m.userData[OWN_PREVIOUS_POSITION_KEY] = true;
  if (rooted) m.userData[ROOT_COLOUR_KEY] = true;
  nm.positionNode = nodes.position as unknown as MeshStandardNodeMaterial['positionNode'];
  nm.normalNode = nodes.normal as unknown as MeshStandardNodeMaterial['normalNode'];
  nm.emissiveNode = nodes.emissive as unknown as MeshStandardNodeMaterial['emissiveNode'];
  nm.colorNode = nodes.color as unknown as MeshStandardNodeMaterial['colorNode'];
  nm.aoNode = nodes.ao as unknown as MeshStandardNodeMaterial['aoNode'];
  drawThroughBank(m, nodes.bank, [], values);
  carryGraphOnClone(m);
  // The most the sway moves a vertex now (occlusion culling grows the draw's bounds by it): every factor at
  // its largest (COLOR_0 at 1, the sway's sine at 1, the strongest wind the field holds, the wind near, the mesh's
  // full height above its root), the sag and the flutter added. A draw past the wind's reach moves only by the field.
  declareVertexReach(m, (mesh) => {
    const size = mesh === undefined ? { tall: 0, across: 0 } : meshSize(mesh);
    const tall = Math.max(FOLIAGE_FALLBACK_HEIGHT_M, size.tall);
    const pushed = field.reach(tall, size.across);
    if (mesh?.geometry.hasAttribute(WIND_STILL_ATTRIBUTE) === true) return pushed;
    const wind = windField.maxAmount();
    const sway = wind * Math.max(0, values.bend) * FOLIAGE_BEND_M * tall * Math.hypot(1, FOLIAGE_SAG);
    return sway + Math.max(0, values.flutter) * FOLIAGE_FLUTTER_M * (wind + 0.5) + pushed;
  });
}

/** The foliage shader's nodes, its numbers read from the material drawn. */
function foliageNodes(g: FoliageGlobals, windField: WindField, field: InteractionField, rooted: boolean): FoliageNodes {
  const bank = new GraphBank();
  // The bend is the wind field's strength (gusts included) times the vertex's bend weight (COLOR_0 R, squared)
  // times its height above the plant's root, so a tall plant (or a copy scaled up) bends further than a short
  // one; `windBend` / `windFlutter` scale it per material (0–4×). A mesh without COLOR_0 sways by its height
  // share of the first metre, in fixed metres.
  const bend = bank.value('bend', 1);
  const flutter = bank.value('flutter', 1);
  const flutterFreq = bank.value('flutterFreq', 6);
  const subsurface = bank.value('subsurface', 0.3);
  const windDistance = bank.value('windDistance', 0);
  const colour = vertexData();
  // Instancing is applied before positionNode: positionLocal is already the
  // instance's, so modelWorldMatrix alone takes it to the world.
  const position = TSL.Fn((builder: NodeBuilder) => {
    const weighted = hasVertexData(builder);
    // Every vertex of this draw lies past the reach: it would stand still, so the wind is not built.
    const still = (builder as unknown as { geometry: THREE.BufferGeometry }).geometry.hasAttribute(WIND_STILL_ATTRIBUTE);
    const previous = needsPreviousPlace(builder);
    const local = TSL.positionLocal;
    const world = TSL.modelWorldMatrix.mul(TSL.vec4(local, 1)).xyz.toVar();
    const root = TSL.modelWorldMatrix.mul(TSL.vec4(copyRoot(), 1)).xyz;
    const out = TSL.vec3(local).toVar();
    // What the vertex had moved by from its rest place on the last frame (object space).
    const before = previous ? TSL.vec3(0).toVar() : null;
    const height = TSL.max(world.y.sub(root.y), 0).toVar();
    const share = TSL.clamp(height.div(FOLIAGE_FALLBACK_HEIGHT_M), 0, 1);
    // How far the wind can bend the vertex (metres): its bend weight squared times its height above its root.
    const capacity = (weighted ? colour.r.mul(colour.r) : share.mul(share)).mul(height).toVar();
    const away = TSL.length(g.eyes.nearest(world).sub(world)).toVar();
    if (!still) TSL.If(windDistance.lessThanEqual(0).or(away.lessThan(windDistance)), () => {
      const near = windDistance.lessThanEqual(0).select(TSL.float(1), TSL.float(1).sub(TSL.smoothstep(windDistance.mul(0.8), windDistance, away)));
      const tlBend = weighted ? capacity.mul(bend) : share.mul(share).mul(bend);
      const phase = colour.g.mul(6.2831853);
      // Read once for both clocks (a variable only then: the program without motion vectors stays as it was).
      const sampled = windField.sample(TSL.vec2(world.x, world.z));
      const wind = previous ? sampled.toVar() : sampled;
      const strength = wind.z.mul(near);
      const normalWorld = TSL.normalize(TSL.modelWorldMatrix.mul(TSL.vec4(TSL.normalLocal, 0)).xyz);
      /** The sway's offset (object space) at clock `t`. */
      const offsetAt = (t: N): N => {
        const sway = TSL.sin(t.mul(1.7).add(phase).add(world.x.mul(0.4).mul(wind.w))).mul(0.35);
        const bent = TSL.vec3(wind.x, 0, wind.y).mul(strength).mul(sway.add(0.65)).mul(tlBend).mul(FOLIAGE_BEND_M);
        const sagged = bent.sub(TSL.vec3(0, TSL.length(bent).mul(FOLIAGE_SAG), 0));
        const flutterAmount = TSL.sin(t.mul(flutterFreq).add(phase.mul(3)).add(world.x.mul(2.3))).mul(colour.b).mul(flutter).mul(FOLIAGE_FLUTTER_M).mul(strength.add(near.mul(0.5)));
        return TSL.modelWorldMatrixInverse.mul(TSL.vec4(sagged.add(normalWorld.mul(flutterAmount)), 0)).xyz;
      };
      out.assign(local.add(offsetAt(g.time)));
      before?.assign(offsetAt(g.timePrevious));
    });
    // Out of the way of what presses into the interaction field, from the plant's rest pose and on top of the wind:
    // the vertex leans with its stem. Skipped where nothing is live, for a vertex that holds still, and for a copy its
    // placement leaves out (every vertex at its root, or far under the ground).
    // WebGL 2 runs no field: it reads the view's subjects' push through the same call.
    const webgl = webglBuild(builder);
    if (field.reads(webgl)) TSL.If(field.liveFor(webgl).greaterThan(0).and(TSL.distance(world, root).greaterThan(LEFT_OUT_M)), () => {
      const { foot, stand } = stemOf(builder, world, root);
      const from = world.sub(foot).toVar();
      const weight = weighted ? colour.r : TSL.clamp(from.y.div(FOLIAGE_FALLBACK_HEIGHT_M), 0, 1);
      TSL.If(weight.greaterThan(0).and(from.y.greaterThan(0)), () => {
        const pushed = TSL.modelWorldMatrixInverse.mul(TSL.vec4(field.foliageOffset(foot, { x: from.x, y: from.y, z: from.z, weight, stand }, copyBend(), webgl), 0)).xyz.toVar();
        out.addAssign(pushed);
        before?.addAssign(pushed);
      });
    });
    if (before !== null) TSL.positionPrevious.assign(TSL.positionPrevious.add(before));
    return out;
  })() as unknown as N;
  const thin = TSL.varying(colour.a);
  return {
    bank,
    position,
    normal: keepFrontNormal(),
    emissive: TSL.materialEmissive.add(TSL.diffuseColor.rgb.mul(subsurface).mul(thin).mul(0.25)),
    ...bakedShade(rooted ? rootColourNode(bank) : (TSL.materialColor as unknown as N)),
  };
}

/** How much of the direct light a vertex loses that sees no sky: a crown's own shadow map darkens it too. */
const SHADE_DIRECT = 0.7;

/**
 * Occlusion baked into a plant's vertices (trim data's R, 0 open to 1 hidden; COLOR_0 is the wind): the ambient light
 * goes by all of it, the direct light by a part. A mesh without it draws as it did.
 */
function bakedShade(color: N): { color: N; ao: N } {
  const hidden = (builder: NodeBuilder): N | null =>
    (builder as unknown as { geometry: THREE.BufferGeometry }).geometry.hasAttribute(TRIM_DATA_ATTRIBUTE) ? (TSL.varying(TSL.attribute(TRIM_DATA_ATTRIBUTE, 'vec4').x) as unknown as N) : null;
  return {
    color: TSL.Fn((builder: NodeBuilder) => {
      const h = hidden(builder);
      if (h === null) return color;
      const own = TSL.vec4(color);
      return TSL.vec4(own.rgb.mul(h.mul(SHADE_DIRECT).oneMinus()), own.a);
    })() as unknown as N,
    ao: TSL.Fn((builder: NodeBuilder) => {
      const h = hidden(builder);
      const own = TSL.materialAO as unknown as N;
      return h === null ? own : own.mul(h.oneMinus().div(h.mul(SHADE_DIRECT).oneMinus()));
    })() as unknown as N,
  };
}

/**
 * Both faces of a two-sided plant are shaded as its front: three turns a two-sided material's normal (its normal
 * map's frame with it) round on a back face, so a blade's upward-bent normals, which light a clump like the ground
 * it stands on, would point down on about half its blades seen from behind (dark, lit by the sky and the ground's
 * bounce, not the sun). The normal three makes, turned back on a back face, is the model's (mapped) normal on both.
 */
function keepFrontNormal(): N {
  return TSL.negateOnBackSide(TSL.materialNormal) as unknown as N;
}

/**
 * `rootColour` (0: off): a ground-cover copy's base blends toward the colour of the surface under its root (the
 * placement's `copySurface`), by `rootColour` at the root fading to none at `rootColourHeight` of COLOR_0 R, so
 * the tips keep the material's own colour. A draw whose placement knows no surface (a placed model, stored
 * scatter, a block layer's points) or a mesh without COLOR_0 draws the material's colour unchanged. The blend weight and colour are worked
 * out per vertex and handed on in one varying.
 */
function rootColourNode(bank: GraphBank): N {
  const strength = bank.value('rootColour', 0);
  const height = bank.value('rootColourHeight', 0.4);
  return TSL.Fn((builder: NodeBuilder) => {
    const surface = copySurface(builder);
    // Without COLOR_0 nothing says where the base ends: the material's colour as it is.
    if (surface === null || !hasVertexData(builder)) return TSL.materialColor;
    const tint = TSL.varying(TSL.vec4(surface.rgb, rootBlend(TSL.attribute('color', 'vec4').r, strength, height).mul(surface.a)));
    // The material's colour as three makes it (its map's alpha kept for cutouts).
    const own = TSL.vec4(TSL.materialColor as unknown as N);
    return TSL.vec4(TSL.mix(own.rgb, tint.rgb, tint.a), own.a);
  })() as unknown as N;
}

/** The base's blend weight toward the surface: `strength` at the root (height share 0), none from `height` up (smooth). */
export const rootBlend = (share: N, strength: N, height: N): N => strength.mul(TSL.float(1).sub(TSL.smoothstep(0, height, share)));

/** {@link rootBlend} on the CPU (its reference). */
export function rootBlendAt(share: number, strength: number, height: number): number {
  const t = Math.min(1, Math.max(0, share / height));
  return strength * (1 - t * t * (3 - 2 * t));
}
