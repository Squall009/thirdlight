/**
 * The uniforms of kept draws, written as three writes them, with what hardly ever changes worked out once.
 *
 * three goes through all bindings of a draw each time to find the few that hold uniforms, and works out the camera, the
 * lights and the fog for each program anew where only the first of a render has anything to do. Which bindings those
 * are stands as long as three's record of the draw, and what was worked out in a render stands for the rest of it.
 */
import type { AimedFrame } from './node-inputs';

/** A binding of three's that holds uniforms, sent when one of them changed. */
export interface UniformsBinding {
  readonly isNodeUniformsGroup?: boolean;
  readonly isNodeUniformBuffer?: boolean;
  readonly groupNode: { readonly shared: boolean };
  readonly updateRanges: readonly unknown[];
  update(): boolean;
  clearUpdateRanges(): void;
}

/** The bindings of a draw that hold uniforms: those of its own, and those it shares with all draws of a render. */
export interface DrawUniforms {
  readonly own: readonly UniformsBinding[];
  readonly ownValues?: readonly SharedValues[];
  readonly shared: readonly SharedValues[];
}

/** One of a group's uniforms as three has it. */
interface GroupUniform {
  readonly offset: number;
  readonly nodeUniform?: { readonly node?: Valued };
  getType?(): string;
  readonly [kind: `is${string}Uniform`]: boolean | undefined;
}

interface Valued {
  readonly value: unknown;
}

/** What a group of three's holds besides. */
interface UniformsGroup {
  readonly uniforms?: readonly GroupUniform[];
  /** What the buffer was given, as numbers of the page. */
  readonly values: unknown[];
  readonly buffer?: Float32Array;
  addUniformUpdateRange?(uniform: GroupUniform): void;
  updateByType(uniform: GroupUniform): boolean;
}

/** How a value is compared with what the buffer was given: a number, a vector's or a colour's parts, a matrix's rows. */
const KINDS = ['isNumberUniform', 'isVector2Uniform', 'isVector3Uniform', 'isVector4Uniform', 'isColorUniform', 'isMatrix3Uniform', 'isMatrix4Uniform'] as const;
const [NUMBER, XY, XYZ, XYZW, RGB, MATRIX3] = [0, 1, 2, 3, 4, 5];
const [FLOAT_BUF, INT_BUF, UINT_BUF] = [0, 1, 2];

function bufKindOf(type: string | undefined): number {
  if (type === 'int' || type === 'ivec2' || type === 'ivec3' || type === 'ivec4') return INT_BUF;
  if (type === 'uint' || type === 'uvec2' || type === 'uvec3' || type === 'uvec4') return UINT_BUF;
  return FLOAT_BUF;
}

type Vector = { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
type Colour = { readonly r: number; readonly g: number; readonly b: number };

/** Whether `value`, one of `kind`, is what stands at `at` of `a` (as three's `UniformsGroup` compares it). */
function stands(kind: number, value: unknown, a: readonly unknown[], at: number): boolean {
  if (kind === NUMBER) return a[at] === value;
  if (kind <= XYZW) {
    const v = value as Vector;
    return a[at] === v.x && a[at + 1] === v.y && (kind === XY || a[at + 2] === v.z) && (kind !== XYZW || a[at + 3] === v.w);
  }
  if (kind === RGB) {
    const c = value as Colour;
    return a[at] === c.r && a[at + 1] === c.g && a[at + 2] === c.b;
  }
  const e = (value as { readonly elements: ArrayLike<number> }).elements;
  // (A 3 × 3 matrix's columns lie four numbers apart.)
  if (kind === MATRIX3) return a[at] === e[0] && a[at + 1] === e[1] && a[at + 2] === e[2] && a[at + 4] === e[3] && a[at + 5] === e[4] && a[at + 6] === e[5] && a[at + 8] === e[6] && a[at + 9] === e[7] && a[at + 10] === e[8];
  for (let i = 0; i < 16; i += 1) if (a[at + i] !== e[i]) return false;
  return true;
}

/**
 * What the draws of a render share (its camera, its lights, its fog) as one program has it: some fifty values, each
 * compared with what the program's buffer was given, at its first draw in every render. three asks each uniform for its
 * kind, its type and its value to do so, though only the value is ever another: the rest is held here, and three is
 * asked to write those that are not as they were.
 */
export class SharedValues {
  /** (Null: something three compares in another way is among them.) */
  private readonly nodes: Valued[] | null = [];
  private readonly kinds: Uint8Array;
  private readonly bufKinds: Uint8Array;
  private readonly at: Int32Array;
  private readonly hasAddRange: boolean;
  lastNodes: object | null = null;
  lastGroupVersion = Number.NaN;
  private bufferRef: ArrayBufferLike | null = null;
  private intBuf: Int32Array | null = null;
  private uintBuf: Uint32Array | null = null;

  constructor(readonly binding: UniformsBinding) {
    const group = binding as unknown as UniformsGroup;
    this.hasAddRange = typeof group.addUniformUpdateRange === 'function';
    const { uniforms } = group;
    const kinds: number[] = [];
    const bufKinds: number[] = [];
    const at: number[] = [];
    for (const u of uniforms ?? [null]) {
      const kind = u === null ? -1 : KINDS.findIndex((is) => u[is] === true);
      const node = u?.nodeUniform?.node;
      if (kind < 0 || node === undefined) {
        this.nodes = null;
        this.kinds = new Uint8Array(0);
        this.bufKinds = new Uint8Array(0);
        this.at = new Int32Array(0);
        return;
      }
      this.nodes!.push(node);
      kinds.push(kind);
      bufKinds.push(bufKindOf(u!.getType?.()));
      at.push(u!.offset);
    }
    this.kinds = Uint8Array.from(kinds);
    this.bufKinds = Uint8Array.from(bufKinds);
    this.at = Int32Array.from(at);
  }

  private viewFor(buf: Float32Array, bufKind: number): Float32Array | Int32Array | Uint32Array {
    if (bufKind === FLOAT_BUF) return buf;
    if (buf.buffer !== this.bufferRef) {
      this.bufferRef = buf.buffer;
      this.intBuf = null;
      this.uintBuf = null;
    }
    if (bufKind === INT_BUF) return (this.intBuf ??= new Int32Array(buf.buffer));
    return (this.uintBuf ??= new Uint32Array(buf.buffer));
  }

  /** The buffer is given what is another now; whether something was. */
  update(): boolean {
    const { nodes, kinds, bufKinds, at, binding } = this;
    if (nodes === null) return binding.update();
    const group = binding as unknown as UniformsGroup;
    const { values } = group;
    const uniforms = group.uniforms!;
    const buf = group.buffer;
    const len = nodes.length;
    let changed = false;
    if (buf === undefined || !this.hasAddRange) {
      for (let i = 0; i < len; i += 1) {
        if (!stands(kinds[i]!, nodes[i]!.value, values, at[i]!) && group.updateByType(uniforms[i]!)) changed = true;
      }
      return changed;
    }
    for (let i = 0; i < len; i += 1) {
      const o = at[i]!;
      const v = nodes[i]!.value;
      if (v === null || v === undefined) {
        if (group.updateByType(uniforms[i]!)) changed = true;
        continue;
      }
      switch (kinds[i]!) {
        case NUMBER: {
          if (values[o] !== v) {
            const bk = bufKinds[i]!;
            const b = bk === FLOAT_BUF ? buf : this.viewFor(buf, bk);
            b[o] = values[o] = v as number;
            group.addUniformUpdateRange!(uniforms[i]!);
            changed = true;
          }
          break;
        }
        case XY: {
          const vec = v as Vector;
          if (values[o] !== vec.x || values[o + 1] !== vec.y) {
            const bk = bufKinds[i]!;
            const b = bk === FLOAT_BUF ? buf : this.viewFor(buf, bk);
            b[o] = values[o] = vec.x;
            b[o + 1] = values[o + 1] = vec.y;
            group.addUniformUpdateRange!(uniforms[i]!);
            changed = true;
          }
          break;
        }
        case XYZ: {
          const vec = v as Vector;
          if (values[o] !== vec.x || values[o + 1] !== vec.y || values[o + 2] !== vec.z) {
            const bk = bufKinds[i]!;
            const b = bk === FLOAT_BUF ? buf : this.viewFor(buf, bk);
            b[o] = values[o] = vec.x;
            b[o + 1] = values[o + 1] = vec.y;
            b[o + 2] = values[o + 2] = vec.z;
            group.addUniformUpdateRange!(uniforms[i]!);
            changed = true;
          }
          break;
        }
        case XYZW: {
          const vec = v as Vector;
          if (values[o] !== vec.x || values[o + 1] !== vec.y || values[o + 2] !== vec.z || values[o + 3] !== vec.w) {
            const bk = bufKinds[i]!;
            const b = bk === FLOAT_BUF ? buf : this.viewFor(buf, bk);
            b[o] = values[o] = vec.x;
            b[o + 1] = values[o + 1] = vec.y;
            b[o + 2] = values[o + 2] = vec.z;
            b[o + 3] = values[o + 3] = vec.w;
            group.addUniformUpdateRange!(uniforms[i]!);
            changed = true;
          }
          break;
        }
        case RGB: {
          const c = v as Colour;
          if (values[o] !== c.r || values[o + 1] !== c.g || values[o + 2] !== c.b) {
            buf[o] = values[o] = c.r;
            buf[o + 1] = values[o + 1] = c.g;
            buf[o + 2] = values[o + 2] = c.b;
            group.addUniformUpdateRange!(uniforms[i]!);
            changed = true;
          }
          break;
        }
        case MATRIX3: {
          const e = (v as { readonly elements: ArrayLike<number> }).elements;
          if (
            values[o] !== e[0] || values[o + 1] !== e[1] || values[o + 2] !== e[2] ||
            values[o + 4] !== e[3] || values[o + 5] !== e[4] || values[o + 6] !== e[5] ||
            values[o + 8] !== e[6] || values[o + 9] !== e[7] || values[o + 10] !== e[8]
          ) {
            buf[o] = values[o] = e[0]!;
            buf[o + 1] = values[o + 1] = e[1]!;
            buf[o + 2] = values[o + 2] = e[2]!;
            buf[o + 4] = values[o + 4] = e[3]!;
            buf[o + 5] = values[o + 5] = e[4]!;
            buf[o + 6] = values[o + 6] = e[5]!;
            buf[o + 8] = values[o + 8] = e[6]!;
            buf[o + 9] = values[o + 9] = e[7]!;
            buf[o + 10] = values[o + 10] = e[8]!;
            group.addUniformUpdateRange!(uniforms[i]!);
            changed = true;
          }
          break;
        }
        default: {
          const e = (v as { readonly elements: ArrayLike<number> }).elements;
          if (
            values[o] !== e[0] || values[o + 1] !== e[1] || values[o + 2] !== e[2] || values[o + 3] !== e[3] ||
            values[o + 4] !== e[4] || values[o + 5] !== e[5] || values[o + 6] !== e[6] || values[o + 7] !== e[7] ||
            values[o + 8] !== e[8] || values[o + 9] !== e[9] || values[o + 10] !== e[10] || values[o + 11] !== e[11] ||
            values[o + 12] !== e[12] || values[o + 13] !== e[13] || values[o + 14] !== e[14] || values[o + 15] !== e[15]
          ) {
            buf[o] = values[o] = e[0]!;
            buf[o + 1] = values[o + 1] = e[1]!;
            buf[o + 2] = values[o + 2] = e[2]!;
            buf[o + 3] = values[o + 3] = e[3]!;
            buf[o + 4] = values[o + 4] = e[4]!;
            buf[o + 5] = values[o + 5] = e[5]!;
            buf[o + 6] = values[o + 6] = e[6]!;
            buf[o + 7] = values[o + 7] = e[7]!;
            buf[o + 8] = values[o + 8] = e[8]!;
            buf[o + 9] = values[o + 9] = e[9]!;
            buf[o + 10] = values[o + 10] = e[10]!;
            buf[o + 11] = values[o + 11] = e[11]!;
            buf[o + 12] = values[o + 12] = e[12]!;
            buf[o + 13] = values[o + 13] = e[13]!;
            buf[o + 14] = values[o + 14] = e[14]!;
            buf[o + 15] = values[o + 15] = e[15]!;
            group.addUniformUpdateRange!(uniforms[i]!);
            changed = true;
          }
          break;
        }
      }
    }
    return changed;
  }
}

/** One for each group: every draw of a program has the same. */
const sharedValues = new WeakMap<UniformsBinding, SharedValues>();

function sharedValuesOf(b: UniformsBinding): SharedValues {
  let s = sharedValues.get(b);
  if (s === undefined) sharedValues.set(b, (s = new SharedValues(b)));
  return s;
}

/** What is used of three's renderer to send them. */
interface Sender {
  readonly backend: { updateBinding(binding: object): void };
  readonly _nodes?: { updateGroup(binding: object): boolean };
}

export function uniformsOf(groups: readonly { readonly bindings: readonly unknown[] }[]): DrawUniforms {
  const all = groups.flatMap(({ bindings }) => bindings as readonly UniformsBinding[]).filter((b) => b.isNodeUniformsGroup === true || b.isNodeUniformBuffer === true);
  const own = all.filter((b) => !b.groupNode.shared);
  return { own, ownValues: own.map((b) => new SharedValues(b)), shared: all.filter((b) => b.groupNode.shared).map(sharedValuesOf) };
}

function send(b: UniformsBinding, changed: boolean, r: Sender): void {
  if (changed) r.backend.updateBinding(b);
  if (b.updateRanges.length > 0) b.clearUpdateRanges();
}

/** The uniforms of the draw's own are sent if they changed. */
export function sendOwnUniforms({ own, ownValues }: DrawUniforms, r: Sender): void {
  if (ownValues !== undefined) {
    for (let i = 0; i < own.length; i += 1) send(own[i]!, ownValues[i]!.update(), r);
  } else {
    for (let i = 0; i < own.length; i += 1) send(own[i]!, own[i]!.update(), r);
  }
}

/** Those all draws share are sent, where they were not yet in this render (three's `Bindings.updateSharedForRender`). */
export function sendSharedUniforms({ shared }: DrawUniforms, r: Sender): void {
  const nodes = r._nodes!;
  for (let i = 0; i < shared.length; i += 1) {
    const sv = shared[i]!;
    const { binding } = sv;
    const gn = binding.groupNode as { readonly shared?: boolean; readonly updateType?: string; readonly version?: number };
    const ver = gn.updateType !== 'object' ? gn.version : undefined;
    if (typeof ver === 'number' && sv.lastNodes === nodes && sv.lastGroupVersion === ver) continue;
    const updated = nodes.updateGroup(binding);
    if (typeof ver === 'number') {
      sv.lastNodes = nodes;
      sv.lastGroupVersion = ver;
    }
    if (updated) send(binding, sv.update(), r);
  }
}

/** What three's node frame notes of a node it ran. */
interface NotingFrame extends AimedFrame {
  readonly renderId: number;
  readonly frameId: number;
  readonly updateMap: { get(node: object): { readonly renderId: number; readonly frameId: number } | undefined };
}

/** A node that works out what draws share, and where three notes when it last did (null: it notes nothing, so it runs each time). */
export interface SharedNode {
  readonly node: object;
  frame: object | null;
  noted: { readonly renderId: number; readonly frameId: number } | null;
  /** It is done once a frame, not once a render. */
  byFrame: boolean;
}

const sharedNodes = new WeakMap<object, SharedNode>();

/** One for each node, whichever programs read it. */
export function sharedNodeOf(node: object): SharedNode {
  let s = sharedNodes.get(node);
  if (s === undefined) sharedNodes.set(node, (s = { node, frame: null, noted: null, byFrame: false }));
  return s;
}

/**
 * Run those of `nodes` that three would run now. Its own note is what is read, so a render within this one that had them
 * work out its own camera has them run again; only finding the note anew each time is spared.
 */
export function runShared(nodes: readonly SharedNode[], aimed: AimedFrame): void {
  const frame = aimed as NotingFrame;
  const { renderId, frameId } = frame;
  for (let i = 0; i < nodes.length; i += 1) {
    const s = nodes[i]!;
    const { noted } = s;
    if (noted !== null && s.frame === frame && (s.byFrame ? noted.frameId === frameId : noted.renderId === renderId)) continue;
    frame.updateNode(s.node);
    if (noted !== null && s.frame === frame) continue;
    const found = frame.updateMap.get(s.node);
    const byRender = found?.renderId === renderId;
    if (found === undefined || (!byRender && found.frameId !== frameId)) continue;
    s.noted = found;
    s.byFrame = !byRender;
    s.frame = frame;
  }
}
