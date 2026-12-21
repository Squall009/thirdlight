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
 * - **cutout** (`alphaTest` with a map, nothing else): one source per map
 *   texture, `alphaTest` and sides, kept on the texture (it goes with it; a
 *   texture made again is a new source, built again).
 * - **own** (anything else: wind or another vertex node, a graph's alpha, a
 *   mask, blending): the material itself, as three would.
 *
 * Only the argument three's render-object function hands on is swapped: the
 * object's own `material` is untouched (what the caster bookkeeping and the
 * static draws' rule read). What three's override block reads of the handed
 * material, and so what the list below must cover, is in the three upgrade
 * checklist's `cached-shadow.ts` row.
 */
import * as THREE from 'three/webgpu';

import { enterCaster, leaveCaster } from './graph-share';

/** How a caster's material reaches a shadow pass (counted). */
export type ShadowSourceKind = 'plain' | 'cutout' | 'own';

/** Shadow sources made (plain, cutout) and materials kept as their own source (own), since the page started. */
export interface ShadowSourceCounts {
  plain: number;
  cutout: number;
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

const has = (v: unknown): boolean => v !== null && v !== undefined;

function ignoresPositionNode(m: THREE.Material, geometry?: THREE.BufferGeometry | null): boolean {
  const attr = m.userData[SHADOW_POSITION_ATTRIBUTE_KEY];
  return typeof attr === 'string' && geometry != null && typeof geometry.getAttribute === 'function' && geometry.getAttribute(attr) === undefined;
}

/**
 * What three's override block would take from `m` beyond its sides: anything here makes the shadow's coverage or
 * shape the material's own (a vertex node moves it, a mask or alpha cuts it, blending draws it twice).
 */
function ownShadow(m: MaterialFields, ignorePosition: boolean): boolean {
  return (
    m.allowOverride === false ||
    m.alphaHash === true ||
    m.alphaToCoverage === true ||
    has(m.alphaMap) ||
    m.transparent === true ||
    (m.transmission ?? 0) > 0 ||
    has(m.transmissionNode) ||
    has(m.backdropNode) ||
    (!ignorePosition && has(m.positionNode)) ||
    has(m.castShadowPositionNode) ||
    has(m.depthNode) ||
    has(m.castShadowNode) ||
    has(m.maskNode) ||
    has(m.maskShadowNode) ||
    has(m.displacementMap)
  );
}

function shadowSourceKindWithFlag(material: THREE.Material, ignorePosition: boolean): ShadowSourceKind {
  const m = material as MaterialFields;
  if (ownShadow(m, ignorePosition)) return 'own';
  if (m.alphaTest > 0) return m.map?.isTexture === true && !has(m.colorNode) ? 'cutout' : 'own';
  return 'plain';
}

/** How `material` reaches a shadow pass. */
export function shadowSourceKind(material: THREE.Material, geometry?: THREE.BufferGeometry | null): ShadowSourceKind {
  return shadowSourceKindWithFlag(material, ignoresPositionNode(material, geometry));
}

const counts: ShadowSourceCounts = { plain: 0, cutout: 0, own: 0 };
/** Materials counted as their own source (each once). */
const ownSeen = new WeakSet<THREE.Material>();
/** The plain sources of each renderer, by sides. */
const plainOf = new WeakMap<object, Map<string, THREE.Material>>();
/** The cutout sources of each map texture, by `alphaTest` and sides. */
const cutoutOf = new WeakMap<THREE.Texture, Map<string, THREE.Material>>();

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

function resolveShadowSource(material: THREE.Material, renderer: object, ignorePosition: boolean): THREE.Material {
  const kind = shadowSourceKindWithFlag(material, ignorePosition);
  if (kind === 'own') {
    if (!ownSeen.has(material)) {
      ownSeen.add(material);
      counts.own += 1;
    }
    return material;
  }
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
  let byTexture = cutoutOf.get(map);
  if (byTexture === undefined) cutoutOf.set(map, (byTexture = new Map()));
  const key = `${material.alphaTest}|${sides}`;
  let s = byTexture.get(key);
  if (s === undefined) {
    s = source('shadow-source-cutout', material);
    (s as THREE.NodeMaterial & { map: THREE.Texture | null }).map = map;
    s.alphaTest = material.alphaTest;
    byTexture.set(key, s);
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
 * The material `renderer`'s shadow passes build `material`'s caster from: a shared plain source, a cutout source of
 * its map, or `material` itself.
 */
export function shadowSourceOf(material: THREE.Material, renderer: object, geometry?: THREE.BufferGeometry | null): THREE.Material {
  return shadowSourceWithCache(material, renderer, rendererCacheOf(renderer), geometry);
}

/**
 * What a caster drawn with `material` is keyed by in a shadow pass, beside its vertex layout: one key per plain
 * sides, per cutout source, or per own material. A held draw whose key was built needs no shadow warm.
 */
export function shadowSourceKeyOf(material: THREE.Material, geometry?: THREE.BufferGeometry | null): string {
  const kind = shadowSourceKind(material, geometry);
  if (kind === 'plain') return `plain|${sidesOf(material)}`;
  if (kind === 'cutout') return `cutout|${(material as MaterialFields).map!.uuid}|${material.alphaTest}|${sidesOf(material)}`;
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
 * ({@link shadowSourceOf}); every shadow pass of the key light's maps (drawn or warm) goes through it, so the two key
 * a caster alike.
 */
export function withShadowSources(base: ShadowRenderObjectFn, renderer: object): ShadowRenderObjectFn {
  const cache = rendererCacheOf(renderer);
  return (object, scene, camera, geometry, material, ...rest) => {
    const before = enterCaster(material as THREE.Material);
    try {
      base(object, scene, camera, geometry, shadowSourceWithCache(material as THREE.Material, renderer, cache, geometry as THREE.BufferGeometry | null | undefined), ...rest);
    } finally {
      leaveCaster(before);
    }
  };
}
