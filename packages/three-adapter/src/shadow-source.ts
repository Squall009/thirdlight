/**
 * The material a shadow pass builds a caster's program from.
 *
 * three builds a shadow pass's colour node per source material (the renderer's
 * shadow-node lookup: a `reference('map', …)` of the material for any material
 * with a map, its `colorNode.a` for one with a colour node, opaque or not), and
 * a node's cache key holds the material it references, so every material
 * instance is its own shadow program: a scene of a dozen looks made again per
 * prop builds hundreds of shadow programs, and builds them again when the props
 * are read again. What that node gives a caster that draws opaque is nothing
 * (the alpha it reads is never tested), so here the material handed to
 * `renderer.renderObject` in a shadow pass is swapped for one that builds the
 * same depth with a shared key:
 *
 * - **plain** (nothing that changes a shadow's coverage or shape): one shared
 *   source per `side` and `shadowSide`, with no map and no colour node, kept
 *   with the renderer; every plain look shares the shadow material's own key
 *   per vertex layout.
 * - **cutout** (`alphaTest` with a map, nothing else): one source per sides
 *   and what a shader is written from of a texture (`textureTraits`), kept with
 *   the renderer. Its map's alpha is read through a node that takes the texture
 *   of the caster being drawn, its threshold from the caster too, so a forest's
 *   leaves are one program and not one a texture.
 * - **nodes** (its shape or coverage comes from nodes: wind or another vertex
 *   node, a graph's alpha, a mask): one source per set of those nodes, sides
 *   and map traits, kept with the nodes. three wraps a material's nodes anew
 *   for each material, so materials that share theirs (`graph-share.ts`) would
 *   still build a program each; a shared node reads what it needs of the
 *   caster being drawn.
 * - **own** (anything else: blending, hashed alpha, an alpha or displacement
 *   map): the material itself, as three would.
 *
 * Only the argument three's render-object function hands on is swapped: the
 * object's own `material` is untouched (what the caster bookkeeping and the
 * static draws' rule read). What three's override block reads of the handed
 * material, and so what the list below must cover, is in the three upgrade
 * checklist's `cached-shadow.ts` row.
 */
import * as THREE from 'three/webgpu';

import { bool, vec4 } from 'three/tsl';

import { casterDrawn, enterCaster, leaveCaster, textureTraits } from './graph-share';
import { passCastersOf } from './pass-casters';

/** How a caster's material reaches a shadow pass (counted). */
export type ShadowSourceKind = 'plain' | 'cutout' | 'nodes' | 'own';

/** Shadow sources made (plain, cutout, nodes) and materials kept as their own source (own), since the page started. */
export interface ShadowSourceCounts {
  plain: number;
  cutout: number;
  nodes: number;
  own: number;
}

type MaterialFields = THREE.Material & {
  readonly map?: THREE.Texture | null;
  readonly alphaMap?: THREE.Texture | null;
  readonly displacementMap?: THREE.Texture | null;
  readonly transmission?: number;
  readonly colorNode?: unknown;
  readonly positionNode?: unknown;
  readonly castShadowPositionNode?: unknown;
  readonly depthNode?: unknown;
  readonly castShadowNode?: unknown;
  readonly maskNode?: unknown;
  readonly maskShadowNode?: unknown;
  readonly transmissionNode?: unknown;
  readonly backdropNode?: unknown;
};

/**
 * Marks a material whose `positionNode` only displaces vertices on geometries
 * carrying the named attribute, so casters without that attribute share the
 * plain shadow source instead of compiling the displaced shadow program.
 */
export const SHADOW_POSITION_ATTRIBUTE_KEY = '__tlShadowPositionAttribute';

/** What every light's shadow pass colours a plain caster with (only its alpha is read, and it is whole). */
const PLAIN_SHADOW = vec4(0, 0, 0, 1);

/**
 * `material`, the one three draws a light's shadow passes with, given the colour every light's is given. Three makes
 * each light's its own node, and a program is keyed by its nodes: the sun's two maps each built the program of every
 * plain caster, and so did a lamp atlas made again for another quality level.
 */
export function withPlainShadow(material: THREE.Material): THREE.Material {
  (material as THREE.NodeMaterial).colorNode = PLAIN_SHADOW;
  return material;
}

/** A shadow mask that keeps every pixel (`maskShadowNode`): a material masked by the view alone casts whole, as one with no mask. */
export const WHOLE_SHADOW: unknown = bool(true);

/** The map of the caster a shadow pass draws now, at the map's own UV and transform. */
class CasterMapNode extends THREE.TextureNode {
  override update(frame: Parameters<THREE.TextureNode['update']>[0]): ReturnType<THREE.TextureNode['update']> {
    void frame;
    const map = (casterDrawn() as MaterialFields | null)?.map;
    if (map?.isTexture === true) this.value = map;
    return undefined;
  }
}
// Always per object: a texture node has no update of its own in three (`updateType` none), so this one would never run.
Object.defineProperty(CasterMapNode.prototype, 'updateType', { get: () => THREE.NodeUpdateType.OBJECT, set: () => undefined, configurable: true });

const has = (v: unknown): boolean => v !== null && v !== undefined;

function ignoresPositionNode(m: THREE.Material, geometry?: THREE.BufferGeometry | null): boolean {
  const attr = m.userData[SHADOW_POSITION_ATTRIBUTE_KEY];
  return typeof attr === 'string' && geometry != null && typeof geometry.getAttribute === 'function' && geometry.getAttribute(attr) === undefined;
}

/** What three's override block would take from `m` beyond its sides, its nodes and a tested map: drawn from the material itself. */
function ownShadow(m: MaterialFields): boolean {
  return m.allowOverride === false || m.alphaHash === true || m.alphaToCoverage === true || has(m.alphaMap) || m.transparent === true || (m.transmission ?? 0) > 0 || has(m.transmissionNode) || has(m.backdropNode) || has(m.displacementMap);
}

/** The nodes that make a shadow's shape and coverage, by the material field three reads each from. */
interface ShadowNodes {
  readonly positionNode?: object;
  readonly castShadowPositionNode?: object;
  readonly depthNode?: object;
  readonly castShadowNode?: object;
  readonly maskShadowNode?: object;
  readonly colorNode?: object;
}

/** The nodes `m`'s shadow is drawn with, the first the one that keeps their source; null: none. */
function shadowNodes(m: MaterialFields, ignorePosition: boolean): ShadowNodes | null {
  const out: Record<string, object> = {};
  const put = (name: keyof ShadowNodes, v: unknown): void => {
    if (has(v)) out[name] = v as object;
  };
  if (!ignorePosition) put('positionNode', m.positionNode);
  put('castShadowPositionNode', m.castShadowPositionNode);
  put('depthNode', m.depthNode);
  put('castShadowNode', m.castShadowNode);
  // What three's shadow pass masks by: the shadow's own mask, else the material's.
  const mask = m.maskShadowNode ?? m.maskNode;
  if (mask !== WHOLE_SHADOW) put('maskShadowNode', mask);
  // A colour's alpha is only tested, so an opaque caster's is nothing.
  if (m.alphaTest > 0) put('colorNode', m.colorNode);
  return Object.keys(out).length > 0 ? out : null;
}

const testedMap = (m: MaterialFields): THREE.Texture | null => (m.alphaTest > 0 && m.map?.isTexture === true ? m.map : null);

function shadowSourceKindWithFlag(material: THREE.Material, ignorePosition: boolean): ShadowSourceKind {
  const m = material as MaterialFields;
  if (ownShadow(m)) return 'own';
  if (shadowNodes(m, ignorePosition) !== null) return 'nodes';
  if (m.alphaTest > 0) return testedMap(m) !== null ? 'cutout' : 'own';
  return 'plain';
}

/** How `material` reaches a shadow pass. */
export function shadowSourceKind(material: THREE.Material, geometry?: THREE.BufferGeometry | null): ShadowSourceKind {
  return shadowSourceKindWithFlag(material, ignoresPositionNode(material, geometry));
}

const counts: ShadowSourceCounts = { plain: 0, cutout: 0, nodes: 0, own: 0 };
/** Materials counted as their own source (each once). */
const ownSeen = new WeakSet<THREE.Material>();
/** The plain sources of each renderer, by sides. */
const plainOf = new WeakMap<object, Map<string, THREE.Material>>();
/** The cutout sources of each renderer, by sides and map traits. */
const cutoutOf = new WeakMap<object, Map<string, THREE.Material>>();
/** The sources made of nodes, kept with the first of them (they go with the materials that wear it), by {@link nodesKey}. */
const nodesOf = new WeakMap<object, Map<string, THREE.Material>>();

interface ShadowSourceCacheEntry {
  version: number;
  side: THREE.Side;
  shadowSide: THREE.Side | null | undefined;
  alphaTest: number;
  transparent: boolean;
  allowOverride: boolean;
  alphaHash: boolean;
  alphaToCoverage: boolean;
  map: THREE.Texture | null | undefined;
  source: THREE.Material | null;
  plainPositionSource: THREE.Material | null;
}

/** Cached resolved shadow source per renderer and material so steady draws skip classification and string keys. */
const cacheOf = new WeakMap<object, WeakMap<THREE.Material, ShadowSourceCacheEntry>>();

function rendererCacheOf(renderer: object): WeakMap<THREE.Material, ShadowSourceCacheEntry> {
  let cache = cacheOf.get(renderer);
  if (cache === undefined) {
    cache = new WeakMap();
    cacheOf.set(renderer, cache);
  }
  return cache;
}

const sidesOf = (m: THREE.Material): string => `${m.side}|${m.shadowSide ?? 'n'}`;

function source(name: string, from: THREE.Material): THREE.Material {
  const s = new THREE.NodeMaterial();
  s.name = name;
  s.side = from.side;
  s.shadowSide = from.shadowSide;
  return s;
}

const idOf = (node: object): string => String((node as { id?: number }).id);

/** What two casters drawn with nodes share a source by: the nodes, the sides, whether alpha is tested and how its map is read. */
function nodesKey(m: MaterialFields, nodes: ShadowNodes): string {
  const map = testedMap(m);
  return `${Object.entries(nodes).map(([k, n]) => `${k}:${idOf(n as object)}`).join(',')}|${sidesOf(m)}|${m.alphaTest > 0 ? 1 : 0}|${map === null ? '' : textureTraits(map)}`;
}

/** The alpha of the drawn caster's map, read as `map` is, in a colour that is nothing else. */
function casterAlpha(map: THREE.Texture): ReturnType<typeof vec4> {
  const alpha = new CasterMapNode(map);
  // Two casters' maps are never bound as one because they were the same when the program was built.
  (alpha as unknown as { mergeable: boolean }).mergeable = false;
  return vec4(0, 0, 0, (alpha as unknown as ReturnType<typeof vec4>).a);
}

function nodesSource(m: MaterialFields, nodes: ShadowNodes): THREE.Material {
  const by = Object.values(nodes)[0] as object;
  let known = nodesOf.get(by);
  if (known === undefined) nodesOf.set(by, (known = new Map()));
  const key = nodesKey(m, nodes);
  let s = known.get(key);
  if (s === undefined) {
    s = source('shadow-source-nodes', m);
    Object.assign(s, nodes);
    const map = testedMap(m);
    if (map !== null) {
      // three tests the map's alpha times the colour node's.
      const alpha = casterAlpha(map);
      const own = nodes.colorNode as ReturnType<typeof vec4> | undefined;
      (s as THREE.NodeMaterial).colorNode = own === undefined ? alpha : vec4(0, 0, 0, alpha.a.mul(own.a));
    }
    s.alphaTest = m.alphaTest;
    known.set(key, s);
    counts.nodes += 1;
  }
  return s;
}

function resolveShadowSource(material: THREE.Material, renderer: object, ignorePosition: boolean): THREE.Material {
  const kind = shadowSourceKindWithFlag(material, ignorePosition);
  if (kind === 'own') {
    if (!ownSeen.has(material)) {
      ownSeen.add(material);
      counts.own += 1;
    }
    return material;
  }
  if (kind === 'nodes') return nodesSource(material, shadowNodes(material, ignorePosition)!);
  const sides = sidesOf(material);
  if (kind === 'plain') {
    let byRenderer = plainOf.get(renderer);
    if (byRenderer === undefined) plainOf.set(renderer, (byRenderer = new Map()));
    let s = byRenderer.get(sides);
    if (s === undefined) {
      byRenderer.set(sides, (s = source('shadow-source-plain', material)));
      counts.plain += 1;
    }
    return s;
  }
  const map = (material as MaterialFields).map!;
  let byRenderer = cutoutOf.get(renderer);
  if (byRenderer === undefined) cutoutOf.set(renderer, (byRenderer = new Map()));
  const key = `${sides}|${textureTraits(map)}`;
  let s = byRenderer.get(key);
  if (s === undefined) {
    s = source('shadow-source-cutout', material);
    (s as THREE.NodeMaterial).colorNode = casterAlpha(map);
    s.alphaTest = material.alphaTest;
    byRenderer.set(key, s);
    counts.cutout += 1;
  }
  return s;
}

function shadowSourceWithCache(
  material: THREE.Material,
  renderer: object,
  cache: WeakMap<THREE.Material, ShadowSourceCacheEntry>,
  geometry?: THREE.BufferGeometry | null,
): THREE.Material {
  const m = material as MaterialFields;
  const ignorePosition = ignoresPositionNode(material, geometry);
  const hit = cache.get(material);
  if (
    hit !== undefined &&
    hit.version === m.version &&
    hit.side === m.side &&
    hit.shadowSide === m.shadowSide &&
    hit.alphaTest === m.alphaTest &&
    hit.transparent === m.transparent &&
    hit.allowOverride === m.allowOverride &&
    hit.alphaHash === m.alphaHash &&
    hit.alphaToCoverage === m.alphaToCoverage &&
    hit.map === m.map
  ) {
    const cached = ignorePosition ? hit.plainPositionSource : hit.source;
    if (cached !== null) return cached;
    const resolved = resolveShadowSource(material, renderer, ignorePosition);
    if (ignorePosition) hit.plainPositionSource = resolved;
    else hit.source = resolved;
    return resolved;
  }
  const resolved = resolveShadowSource(material, renderer, ignorePosition);
  if (hit !== undefined) {
    hit.version = m.version;
    hit.side = m.side;
    hit.shadowSide = m.shadowSide;
    hit.alphaTest = m.alphaTest;
    hit.transparent = m.transparent;
    hit.allowOverride = m.allowOverride;
    hit.alphaHash = m.alphaHash;
    hit.alphaToCoverage = m.alphaToCoverage;
    hit.map = m.map;
    hit.source = ignorePosition ? null : resolved;
    hit.plainPositionSource = ignorePosition ? resolved : null;
  } else {
    cache.set(material, {
      version: m.version,
      side: m.side,
      shadowSide: m.shadowSide,
      alphaTest: m.alphaTest,
      transparent: m.transparent,
      allowOverride: m.allowOverride,
      alphaHash: m.alphaHash,
      alphaToCoverage: m.alphaToCoverage,
      map: m.map,
      source: ignorePosition ? null : resolved,
      plainPositionSource: ignorePosition ? resolved : null,
    });
  }
  return resolved;
}

/**
 * The material `renderer`'s shadow passes build `material`'s caster from: a shared source, or
 * `material` itself.
 */
export function shadowSourceOf(material: THREE.Material, renderer: object, geometry?: THREE.BufferGeometry | null): THREE.Material {
  return shadowSourceWithCache(material, renderer, rendererCacheOf(renderer), geometry);
}

/**
 * What a caster drawn with `material` is keyed by in a shadow pass, beside its vertex layout: one key per plain
 * sides, per cutout sides and map traits, per set of nodes, or per own material. A held draw whose key was built needs no shadow warm.
 */
export function shadowSourceKeyOf(material: THREE.Material, geometry?: THREE.BufferGeometry | null): string {
  const kind = shadowSourceKind(material, geometry);
  if (kind === 'plain') return `plain|${sidesOf(material)}`;
  if (kind === 'cutout') return `cutout|${sidesOf(material)}|${textureTraits((material as MaterialFields).map!)}`;
  if (kind === 'nodes') return `nodes|${nodesKey(material, shadowNodes(material, ignoresPositionNode(material, geometry))!)}`;
  return `own|${material.uuid}`;
}

/** The counts for diagnostics. */
export function shadowSourceCounts(): ShadowSourceCounts {
  return { ...counts };
}

/** What three's shadow pass hands a render-object function. */
export type ShadowRenderObjectFn = (object: THREE.Object3D, ...rest: unknown[]) => void;

/**
 * Three's shadow render-object function `base` with the material it hands on swapped for its shadow source
 * ({@link shadowSourceOf}), and a skinned batch for the draw of the members the pass picked (pass-casters.ts); every
 * shadow pass of the key light's maps and of the lamps' atlas (drawn or warm) goes through it, so the drawn and the
 * warm key a caster alike.
 */
export function withShadowSources(base: ShadowRenderObjectFn, renderer: object): ShadowRenderObjectFn {
  const cache = rendererCacheOf(renderer);
  return (object, scene, camera, geometry, material, ...rest) => {
    const caster = material as THREE.Material;
    const before = enterCaster(caster);
    const members = passCastersOf(object)?.mesh;
    try {
      const from = shadowSourceWithCache(caster, renderer, cache, geometry as THREE.BufferGeometry | null | undefined);
      // The threshold is a number the pass reads of its source as it draws: this caster's (no program changes with it).
      if (from !== caster && caster.alphaTest > 0) from.alphaTest = caster.alphaTest;
      base(members ?? object, scene, camera, members?.geometry ?? geometry, from, ...rest);
    } finally {
      leaveCaster(before);
    }
  };
}
