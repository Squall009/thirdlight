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
import { sharedNodeOf, type SharedNode } from './draw-uniforms';
import { RenderObjectRefreshType, type NodeBuilder } from 'three/webgpu';

import { MOTION_TARGET, motionNodeOf } from './motion-vectors';
import type { NeedsRefresh, RefreshDraw } from './observer-refresh';
import { isMaterialNode, isPlaceNode, readerOf } from './place-nodes';
import { boundVersion, textureRecord, type TextureRecord } from './texture-disposals';

type Value = number | boolean | { x: number; y: number; z: number; w: number; r: number; g: number; b: number; elements: ArrayLike<number> };

interface InputNode {
  readonly type?: string;
  /** What a node of the object's place works out (`worldMatrix`, `viewPosition`). */
  readonly scope?: string;
  /** The object a reference reads (null: the one drawn). */
  readonly object?: unknown;
  /** What of it a reference reads. */
  readonly property?: string;
  readonly isTextureNode?: boolean;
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

/** A buffer a program reads as storage. */
export type Buffered = { readonly version: number; readonly usage: number; readonly isIndirectStorageBufferAttribute?: boolean };

export interface ProgramState {
  /** Its vertex stage, as it is written. */
  readonly vertexShader?: string | null;
  readonly bindings: readonly { readonly bindings: readonly ProgramBinding[] }[];
  readonly updateNodes: readonly InputNode[];
  readonly updateBeforeNodes: readonly InputNode[];
  readonly updateAfterNodes: readonly InputNode[];
}

/** What the rule reads of a render object beyond {@link RefreshDraw}. */
export interface InputsDraw extends RefreshDraw {
  readonly renderer: object;
  readonly scene: object;
  readonly material: object;
  getNodeBuilderState(): ProgramState;
  /** three's record of the buffers it holds: the bindings' too. */
  readonly _geometries: { readonly attributes: HeldBuffers };
}

/** What is used of three's record of its buffers. */
export interface HeldBuffers {
  readonly disposeVersion: number;
  has(attribute: Buffered): boolean;
  /** `generation`: another number for each time the buffer was made. */
  get(attribute: Buffered): { readonly generation?: number };
  update(attribute: Buffered, type: number): void;
}

/** three's node frame: one for all draws, aimed at the draw it is asked for. */
export interface AimedFrame {
  renderer: object;
  scene: object;
  object: object;
  camera: object;
  material: object;
  /** Run what `node` does before a draw, where it has not yet this render (or this frame). */
  updateBeforeNode(node: InputNode): void;
  /** Run what `node` works out for a draw, where it has not yet for this object, render or frame. */
  updateNode(node: object): void;
}

/** three's `AttributeType`s of what a program reads as storage, and its `DynamicDrawUsage`: such a buffer is sent for every draw. */
const STORAGE = 3;
const INDIRECT = 4;
const DYNAMIC = 35048 satisfies typeof THREE.DynamicDrawUsage;

/** Whether what a buffer holds is to be sent for every draw, written or not. */
export const sentAlways = (b: Buffered): boolean => b.usage === DYNAMIC;

/** Send what was written into a buffer that programs read as storage since it was last sent. */
export function sendWritten(attributes: HeldBuffers, b: Buffered): void {
  attributes.update(b, b.isIndirectStorageBufferAttribute === true ? INDIRECT : STORAGE);
}

/** The floats of each kind of uniform. */
const [K_NUMBER, K_XY, K_XYZ, K_XYZW, K_RGB, K_M3, K_M4] = [0, 1, 2, 3, 4, 5, 6] as const;
const KIND_FLOATS = [1, 2, 3, 4, 3, 9, 16] as const;
type Kind = 0 | 1 | 2 | 3 | 4 | 5 | 6;

type InputUniform = { readonly node: InputNode; readonly kind: Kind; readonly floats: number };

/** What a program's draws are given of their own. */
export interface Inputs {
  /** The nodes that do something once before the first draw of a render or a frame. */
  readonly before: readonly InputNode[];
  /** The nodes that work out what draws share (the camera, the lights, where the camera was for motion), once a render or a frame for all of them. */
  readonly shared: readonly SharedNode[];
  /** The nodes that work out a value for the object drawn. */
  readonly runs: readonly InputNode[];
  /** Every node to run for an object that is elsewhere: `runs`, and where it was for motion. */
  readonly places: readonly InputNode[];
  readonly uniforms: readonly InputUniform[];
  readonly floats: number;
  readonly textures: readonly { readonly value: THREE.Texture }[];
  readonly buffers: readonly { readonly value: Buffered }[];
  /** The nodes whose value hangs on something of the object other than its place, and the uniforms they give. */
  readonly own: readonly InputNode[];
  readonly ownUniforms: readonly InputUniform[];
  readonly ownFloats: number;
  /** The numbers of the object's own that are found without running a node ({@link objectNumber}): they come after the values of `ownUniforms`. */
  readonly ownNumbers: readonly ((object: THREE.Object3D) => number)[];
  /** The nodes whose value every object in the same material has, and the uniforms that are no object's own. */
  readonly common: readonly InputNode[];
  readonly commonUniforms: readonly InputUniform[];
  readonly commonFloats: number;
  /** Those of `common` that choose a texture: draws of other materials put theirs in the same node. */
  readonly commonTextures: readonly InputNode[];
  /** Whether it reads the bones of the object drawn, which are written for every draw of it. */
  readonly bones: boolean;
}

/** The places of a skeleton's matrices in the skinned object, as three's skinning refers to them. */
const BONES = new Set(['skeleton.boneMatrices', 'skeleton.previousBoneMatrices']);

/** What a draw was last given. */
interface Given {
  readonly values: Float64Array;
  readonly textures: (THREE.Texture | null)[];
  readonly records: TextureRecord[];
  /** Whether one of its textures may be another without a word ({@link settled}: it is not). */
  readonly loose: boolean[];
  anyLoose: boolean;
  /** How the textures of plain data are read ({@link dataSamplerOf}; null: another kind). */
  readonly readAs: (DataSampler | null)[];
  readonly versions: Float64Array;
  readonly buffers: (Buffered | null)[];
  disposed: number;
  /** Refreshed fully since `values` were looked at: they are not what it was given. */
  stale: boolean;
  /** One more full refresh is owed (a change under a motion target). */
  again: boolean;
}

function kindOf(u: ProgramUniform): Kind | null {
  if (u.isNumberUniform === true) return K_NUMBER;
  if (u.isVector2Uniform === true) return K_XY;
  if (u.isVector3Uniform === true) return K_XYZ;
  if (u.isVector4Uniform === true) return K_XYZW;
  if (u.isColorUniform === true) return K_RGB;
  if (u.isMatrix3Uniform === true) return K_M3;
  if (u.isMatrix4Uniform === true) return K_M4;
  return null;
}

/** Whether a texture changes only by its version, its disposal or another taking its place. */
function settled(t: THREE.Texture): boolean {
  const f = t as { isVideoTexture?: boolean; isExternalTexture?: boolean; isStorageTexture?: boolean; mipmapsAutoUpdate?: boolean };
  if (f.isVideoTexture === true || f.isExternalTexture === true) return false;
  // One a compute pass writes has its smaller levels made again by a refresh, where it has any.
  return f.isStorageTexture !== true || f.mipmapsAutoUpdate !== true || !(t.generateMipmaps || t.mipmaps.length > 0);
}

/** What is used of three's record of its textures. */
interface HeldTextures {
  has(t: THREE.Texture): boolean;
  /** `generation`: another number for each time the texture was made. */
  get(t: THREE.Texture): { readonly initialized?: boolean; readonly generation?: number };
  /** Send what it holds where that is newer than what was sent; its generation. */
  updateTexture(t: THREE.Texture): number | undefined;
}

/** Sampler and upload flags of a plain-data texture (null: another kind of texture). */
interface DataSampler {
  readonly minFilter: number;
  readonly magFilter: number;
  readonly wrapS: number;
  readonly wrapT: number;
  readonly wrapR: number;
  readonly anisotropy: number;
  readonly flipY: boolean;
  readonly colorSpace: string;
}

/** How a texture of plain data is read, its contents aside: its sampler and which way up it is (null: another kind). */
function dataSamplerOf(t: THREE.Texture): DataSampler | null {
  const f = t as { isDataTexture?: boolean; isDataArrayTexture?: boolean; isData3DTexture?: boolean; isRenderTargetTexture?: boolean; wrapR?: number };
  if ((f.isDataTexture !== true && f.isDataArrayTexture !== true && f.isData3DTexture !== true) || f.isRenderTargetTexture === true) return null;
  return { minFilter: t.minFilter, magFilter: t.magFilter, wrapS: t.wrapS, wrapT: t.wrapT, wrapR: f.wrapR ?? 0, anisotropy: t.anisotropy, flipY: t.flipY, colorSpace: t.colorSpace };
}

function sameDataSampler(t: THREE.Texture, was: DataSampler): boolean {
  const f = t as { isDataTexture?: boolean; isDataArrayTexture?: boolean; isData3DTexture?: boolean; isRenderTargetTexture?: boolean; wrapR?: number };
  if ((f.isDataTexture !== true && f.isDataArrayTexture !== true && f.isData3DTexture !== true) || f.isRenderTargetTexture === true) return false;
  return (
    t.minFilter === was.minFilter &&
    t.magFilter === was.magFilter &&
    t.wrapS === was.wrapS &&
    t.wrapT === was.wrapT &&
    (f.wrapR ?? 0) === was.wrapR &&
    t.anisotropy === was.anisotropy &&
    t.flipY === was.flipY &&
    t.colorSpace === was.colorSpace
  );
}

/**
 * New contents of a texture of plain data (the wind's map, baked again as it changes) are sent into the one there is:
 * whether that was all, and what binds it stands.
 */
function sentInPlace(t: THREE.Texture, was: DataSampler | null, renderer: object): boolean {
  const textures = (renderer as { _textures?: HeldTextures | null })._textures;
  if (was === null || textures == null || !sameDataSampler(t, was) || !textures.has(t)) return false;
  const { initialized, generation } = textures.get(t);
  return initialized === true && generation !== undefined && textures.updateTexture(t) === generation;
}

/** three's uniforms of a texture as its node reads it (its matrix, whether it is upside down): they hang on the texture alone. */
interface TextureUniforms {
  readonly _matrixUniform?: object | null;
  readonly _flipYUniform?: object | null;
}

/** What a node that works out a value for each object reads: the object's `place`, what all objects in the material have in `common`, or (as far as one can tell) more of the object, its `own`. */
function readsOf(n: InputNode, ofTextures: ReadonlySet<unknown>): 'place' | 'common' | 'own' {
  if (isPlaceNode(n)) return 'place';
  if (ofTextures.has(n) || isMaterialNode(n)) return 'common';
  // One given a function of its own to work it out may read anything.
  if (Object.hasOwn(n, 'update')) return 'own';
  if (n.type === 'MaterialReferenceNode') return 'common';
  return n.type === 'ReferenceNode' && n.object !== null && n.object !== undefined ? 'common' : 'own';
}

/** The uniform a node's update gives its value to (undefined: not known). */
const givesTo = (n: InputNode): InputNode | undefined => (n.isUniformNode === true ? n : (n.uniformNode ?? n.node));

const floatsOf = (uniforms: readonly InputUniform[]): number => uniforms.reduce((n, u) => n + u.floats, 0);

/** What the draws of a built program are given of their own (null: it reads what cannot be compared). */
export function programInputs(state: ProgramState): Inputs | null {
  if (state.updateAfterNodes.length > 0 || state.updateBeforeNodes.some((n) => n.getUpdateBeforeType() === 'object')) return null;
  const motion = motionNodeOf(state.updateNodes);
  const shared = new Set<InputNode>();
  const own = new Map<InputNode, Kind>();
  const textures = new Set<{ readonly value: THREE.Texture }>();
  const buffers = new Set<{ readonly value: Buffered }>();
  const skeleton = new Set<unknown>(state.updateNodes.filter((n) => n.type === 'ReferenceNode' && BONES.has(n.property ?? '')).map((n) => n.node));
  let bones = false;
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
        if (sharedGroup) continue;
        if (!skeleton.has(b.nodeUniform)) return null;
        bones = true;
      } else if (b.isStorageBuffer === true) buffers.add(b.nodeUniform);
      else if ((b.isSampledTexture === true || b.isSampler === true) && b.store !== true) textures.add(b.textureNode);
      else return null;
    }
  }
  const runs = state.updateNodes.filter((n) => {
    if (n.getUpdateType() !== 'object' || n.isUniformGroup === true || (n as unknown) === motion) return false;
    // One whose value goes to what draws share is run once a render, with the shared refresh.
    const writes = givesTo(n);
    return writes === undefined || own.has(writes) || !shared.has(writes);
  });
  const forObjects = new Set(runs);
  const uniforms = [...own].map(([node, kind]) => ({ node, kind, floats: KIND_FLOATS[kind]! }));
  const ofTextures = new Set([...textures].flatMap((t) => [(t as TextureUniforms)._matrixUniform, (t as TextureUniforms)._flipYUniform]));
  const reading = (what: ReturnType<typeof readsOf>): InputNode[] => runs.filter((n) => readsOf(n, ofTextures) === what);
  const byPlace = new Set(reading('place').map(givesTo));
  const allOwn = reading('own');
  const ownRuns = allOwn.filter((n) => readerOf(n) === undefined);
  const ownNumbers = allOwn.flatMap((n) => readerOf(n) ?? []);
  const byObject = new Set(ownRuns.map(givesTo));
  const byNumber = new Set(allOwn.filter((n) => readerOf(n) !== undefined).map(givesTo));
  const ownUniforms = uniforms.filter((u) => byObject.has(u.node));
  const commonUniforms = uniforms.filter((u) => !byObject.has(u.node) && !byNumber.has(u.node) && !byPlace.has(u.node));
  const common = reading('common');
  return {
    before: state.updateBeforeNodes, shared: state.updateNodes.filter((n) => !forObjects.has(n)).map(sharedNodeOf), runs, places: state.updateNodes.filter((n) => forObjects.has(n) || (n as unknown) === motion), uniforms, floats: floatsOf(uniforms), textures: [...textures], buffers: [...buffers],
    own: ownRuns, ownUniforms, ownFloats: floatsOf(ownUniforms) + ownNumbers.length, ownNumbers,
    common, commonUniforms, commonFloats: floatsOf(commonUniforms),
    commonTextures: common.filter((n) => n.isTextureNode === true || givesTo(n)?.isTextureNode === true),
    bones,
  };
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
  if (kind === K_M3) {
    const e = v.elements;
    if (
      values[at] === e[0] && values[at + 1] === e[1] && values[at + 2] === e[2] &&
      values[at + 3] === e[3] && values[at + 4] === e[4] && values[at + 5] === e[5] &&
      values[at + 6] === e[6] && values[at + 7] === e[7] && values[at + 8] === e[8]
    ) return false;
    values[at] = e[0]!; values[at + 1] = e[1]!; values[at + 2] = e[2]!;
    values[at + 3] = e[3]!; values[at + 4] = e[4]!; values[at + 5] = e[5]!;
    values[at + 6] = e[6]!; values[at + 7] = e[7]!; values[at + 8] = e[8]!;
    return true;
  }
  if (kind === K_M4) {
    const e = v.elements;
    if (
      values[at] === e[0] && values[at + 1] === e[1] && values[at + 2] === e[2] && values[at + 3] === e[3] &&
      values[at + 4] === e[4] && values[at + 5] === e[5] && values[at + 6] === e[6] && values[at + 7] === e[7] &&
      values[at + 8] === e[8] && values[at + 9] === e[9] && values[at + 10] === e[10] && values[at + 11] === e[11] &&
      values[at + 12] === e[12] && values[at + 13] === e[13] && values[at + 14] === e[14] && values[at + 15] === e[15]
    ) return false;
    values[at] = e[0]!; values[at + 1] = e[1]!; values[at + 2] = e[2]!; values[at + 3] = e[3]!;
    values[at + 4] = e[4]!; values[at + 5] = e[5]!; values[at + 6] = e[6]!; values[at + 7] = e[7]!;
    values[at + 8] = e[8]!; values[at + 9] = e[9]!; values[at + 10] = e[10]!; values[at + 11] = e[11]!;
    values[at + 12] = e[12]!; values[at + 13] = e[13]!; values[at + 14] = e[14]!; values[at + 15] = e[15]!;
    return true;
  }
  const rgb = kind === K_RGB;
  const n = KIND_FLOATS[kind];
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

/** What draws bind: the textures and the storage buffers their program reads. */
type Binds = Pick<Inputs, 'textures' | 'buffers'>;

function newGiven(floats: number, { textures, buffers }: Binds): Given {
  return {
    values: new Float64Array(floats).fill(Number.NaN),
    textures: textures.map(() => null),
    records: textures.map(() => ({ count: 0, exchanges: 0, look: undefined })),
    loose: textures.map(() => false),
    anyLoose: false,
    readAs: textures.map(() => null),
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

/** Have `nodes` work their values out for the draw `frame` is aimed at. */
function run(nodes: readonly InputNode[], frame: unknown): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i]!;
    n.updateReference(frame);
    n.update(frame);
  }
}

/** Bring `values` up to what `uniforms` hold: whether any differed. */
function takeAll(uniforms: readonly InputUniform[], values: Float64Array): boolean {
  let changed = false;
  let at = 0;
  for (let i = 0; i < uniforms.length; i += 1) {
    const u = uniforms[i]!;
    if (u.kind === K_NUMBER) {
      const n = Number(u.node.value);
      if (values[at] !== n) {
        values[at] = n;
        changed = true;
      }
      at += 1;
      continue;
    }
    if (take(values, at, u.kind, u.node.value as Value)) changed = true;
    at += u.floats;
  }
  return changed;
}

/** Bring what `d` was given up to what its program reads now: whether a refresh would write anything. */
function changedInputs(p: Inputs, g: Given, d: InputsDraw, frame: unknown): boolean {
  run(p.runs, frame);
  const values = takeAll(p.uniforms, g.values);
  return changedBinds(p, g, d) || values;
}

/** Bring the textures and buffers `d` was given up to those its program reads now: whether they are to be bound again. */
function changedBinds(p: Binds, g: Given, d: InputsDraw): boolean {
  let changed = false;
  const { versions } = g;
  const { attributes } = d._geometries;
  const textures = p.textures;
  const gTextures = g.textures;
  const gRecords = g.records;
  const gLoose = g.loose;
  const n = textures.length;
  const anyLoose = g.anyLoose;
  let vi = 0;
  for (let i = 0; i < n; i += 1) {
    const t = textures[i]!.value;
    if (gTextures[i] === t && (!anyLoose || !gLoose[i]!)) {
      const rec = gRecords[i]!;
      if (versions[vi + 1] === rec.count && versions[vi] === t.version - rec.exchanges) {
        vi += 2;
        continue;
      }
    }
    if (gTextures[i] !== t) {
      gTextures[i] = t;
      gRecords[i] = textureRecord(t);
      g.readAs[i] = dataSamplerOf(t);
      const isLoose = !settled(t);
      gLoose[i] = isLoose;
      if (isLoose) g.anyLoose = true;
      changed = true;
    }
    const record = gRecords[i]!;
    const version = boundVersion(t, record);
    if (versions[vi + 1] !== record.count) {
      versions[vi] = version;
      versions[vi + 1] = record.count;
      changed = true;
    } else if (versions[vi] !== version) {
      versions[vi] = version;
      const isLoose = !settled(t);
      gLoose[i] = isLoose;
      if (isLoose) g.anyLoose = true;
      if (!sentInPlace(t, g.readAs[i]!, d.renderer)) {
        g.readAs[i] = dataSamplerOf(t);
        changed = true;
      }
    }
    if (gLoose[i]!) changed = true;
    vi += 2;
  }
  const buffers = p.buffers;
  if (buffers.length === 0) return changed;
  const gBuffers = g.buffers;
  const bufBase = n * 2;
  for (let i = 0; i < buffers.length; i += 1) {
    const b = buffers[i]!.value;
    if (gBuffers[i] !== b) {
      gBuffers[i] = b;
      changed = true;
    } else if (versions[bufBase + i] !== b.version || b.usage === DYNAMIC) {
      // New contents of the same buffer: sent once for all who read it, and nothing to bind again.
      sendWritten(attributes, b);
    }
    versions[bufBase + i] = b.version;
  }
  const disposed = attributes.disposeVersion;
  if (g.disposed !== disposed) {
    g.disposed = disposed;
    // Something was disposed somewhere, as with every piece that leaves a level: it matters to a draw only where it was
    // a buffer of its own (its vertex buffers three's compare looks for).
    for (let i = 0; i < buffers.length; i += 1) if (!attributes.has(buffers[i]!.value)) changed = true;
  }
  return changed;
}

/** A texture or a buffer that the nodes of the object drawn set on the way to their own value (the pools its copies are in), and what a draw was given there. */
export interface OwnBind {
  readonly node: { value: unknown };
  readonly value: unknown;
  /** A texture's version, its record and the disposals in that, as they were (null: a buffer, whose new contents are only sent). */
  readonly texture: { readonly version: number; readonly record: TextureRecord; readonly count: number } | null;
}

/** Put where a program's textures and buffers go, to see which of them a draw's own nodes set. */
const UNSET = {};

/** What the nodes of the object `frame` is aimed at set on the way. */
export function ownBindsOf(p: Inputs, frame: AimedFrame): readonly OwnBind[] {
  if (p.own.length === 0) return [];
  // (The picture a node draws itself is no one's to set.)
  const textures = p.textures.filter((t) => (t as { isRTTNode?: boolean }).isRTTNode !== true);
  const nodes = [...textures, ...p.buffers] as { value: unknown }[];
  const were = nodes.map((n) => n.value);
  for (const n of nodes) n.value = UNSET;
  // Two reads of one texture share their value: all are looked at before any is given back.
  let set: readonly boolean[] = [];
  try {
    run(p.own, frame);
    set = nodes.map((n) => n.value !== UNSET);
  } finally {
    for (let i = 0; i < nodes.length; i += 1) if (set[i] !== true) nodes[i]!.value = were[i];
  }
  return nodes.flatMap((node, i): OwnBind[] => {
    if (set[i] !== true) return [];
    const { value } = node;
    if (i >= textures.length) return [{ node, value, texture: null }];
    const t = value as THREE.Texture;
    const record = textureRecord(t);
    return [{ node, value, texture: { version: settled(t) ? boundVersion(t, record) : Number.NaN, record, count: record.count } }];
  });
}

/** Whether a draw's own nodes, having run, set something else than it was given. */
export function ownBindsChanged(binds: readonly OwnBind[]): boolean {
  for (let i = 0; i < binds.length; i += 1) {
    const { node, value, texture } = binds[i]!;
    if (node.value !== value) return true;
    if (texture !== null && (boundVersion(value as THREE.Texture, texture.record) !== texture.version || texture.record.count !== texture.count)) return true;
  }
  return false;
}

/** What the draws of one program in one material are given alike, looked at once a render for all of them (`kept-draws.ts`). */
export class CommonInputs {
  private given: Given;
  private binds: Binds;
  private hasBinds: boolean;
  private readonly hasCommon: boolean;
  private readonly hasCommonUniforms: boolean;
  private readonly hasCommonTextures: boolean;
  private renderId = Number.NaN;
  private valuesAt = Number.NaN;
  private changes = 0;
  /** Another number once a value they are given alike is another ({@link stamp} looks): each draw has its own copy of them, which is written then. */
  valueStamp = 0;

  constructor(readonly inputs: Inputs) {
    this.binds = inputs;
    this.hasBinds = inputs.textures.length > 0 || inputs.buffers.length > 0;
    this.hasCommon = inputs.common.length > 0;
    this.hasCommonUniforms = inputs.commonUniforms.length > 0;
    this.hasCommonTextures = inputs.commonTextures.length > 0;
    this.given = newGiven(inputs.commonFloats, inputs);
  }

  /** Leave out what each draw's own nodes set: it holds what the last one drawn was given. */
  leave(own: readonly OwnBind[]): void {
    const set = new Set<unknown>(own.map((b) => b.node));
    const { textures, buffers } = this.binds;
    if (!textures.some((t) => set.has(t)) && !buffers.some((b) => set.has(b))) return;
    this.binds = { textures: textures.filter((t) => !set.has(t)), buffers: buffers.filter((b) => !set.has(b)) };
    this.hasBinds = this.binds.textures.length > 0 || this.binds.buffers.length > 0;
    this.given = { ...newGiven(0, this.binds), values: this.given.values };
    this.renderId = Number.NaN;
  }

  /**
   * Whether the material is to be asked again: for its values once for each `at` (`material-looks.ts`: a frame), for the
   * textures it chooses once a render. In every frame, unlike a material's own values, which have turns there: a number
   * may go with what a buffer holds or with the camera (which half of the bones is this frame's, where a page begins),
   * and one that comes a frame late is another picture.
   */
  due(renderId: number, at: number): boolean {
    return this.valuesAt !== at || (this.renderId !== renderId && this.hasCommonTextures);
  }

  isCurrent(renderId: number, at: number): boolean {
    return this.renderId === renderId && this.valuesAt === at;
  }

  /** Fast hot-path check: 1 if current and matching, 0 if current and mismatched, -1 if stale. */
  check(renderId: number, at: number, stamp: number, values: number): number {
    if (this.renderId !== renderId || this.valuesAt !== at) return -1;
    return this.changes === stamp && this.valueStamp === values ? 1 : 0;
  }

  get currentStamp(): number {
    return this.changes;
  }

  /**
   * A number that is another one once a texture or a buffer they are given alike is another. `d`: any draw of them;
   * `frame` aimed at it (null: the material is not {@link due}). What they bind is looked at once a render.
   */
  stamp(d: InputsDraw, frame: AimedFrame | null, renderId: number, at: number): number {
    if (frame !== null && this.valuesAt !== at) {
      this.valuesAt = at;
      if (this.hasCommon) run(this.inputs.common, frame);
      if (this.hasCommonUniforms && takeAll(this.inputs.commonUniforms, this.given.values)) this.valueStamp += 1;
    } else if (frame !== null && this.renderId !== renderId && this.hasCommonTextures) {
      run(this.inputs.commonTextures, frame);
    }
    if (this.renderId !== renderId) {
      this.renderId = renderId;
      if (this.hasBinds && changedBinds(this.binds, this.given, d)) this.changes += 1;
    }
    return this.changes;
  }
}

const inputsOf = new WeakMap<ProgramState, Inputs | null>();

/** {@link programInputs}, worked out once for each program. */
export function inputsOfProgram(state: ProgramState): Inputs | null {
  let inputs = inputsOf.get(state);
  if (inputs === undefined) inputsOf.set(state, (inputs = programInputs(state)));
  return inputs;
}

/** Bring `values` up to what a program works out from the object `frame` is aimed at, its place and its numbers aside: whether any differed. */
export function ownInputsChanged(p: Inputs, values: Float64Array, frame: AimedFrame): boolean {
  run(p.own, frame);
  return takeAll(p.ownUniforms, values);
}

/** Bring `values` up to the numbers a program reads of `object` ({@link Inputs.ownNumbers}): whether any differed. */
export function ownNumbersChanged({ ownNumbers, ownFloats }: Inputs, values: Float64Array, object: THREE.Object3D): boolean {
  let changed = false;
  const at = ownFloats - ownNumbers.length;
  for (let i = 0; i < ownNumbers.length; i += 1) {
    const n = ownNumbers[i]!(object);
    if (values[at + i] === n) continue;
    values[at + i] = n;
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

const skins = (builder: NodeBuilder): boolean => (builder as unknown as { object?: { isSkinnedMesh?: boolean } | null }).object?.isSkinnedMesh === true;

/** Whether the draws of `builder` are asked what they read (a skinned draw changes every frame: three's own answer). */
export function readsByInputs(builder: NodeBuilder): boolean {
  return on && !skins(builder);
}

/** Whether three refreshes the draws of `builder` every time, and a kept one is given its bones and asked the rest (`kept-draws.ts`). */
export function keptByInputs(builder: NodeBuilder): boolean {
  return on && skins(builder);
}

/** `base` for the draws of one program with nodes: full too when something the program reads of its own changed. */
export function refreshOnInputChange(base: NeedsRefresh): NeedsRefresh {
  const { FULL, SHARED } = RenderObjectRefreshType;
  const given = new WeakMap<object, Given>();
  let inputs: Inputs | null | undefined;
  return (renderObject, frame) => {
    const refresh = base(renderObject, frame);
    const d = renderObject as InputsDraw;
    if (inputs === undefined) inputs = inputsOfProgram(d.getNodeBuilderState());
    if (inputs === null || inputs.bones) return FULL;
    let g = given.get(d);
    if (g === undefined) given.set(d, (g = newGiven(inputs.floats, inputs)));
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
