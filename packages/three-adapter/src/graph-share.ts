/**
 * Graph materials that draw through one program.
 *
 * three shares a node build between two materials only when their node trees
 * are the same objects (a node's cache key holds its id), so materials that
 * run one graph over different textures each built their own program: a town
 * whose props each wear their own tile built a program a prop, byte for byte
 * the same. Here such materials share one set of nodes, a **bank**: its
 * textures are nodes that read the drawn material's own table each time an
 * object is refreshed, as three's own material maps do.
 *
 * What may differ inside a bank is which textures are read, never anything a
 * shader is written from: the share key holds the graph's canonical text with
 * its texture ids numbered in reading order, and each texture's traits
 * (dimension, type, colour space, filters, wrapping, array layers).
 *
 * A material's table is an own `_` property, which three's program key skips
 * and a material variant copies with the material's other values. A clone
 * carries it ({@link carryGraphOnClone}): three's own copies neither it nor the `userData`
 * objects it would write out as JSON (a list of textures among them).
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { TextureNode } from 'three/webgpu';

import type { CompiledMaterialGraph, N, SamplerLike } from './material-graph-types';
import { readsMaterialOnly } from './place-nodes';

/** Own property of a graph material that draws through a bank ({@link GraphTextures}). */
const TABLE = '_tlGraphTextures';

/** What one material puts in its bank's nodes. */
export interface GraphTextures {
  readonly bank: GraphBank;
  /** By slot. */
  readonly textures: readonly THREE.Texture[];
  /** The key its objects store parameter overrides under. */
  readonly overrideKey: string;
  /** What its nodes read of it beside textures ({@link GraphBank.value}), by name. */
  readonly values?: Readonly<Record<string, unknown>>;
}

type Frame = { readonly object?: THREE.Object3D | null; readonly material?: THREE.Material | null } | null | undefined;

const tableOn = (m: THREE.Material | null | undefined): GraphTextures | undefined => (m as unknown as Record<string, unknown> | null | undefined)?.[TABLE] as GraphTextures | undefined;

/** The material a shadow pass draws its caster from now (null: none): the pass's own material stands in for it. */
let shadowCaster: THREE.Material | null = null;

/** A shadow pass draws a caster wearing `material` from now; the answer goes back to {@link leaveCaster} when it is drawn. */
export function enterCaster(material: THREE.Material): THREE.Material | null {
  const before = shadowCaster;
  shadowCaster = material;
  return before;
}

/** The caster entered last is drawn: back to the one it was drawn inside of. */
export function leaveCaster(before: THREE.Material | null): void {
  shadowCaster = before;
}

/** The caster a shadow pass draws now (null: none). */
export const casterDrawn = (): THREE.Material | null => shadowCaster;

let banks = 0;

/** The texture nodes a set of materials share; the slot of a texture is the order the compile first read it in. */
export class GraphBank {
  readonly id = (banks += 1);
  private readonly slots = new Map<THREE.Texture, GraphTextureNode>();

  /** The node every read of `t` in this compile goes through. */
  node(t: THREE.Texture): N {
    let n = this.slots.get(t);
    if (n === undefined) {
      n = new GraphTextureNode(t);
      n.bank = this;
      n.slot = this.slots.size;
      // Made without a UV, three would put the texture's own transform on every read; a graph's UV is already final.
      n.updateMatrix = false;
      // Two slots that hold one texture in this material may hold two in the next: never bound as one.
      (n as N).mergeable = false;
      this.slots.set(t, n);
    }
    return n;
  }

  /** A uniform holding the drawn material's own value `name`. */
  value<T>(name: string, initial: T): N {
    return readsMaterialOnly((TSL.uniform as (v: unknown) => N)(initial).onObjectUpdate((frame: Frame) => this.tableOf(frame)?.values?.[name]));
  }

  /** The textures read, by slot. */
  textures(): THREE.Texture[] {
    return [...this.slots.keys()];
  }

  /**
   * The table of the material drawn now: the drawn material's, or (a pass drawing with a material of its own: a
   * shadow, a depth pass) the one the object wears. Null when none of them draws through this bank.
   */
  tableOf(frame: Frame): GraphTextures | null {
    const own = tableOn(frame?.material);
    if (own?.bank === this) return own;
    const caster = tableOn(shadowCaster);
    if (caster?.bank === this) return caster;
    const worn = (frame?.object as THREE.Mesh | null | undefined)?.material;
    if (Array.isArray(worn)) {
      for (const m of worn) if (tableOn(m)?.bank === this) return tableOn(m)!;
      return null;
    }
    const t = tableOn(worn);
    return t?.bank === this ? t : null;
  }
}

/** A texture read from the drawn material's table. */
class GraphTextureNode extends TextureNode {
  bank: GraphBank | null = null;
  slot = -1;
  constructor(...of: ConstructorParameters<typeof TextureNode>) {
    super(...of);
    readsMaterialOnly(this);
  }
  override clone(): this {
    const c = super.clone() as this;
    c.bank = this.bank;
    c.slot = this.slot;
    // three's clone takes the setting from the UV it is made with, and this one is given its UV after.
    c.updateMatrix = this.updateMatrix;
    return c;
  }
  override update(frame: Parameters<TextureNode['update']>[0]): ReturnType<TextureNode['update']> {
    const t = this.bank?.tableOf(frame as Frame)?.textures[this.slot];
    // A read at a UV of its own writes through to the slot's node.
    if (t !== undefined) this.value = t;
    return undefined;
  }
}
// Always per object: a texture node has no update of its own in three (`updateType` none), so this one would never run.
Object.defineProperty(GraphTextureNode.prototype, 'updateType', { get: () => TSL.NodeUpdateType.OBJECT, set: () => undefined, configurable: true });

/** What of a texture a shader is written from (WGSL's texture type, a manual filter or wrap, a colour conversion, its last layer) or its bind group is laid out by. */
export function textureTraits(t: THREE.Texture): string {
  const x = t as THREE.Texture & Record<string, unknown>;
  const kind = ['isCubeTexture', 'isData3DTexture', 'is3DTexture', 'isDataArrayTexture', 'isCompressedArrayTexture', 'isArrayTexture', 'isDepthTexture', 'isVideoTexture', 'isStorageTexture', 'isRenderTargetTexture'].map((k) => (x[k] === true ? 1 : 0)).join('');
  const layers = (t.image as { depth?: number } | null | undefined)?.depth ?? 1;
  return [kind, layers, t.type, t.colorSpace, t.magFilter, t.minFilter, t.wrapS, t.wrapT, t.channel, t.mapping, (x['normalized'] as boolean | undefined) ?? ''].join(',');
}

/** The reads of one compile, kept while it runs: which textures the graph asked for, in order, and what each became. */
export class GraphReads {
  readonly bank = new GraphBank();
  private readonly assets = new Map<string, number>();
  private readonly asked: string[] = [];

  /** The graph asked for `assetId` through `sampler`: `t` is what it reads (a string: why it reads none). */
  read(assetId: string, sampler: SamplerLike, t: THREE.Texture | 'loading' | 'missing'): void {
    let i = this.assets.get(assetId);
    if (i === undefined) this.assets.set(assetId, (i = this.assets.size));
    if (typeof t !== 'string') this.bank.node(t);
    this.asked.push(`${i}:${typeof t === 'string' ? t : this.bank.textures().indexOf(t)}:${sampler.colorSpace},${sampler.wrap},${sampler.filter}`);
  }

  /** What a material must have in common with another to draw through its bank; `canonical`: the compile's whole input. */
  shareKey(canonical: string): string {
    // Ids stand as whole JSON strings in the canonical text.
    const text = canonical.replace(/"(?:[^"\\]|\\.)*"/g, (s) => {
      const i = this.assets.get(JSON.parse(s) as string);
      return i === undefined ? s : `"\u0001${i}"`;
    });
    return `${text}\u0000${this.asked.join(';')}\u0000${this.bank.textures().map(textureTraits).join(';')}`;
  }
}

/** Banks nothing draws through are kept for a scene read again, this many of them. */
const IDLE_BANKS = 32;

interface Shared {
  readonly key: string;
  readonly bank: GraphBank;
  readonly slots: CompiledMaterialGraph['slots'];
  users: number;
}

/** The banks of a material library, by share key. */
export class GraphBanks {
  private readonly byKey = new Map<string, Shared>();
  private readonly of = new WeakMap<CompiledMaterialGraph, { readonly shared: Shared; readonly table: GraphTextures }>();

  /** Banks held (diagnostics, tests). */
  get size(): number {
    return this.byKey.size;
  }

  /** `compiled`, drawn through the nodes of the first compile with its share key (its own when it is the first). */
  share(compiled: CompiledMaterialGraph, reads: GraphReads, canonical: string, overrideKey: string): CompiledMaterialGraph {
    const key = reads.shareKey(canonical);
    let shared = this.byKey.get(key);
    if (shared === undefined) shared = { key, bank: reads.bank, slots: compiled.slots, users: 0 };
    else this.byKey.delete(key);
    // Last in the map: the banks gone longest without a new user are let go first.
    this.byKey.set(key, shared);
    shared.users += 1;
    const out: CompiledMaterialGraph = { ...compiled, slots: shared.slots };
    this.of.set(out, { shared, table: { bank: shared.bank, textures: reads.bank.textures(), overrideKey } });
    return out;
  }

  /** Put `compiled`'s textures on the material that draws it (or take the last compile's off). */
  dress(material: THREE.Material, compiled: CompiledMaterialGraph): void {
    const table = this.of.get(compiled)?.table;
    const m = material as unknown as Record<string, unknown>;
    if (table !== undefined) m[TABLE] = table;
    else delete m[TABLE];
  }

  /** `compiled` is no longer drawn. */
  release(compiled: CompiledMaterialGraph): void {
    const s = this.of.get(compiled)?.shared;
    if (s === undefined) return;
    this.of.delete(compiled);
    s.users -= 1;
    let idle = 0;
    for (const x of this.byKey.values()) if (x.users === 0) idle += 1;
    for (const x of this.byKey.values()) {
      if (idle <= IDLE_BANKS) break;
      if (x.users > 0) continue;
      this.byKey.delete(x.key);
      idle -= 1;
    }
  }
}

/** Make `material` draw through `bank` with `textures` in its slots and its own `values` (nodes shared outside a material library). */
export function drawThroughBank(material: THREE.Material, bank: GraphBank, textures: readonly THREE.Texture[], values: Readonly<Record<string, unknown>> = {}): void {
  (material as unknown as Record<string, unknown>)[TABLE] = { bank, textures, overrideKey: '', values } satisfies GraphTextures;
}

/**
 * What of a texture its reads are written from: nothing for a plain 2D image, whatever its size, format or
 * wrapping, so materials keep one program over any of them. One filtered nearest both ways is apart: three reads it by
 * texel, with no sampler bound, and a slot of the two kinds would be written for one and bound for the other.
 */
export function textureShape(t: THREE.Texture): string {
  const x = t as unknown as Record<string, unknown>;
  const kind = ['isCubeTexture', 'isData3DTexture', 'isDataArrayTexture', 'isCompressedArrayTexture', 'isArrayTexture', 'isDepthTexture', 'isVideoTexture', 'isRenderTargetTexture'].filter((k) => x[k] === true);
  if (t.type !== THREE.UnsignedByteType && t.type !== THREE.HalfFloatType) kind.push(String(t.type));
  if (t.minFilter === THREE.NearestFilter && t.magFilter === THREE.NearestFilter) kind.push('texel');
  return kind.join(',');
}

/** The bank `material` draws through, by id (null: none): two materials of one bank whose other values key alike share a program. */
export function graphBankOf(material: THREE.Material): number | null {
  return tableOn(material)?.bank.id ?? null;
}

/** Make `material.clone()` carry its table and its `userData` as they are (the clone's clones too). */
export function carryGraphOnClone(material: THREE.Material): void {
  Object.defineProperty(material, 'clone', { value: cloneGraphMaterial, enumerable: false, configurable: true, writable: true });
}

function cloneGraphMaterial(this: THREE.Material): THREE.Material {
  const kept = this.userData;
  this.userData = {};
  let c: THREE.Material;
  try {
    c = (Object.getPrototypeOf(this) as THREE.Material).clone.call(this);
  } finally {
    this.userData = kept;
  }
  c.userData = { ...kept };
  const table = tableOn(this);
  if (table !== undefined) (c as unknown as Record<string, unknown>)[TABLE] = table;
  carryGraphOnClone(c);
  return c;
}
