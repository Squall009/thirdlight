/**
 * The one hook on three's `NodeMaterial.setupObserver`: the features whose
 * draws read what three's refresh check does not know of (an instance set's
 * GPU copies, copies culled on the GPU, skinned batches' palette pool, the surface cache's lookup buffer
 * made anew when it grows, the projected decals' buffer and pages, the see-through mask's subject bits)
 * each add a rule that answers a full refresh when their own state changed.
 * Innermost, the static draws' rule stands in for three's own compare, which
 * three skips for an object marked `static` (`static-draws.ts`): the feature
 * rules wrap it as they wrap three's answer.
 *
 * three updates an object's own uniforms and bindings only when the
 * observer it made for the build sees a change it knows of. Each rule wraps
 * that answer for the builds it is about. They compose in one fixed order,
 * whichever feature a page starts first: a rule that keeps a record per
 * render object always sees the draw (the inner ones), and see-through,
 * which stops at an inner full refresh, asks last.
 */
import type * as THREE from 'three';
import { NodeMaterial, NodeMaterialObserver, RenderObjectRefreshType, type NodeBuilder } from 'three/webgpu';
import { cameraRelativeModelView } from './camera-relative';
import { keptByInputs, readsByInputs } from './node-inputs';

/** `material.userData[FIXED_NODES_KEY]`: static node material whose custom node inputs are tracked per draw. */
export const FIXED_NODES_KEY = '__tlFixedNodes';

/** Own marker on a material variant that opts out of `FIXED_NODES_KEY` clearing `observer.hasNode`. */
export const NO_FIXED_NODES_KEY = '_tlNoFixedNodes';

/** Tracks custom node inputs for a static node material's draw. */
export interface FixedNodesTracker {
  /** Returns true (and updates `state`) when any tracked custom node input for `object` as `camera` draws it changed since the last refresh. */
  changed(object: THREE.Object3D, state: unknown[], camera: THREE.Camera): boolean;
  /** Optional check for kept draws and render bundles, which upload in-place storage buffer writes without rebinding. */
  keptChanged?(object: THREE.Object3D, state: unknown[], camera: THREE.Camera): boolean;
}

/** What an observer's `needsRefresh` is asked about: one render object (an object drawn by a camera). */
export interface RefreshDraw {
  readonly object: THREE.Object3D;
  readonly camera: THREE.Camera;
}

/** An observer's answer for a draw: a `RenderObjectRefreshType`, or 0 for none. */
export type NeedsRefresh = (renderObject: RefreshDraw, frame: unknown) => number;

/** A feature's rule: `needs` wrapped for a build of `material`, or null when the build is not the feature's. */
export type RefreshRule = (needs: NeedsRefresh, builder: NodeBuilder, material: THREE.Material) => NeedsRefresh | null;

/** What a rule's answer hangs on beyond the inner one's, for a draw kept as it was (`kept-draws.ts`) to ask in its place. */
export interface RefreshWatch {
  /** A number the draws of the build have in common, looked at once a render: with another one the rule is to be asked again. */
  shared?(): number;
  /** For one draw as it was last refreshed: tells whether the rule would still add nothing (the rule's own record is left alone). */
  own?(draw: RefreshDraw): () => boolean;
  /** What `own` looks at changes only as the draw's copies do, which a draw of copies tells of (`object-news.ts` `TELLS_KEY`): one that rests need not be asked. */
  readonly told?: boolean;
}

const watchedBy = new WeakMap<NeedsRefresh, RefreshWatch>();

/** `needs` with what its answer hangs on beyond the inner one's. The draws of a build with a rule that does not say are asked every time. */
export function watched(needs: NeedsRefresh, watch: RefreshWatch): NeedsRefresh {
  watchedBy.set(needs, watch);
  return needs;
}

/** What the answers of a build's observer hang on beyond three's own compare. */
export interface BuildWatch {
  /** One entry a rule. */
  readonly rules: readonly RefreshWatch[];
  /** What the build's program reads is to be asked for (`node-inputs.ts`): its draws are refreshed by it, or three refreshes them every time. */
  readonly byInputs: boolean;
}

const buildWatches = new WeakMap<object, BuildWatch>();

/** What the answers of `observer` hang on beyond three's own compare (null: one of its rules does not say, or three refreshes its draws every time and what they read is not known). */
export function buildWatchOf(observer: object): BuildWatch | null {
  return buildWatches.get(observer) ?? null;
}

let heard: ((renderObject: RefreshDraw, refresh: number) => void) | null = null;

/** Hand `listener` every answer from now on (null: nobody). */
export function hearRefreshes(listener: typeof heard): void {
  heard = listener;
}

/** The rules' order, innermost first. */
const RULE_ORDER = ['static-draws', 'node-inputs', 'sun-field', 'light-volume', 'culled-copies', 'skin-palettes', 'gpu-copies', 'copy-rows', 'surface-table', 'projected-decals', 'see-through'] as const;

const rules: (RefreshRule | undefined)[] = RULE_ORDER.map(() => undefined);
/** Whether three's observer step was there to hook (null: not looked yet). */
let hooked: boolean | null = null;

/**
 * Add a feature's refresh rule (a second call for the same feature replaces
 * it). Returns whether three has the observer step: without it the feature's
 * draws refresh only when three refreshes them for its own reasons.
 */
export function addRefreshRule(feature: (typeof RULE_ORDER)[number], rule: RefreshRule): boolean {
  rules[RULE_ORDER.indexOf(feature)] = rule;
  return hookObserver();
}

/**
 * `needs`, and one full refresh of each draw after what its program binds was replaced (`owner.revision` moved). three
 * binds the buffer or texture a node's `value` was swapped for only on a full refresh, and an unchanged draw of a
 * material without nodes of its own gets none: it would go on with the one before, and once that is destroyed WebGPU
 * refuses every pass the draw is in.
 */
export function refreshOnReplaced(needs: NeedsRefresh, owner: { readonly revision: number }): NeedsRefresh {
  const seen = new WeakMap<object, number>();
  const refreshed: NeedsRefresh = (renderObject, frame) => {
    const refresh = needs(renderObject, frame);
    if (seen.get(renderObject) === owner.revision) return refresh;
    seen.set(renderObject, owner.revision);
    return RenderObjectRefreshType.FULL;
  };
  return watched(refreshed, { shared: () => owner.revision });
}

/**
 * `needs`, and one full refresh of each draw once its program is to bind another of several than the draw was last given:
 * `owner.shown` is the number of the one there now (0: the first, which every draw is given to begin with). With one
 * (`owner.further` false) no draw is looked at.
 */
export function refreshOnShown(needs: NeedsRefresh, owner: { readonly shown: number; readonly further: boolean }): NeedsRefresh {
  const given = new WeakMap<object, number>();
  const refreshed: NeedsRefresh = (renderObject, frame) => {
    const refresh = needs(renderObject, frame);
    if (!owner.further || (given.get(renderObject) ?? 0) === owner.shown) return refresh;
    given.set(renderObject, owner.shown);
    return RenderObjectRefreshType.FULL;
  };
  return watched(refreshed, { shared: () => (owner.further ? owner.shown : 0) });
}

/** What three's compare reads of a draw's lights: those with a map or a shadow, noted when it first saw the draw, and those now. */
interface LightsCompare {
  getRenderObjectData(renderObject: object): { lights?: object[] };
  equals(renderObject: object, lights: readonly object[], renderId: number): boolean;
}

let lightsCounted = false;

/**
 * Teach three's compare a draw whose lights are no longer as many as when it first saw it (idempotent): it is
 * refreshed, and its lights noted anew. three makes a draw anew when its lights change, except in a shadow pass, whose
 * draws are not keyed by them: there a light more (a lamp with a shadow lit while the game runs) had the compare read
 * past the end of what it noted and throw, and with it every frame from then on.
 */
export function installLightsCompare(): void {
  if (lightsCounted) return;
  lightsCounted = true;
  const proto = NodeMaterialObserver.prototype as unknown as LightsCompare;
  const equals = proto.equals;
  proto.equals = function equalsWithLights(this: LightsCompare, renderObject, lights, renderId) {
    const noted = this.getRenderObjectData(renderObject);
    if (noted.lights === undefined || noted.lights.length === lights.length) return equals.call(this, renderObject, lights, renderId);
    noted.lights = lights.map((l) => ({ ...l }));
    return false;
  };
}

function isPlainShadowMaterial(material: THREE.Material, builder: NodeBuilder): boolean {
  if ((material as { isShadowPassMaterial?: boolean }).isShadowPassMaterial !== true) return false;
  const record = material as unknown as Record<string, unknown>;
  for (const key in record) {
    const value = record[key];
    if (value !== null && typeof value === 'object' && (value as { isNode?: boolean }).isNode === true) {
      if (key !== 'colorNode' || (value as { isConstNode?: boolean }).isConstNode !== true) return false;
    }
  }
  const ctx = (builder as unknown as { context?: Record<string, unknown> }).context;
  if (ctx !== undefined && (ctx['modelViewMatrix'] || ctx['modelNormalViewMatrix'] || ctx['getAO'] || ctx['getShadow'] || ctx['getGI'])) {
    return false;
  }
  return true;
}

function isFixedNodeMaterial(material: THREE.Material, builder: NodeBuilder): boolean {
  if ((material as unknown as Record<string, unknown>)[NO_FIXED_NODES_KEY] === true) return false;
  if (material.userData[FIXED_NODES_KEY] === undefined) return false;
  const ctx = (builder as unknown as { context?: Record<string, unknown> }).context;
  if (
    ctx !== undefined &&
    ((ctx['modelViewMatrix'] && ctx['modelViewMatrix'] !== cameraRelativeModelView) ||
      ctx['modelNormalViewMatrix'] ||
      ctx['getAO'] ||
      ctx['getShadow'] ||
      ctx['getGI'])
  ) {
    return false;
  }
  return true;
}

/** The builds whose draws are asked what they read (`node-inputs.ts`), where three would refresh them fully every pass. */
const asked = new WeakSet<NodeBuilder>();

const NO_LIGHTS: readonly never[] = Object.freeze([]);
/** The lights a shadow pass's draw is compared by: none. */
const noLights = (): readonly never[] => NO_LIGHTS;

/** Whether the draws of `builder` are refreshed by what its program reads. */
export function asksInputs(builder: NodeBuilder): boolean {
  return asked.has(builder);
}

function hookObserver(): boolean {
  if (hooked !== null) return hooked;
  const proto = NodeMaterial.prototype as unknown as { setupObserver?: (this: THREE.Material, builder: NodeBuilder) => unknown };
  const observe = proto.setupObserver;
  hooked = typeof observe === 'function';
  if (typeof observe !== 'function') return false;
  proto.setupObserver = function setupObserverWithRules(builder) {
    const observer = observe.call(this, builder) as { hasNode?: boolean; needsRefresh?: NeedsRefresh; getLights?: () => readonly unknown[] } | null;
    if (observer === null || typeof observer !== 'object' || typeof observer.needsRefresh !== 'function') return observer;
    // A shadow pass's program reads no light, and three keeps its draws whatever lights come: compared by them, a draw
    // would be asked for a light it has no record of, and the frame would throw in the middle of the pass.
    if ((this as { isShadowPassMaterial?: boolean }).isShadowPassMaterial === true) observer.getLights = noLights;
    if (observer.hasNode === true) {
      if (isPlainShadowMaterial(this, builder) || isFixedNodeMaterial(this, builder)) observer.hasNode = false;
      else if (readsByInputs(builder)) {
        observer.hasNode = false;
        asked.add(builder);
      }
    }
    let needs: NeedsRefresh = observer.needsRefresh.bind(observer);
    const watches: (RefreshWatch | undefined)[] = [];
    for (const rule of rules) {
      const w = rule?.(needs, builder, this) ?? null;
      if (w === null) continue;
      needs = w;
      watches.push(watchedBy.get(w));
    }
    const nodes = observer.hasNode === true;
    if ((!nodes || keptByInputs(builder)) && watches.every((w) => w !== undefined)) buildWatches.set(observer, { rules: watches as readonly RefreshWatch[], byInputs: nodes || asked.has(builder) });
    const answer = needs;
    observer.needsRefresh = (renderObject, frame) => {
      const refresh = answer(renderObject, frame);
      if (heard !== null) heard(renderObject, refresh);
      return refresh;
    };
    return observer;
  };
  return true;
}
