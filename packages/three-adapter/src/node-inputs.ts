/**
 * Draws of materials with nodes, refreshed only when something they read changed.
 *
 * three refreshes such a draw fully every pass, because it cannot know what the nodes read: every node with an update
 * runs, every uniform is compared, every texture and buffer looked up again. In a town that is two draws of three, for
 * props, plants and building pieces that stand still.
 *
 * What a full refresh would write is known from the program three built, though: its own uniforms, its textures, its
 * storage buffers. So the nodes that work a value out for the object drawn are run, as the refresh would, and the
 * program's values are compared with what this draw was last given. Alike: nothing would be written, and three's
 * cheaper answer stands (what draws share is still refreshed once a render for each program). What three compares for a
 * material without nodes (its values, the object's place, the geometry, the lights) it compares here too.
 *
 * What a program has done before its draws (the pass that draws the picture it shows) is done before they are asked:
 * it may make the picture again at a new size, and a draw that was told of no change would be given the one that is
 * gone, which has the graphics card throw its whole render away.
 *
 * A program that reads what cannot be compared this way (an array of uniforms, a texture written by its draw, a video,
 * a node that draws something before each object) keeps three's full refresh.
 */
import type * as THREE from 'three';
import { RenderObjectRefreshType, type NodeBuilder } from 'three/webgpu';

import { MOTION_TARGET, motionNodeOf } from './motion-vectors';
import type { NeedsRefresh, RefreshDraw } from './observer-refresh';
import { textureDisposals } from './texture-disposals';

type Value = number | boolean | { x: number; y: number; z: number; w: number; r: number; g: number; b: number; elements: ArrayLike<number> };

interface InputNode {
  value: unknown;
  readonly isUniformNode?: boolean;
  readonly isUniformGroup?: boolean;
  readonly uniformNode?: InputNode;
  readonly node?: InputNode;
  getUpdateType(frame?: unknown): string;
  getUpdateBeforeType(frame?: unknown): string;
  updateReference(frame: unknown): unknown;
  update(frame: unknown): unknown;
}

interface ProgramUniform {
  readonly nodeUniform: { readonly node: InputNode };
  readonly isNumberUniform?: boolean;
  readonly isVector2Uniform?: boolean;
  readonly isVector3Uniform?: boolean;
  readonly isVector4Uniform?: boolean;
  readonly isColorUniform?: boolean;
  readonly isMatrix3Uniform?: boolean;
  readonly isMatrix4Uniform?: boolean;
}

interface ProgramBinding {
  readonly groupNode?: { readonly shared: boolean };
  readonly isNodeUniformsGroup?: boolean;
  readonly isNodeUniformBuffer?: boolean;
  readonly isStorageBuffer?: boolean;
  readonly isSampler?: boolean;
  readonly isSampledTexture?: boolean;
  readonly store?: boolean;
  readonly uniforms: readonly ProgramUniform[];
  readonly nodeUniform: { readonly value: Buffered };
  readonly textureNode: { readonly value: THREE.Texture };
}

type Buffered = { readonly version: number; readonly usage: number; readonly isIndirectStorageBufferAttribute?: boolean };

interface ProgramState {
  readonly bindings: readonly { readonly bindings: readonly ProgramBinding[] }[];
  readonly updateNodes: readonly InputNode[];
  readonly updateBeforeNodes: readonly InputNode[];
  readonly updateAfterNodes: readonly InputNode[];
}

/** What the rule reads of a render object beyond {@link RefreshDraw}. */
interface InputsDraw extends RefreshDraw {
  readonly renderer: object;
  readonly scene: object;
  readonly material: object;
  getNodeBuilderState(): ProgramState;
  /** three's record of the buffers it holds: the bindings' too. */
  readonly _geometries: { readonly attributes: { readonly disposeVersion: number; update(attribute: Buffered, type: number): void } };
}

/** three's node frame: one for all draws, aimed at the draw it is asked for. */
interface AimedFrame {
  renderer: object;
  scene: object;
  object: object;
  camera: object;
  material: object;
  /** Run what `node` does before a draw, where it has not yet this render (or this frame). */
  updateBeforeNode(node: InputNode): void;
}

/** three's `AttributeType`s of what a program reads as storage, and its `DynamicDrawUsage`: such a buffer is sent for every draw. */
const STORAGE = 3;
const INDIRECT = 4;
const DYNAMIC = 35048 satisfies typeof THREE.DynamicDrawUsage;

/** The floats of each kind of uniform. */
const FLOATS = { number: 1, xy: 2, xyz: 3, xyzw: 4, rgb: 3, m3: 9, m4: 16 } as const;
type Kind = keyof typeof FLOATS;

/** What a program's draws are given of their own. */
interface Inputs {
  /** The nodes that do something once before the first draw of a render or a frame. */
  readonly before: readonly InputNode[];
  /** The nodes that work out a value for the object drawn. */
  readonly runs: readonly InputNode[];
  readonly uniforms: readonly { readonly node: InputNode; readonly kind: Kind }[];
  readonly floats: number;
  readonly textures: readonly { readonly value: THREE.Texture }[];
  readonly buffers: readonly { readonly value: Buffered }[];
}

/** What a draw was last given. */
interface Given {
  readonly values: Float64Array;
  readonly textures: (THREE.Texture | null)[];
  readonly disposals: { readonly count: number }[];
  readonly versions: Float64Array;
  readonly buffers: (Buffered | null)[];
  disposed: number;
  /** Refreshed fully since `values` were looked at: they are not what it was given. */
  stale: boolean;
  /** One more full refresh is owed (a change under a motion target). */
  again: boolean;
}

function kindOf(u: ProgramUniform): Kind | null {
  if (u.isNumberUniform === true) return 'number';
  if (u.isVector2Uniform === true) return 'xy';
  if (u.isVector3Uniform === true) return 'xyz';
  if (u.isVector4Uniform === true) return 'xyzw';
  if (u.isColorUniform === true) return 'rgb';
  if (u.isMatrix3Uniform === true) return 'm3';
  if (u.isMatrix4Uniform === true) return 'm4';
  return null;
}

/** Whether a texture changes only by its version, its disposal or another taking its place. */
function settled(t: THREE.Texture): boolean {
  const f = t as { isVideoTexture?: boolean; isExternalTexture?: boolean; isStorageTexture?: boolean; mipmapsAutoUpdate?: boolean };
  if (f.isVideoTexture === true || f.isExternalTexture === true) return false;
  // One a compute pass writes has its smaller levels made again by a refresh, where it has any.
  return f.isStorageTexture !== true || f.mipmapsAutoUpdate !== true || !(t.generateMipmaps || t.mipmaps.length > 0);
}

/** What the draws of a built program are given of their own (null: it reads what cannot be compared). */
export function programInputs(state: ProgramState): Inputs | null {
  if (state.updateAfterNodes.length > 0 || state.updateBeforeNodes.some((n) => n.getUpdateBeforeType() === 'object')) return null;
  const motion = motionNodeOf(state.updateNodes);
  const shared = new Set<InputNode>();
  const own = new Map<InputNode, Kind>();
  const textures = new Set<{ readonly value: THREE.Texture }>();
  const buffers = new Set<{ readonly value: Buffered }>();
  for (const { bindings } of state.bindings) {
    for (const b of bindings) {
      const sharedGroup = b.groupNode?.shared === true;
      if (b.isNodeUniformsGroup === true) {
        for (const u of b.uniforms) {
          const { node } = u.nodeUniform;
          if (sharedGroup) shared.add(node);
          else if (node !== motion?.lastModel) {
            const kind = kindOf(u);
            if (kind === null) return null;
            own.set(node, kind);
          }
        }
      } else if (b.isNodeUniformBuffer === true) {
        if (!sharedGroup) return null;
      } else if (b.isStorageBuffer === true) buffers.add(b.nodeUniform);
      else if ((b.isSampledTexture === true || b.isSampler === true) && b.store !== true) textures.add(b.textureNode);
      else return null;
    }
  }
  const runs = state.updateNodes.filter((n) => {
    if (n.getUpdateType() !== 'object' || n.isUniformGroup === true || (n as unknown) === motion) return false;
    // One whose value goes to what draws share is run once a render, with the shared refresh.
    const writes = n.isUniformNode === true ? n : (n.uniformNode ?? n.node);
    return writes === undefined || own.has(writes) || !shared.has(writes);
  });
  const uniforms = [...own].map(([node, kind]) => ({ node, kind }));
  return { before: state.updateBeforeNodes, runs, uniforms, floats: uniforms.reduce((n, u) => n + FLOATS[u.kind], 0), textures: [...textures], buffers: [...buffers] };
}

/** Bring `values` from `at` up to `v`: whether anything differed (what is not there differs always). */
function take(values: Float64Array, at: number, kind: Kind, v: Value | null | undefined): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v !== 'object') {
    const n = Number(v);
    if (values[at] === n) return false;
    values[at] = n;
    return true;
  }
  if (kind === 'm3' || kind === 'm4') {
    const e = v.elements;
    let changed = false;
    for (let i = 0; i < FLOATS[kind]; i += 1) {
      if (values[at + i] === e[i]) continue;
      values[at + i] = e[i]!;
      changed = true;
    }
    return changed;
  }
  const rgb = kind === 'rgb';
  const n = FLOATS[kind];
  const a = rgb ? v.r : v.x;
  const b = rgb ? v.g : v.y;
  const c = n < 3 ? 0 : rgb ? v.b : v.z;
  const d = n < 4 ? 0 : v.w;
  if (values[at] === a && values[at + 1] === b && (n < 3 || values[at + 2] === c) && (n < 4 || values[at + 3] === d)) return false;
  values[at] = a;
  values[at + 1] = b;
  if (n > 2) values[at + 2] = c;
  if (n > 3) values[at + 3] = d;
  return true;
}

function newGiven(p: Inputs): Given {
  const { floats, textures, buffers } = p;
  return {
    values: new Float64Array(floats).fill(Number.NaN),
    textures: textures.map(() => null),
    disposals: textures.map(() => ({ count: 0 })),
    // The textures' versions, their disposals, then the buffers' versions.
    versions: new Float64Array(textures.length * 2 + buffers.length).fill(Number.NaN),
    buffers: buffers.map(() => null),
    disposed: Number.NaN,
    stale: true,
    again: false,
  };
}

/** Have done what comes before the draws of `d`'s program (three asks for it again after the answer, and finds it done). */
function doBefore(p: Inputs, d: InputsDraw, frame: AimedFrame): void {
  for (let i = 0; i < p.before.length; i += 1) {
    frame.updateBeforeNode(p.before[i]!);
    // What it drew had the frame aimed at its own draws.
    frame.renderer = d.renderer;
    frame.scene = d.scene;
    frame.object = d.object;
    frame.camera = d.camera;
    frame.material = d.material;
  }
}

/** Bring what `d` was given up to what its program reads now: whether a refresh would write anything. */
function changedInputs(p: Inputs, g: Given, d: InputsDraw, frame: unknown): boolean {
  let changed = false;
  for (let i = 0; i < p.runs.length; i += 1) {
    const n = p.runs[i]!;
    n.updateReference(frame);
    n.update(frame);
  }
  let at = 0;
  for (let i = 0; i < p.uniforms.length; i += 1) {
    const u = p.uniforms[i]!;
    if (take(g.values, at, u.kind, u.node.value as Value)) changed = true;
    at += FLOATS[u.kind];
  }
  const { versions } = g;
  const { attributes } = d._geometries;
  const n = p.textures.length;
  for (let i = 0; i < n; i += 1) {
    const t = p.textures[i]!.value;
    if (g.textures[i] !== t) {
      g.textures[i] = t;
      g.disposals[i] = textureDisposals(t);
      changed = true;
    }
    const { count } = g.disposals[i]!;
    if (versions[i * 2] !== t.version || versions[i * 2 + 1] !== count) {
      versions[i * 2] = t.version;
      versions[i * 2 + 1] = count;
      changed = true;
    }
    if (!settled(t)) changed = true;
  }
  for (let i = 0; i < p.buffers.length; i += 1) {
    const b = p.buffers[i]!.value;
    if (g.buffers[i] !== b) {
      g.buffers[i] = b;
      changed = true;
    } else if (versions[n * 2 + i] !== b.version || b.usage === DYNAMIC) {
      // New contents of the same buffer: sent once for all who read it, and nothing to bind again.
      attributes.update(b, b.isIndirectStorageBufferAttribute === true ? INDIRECT : STORAGE);
    }
    versions[n * 2 + i] = b.version;
  }
  const disposed = attributes.disposeVersion;
  if (g.disposed !== disposed) {
    g.disposed = disposed;
    changed = true;
  }
  return changed;
}

/** The page flag that leaves every draw with nodes to three's full refresh (`?nodeInputs=off`: a diagnostic comparison). */
export const NODE_INPUTS_URL_PARAM = 'nodeInputs';

let on = false;

/** Have draws with nodes refreshed by what they read, from the next program built on (or not). */
export function setInputRefresh(value: boolean): void {
  on = value;
}

/** Whether the draws of `builder` are asked what they read (a skinned draw changes every frame: three's own answer). */
export function readsByInputs(builder: NodeBuilder): boolean {
  return on && (builder as unknown as { object?: { isSkinnedMesh?: boolean } | null }).object?.isSkinnedMesh !== true;
}

/** `base` for the draws of one program with nodes: full too when something the program reads of its own changed. */
export function refreshOnInputChange(base: NeedsRefresh): NeedsRefresh {
  const { FULL, SHARED } = RenderObjectRefreshType;
  const given = new WeakMap<object, Given>();
  let inputs: Inputs | null | undefined;
  return (renderObject, frame) => {
    const refresh = base(renderObject, frame);
    const d = renderObject as InputsDraw;
    if (inputs === undefined) inputs = programInputs(d.getNodeBuilderState());
    if (inputs === null) return FULL;
    let g = given.get(d);
    if (g === undefined) given.set(d, (g = newGiven(inputs)));
    if (refresh === FULL) {
      g.stale = true;
      return FULL;
    }
    // The program's first draw of this render; its others come after that.
    if (refresh === SHARED) doBefore(inputs, d, frame as AimedFrame);
    const owed = g.again || g.stale;
    g.again = false;
    g.stale = false;
    const changed = changedInputs(inputs, g, d, frame);
    if (changed && !owed && (frame as { renderer: { getMRT(): { has(name: string): boolean } | null } }).renderer.getMRT()?.has(MOTION_TARGET) === true) g.again = true;
    return changed || owed ? FULL : refresh;
  };
}
