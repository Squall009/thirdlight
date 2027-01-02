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
  readonly shared: readonly SharedValues[];
}

/** One of a group's uniforms as three has it. */
interface GroupUniform {
  readonly offset: number;
  readonly nodeUniform?: { readonly node?: Valued };
  readonly [kind: `is${string}Uniform`]: boolean | undefined;
}

interface Valued {
  readonly value: unknown;
}

/** What a group of three's holds besides. */
interface UniformsGroup {
  readonly uniforms?: readonly GroupUniform[];
  /** What the buffer was given, as numbers of the page. */
  readonly values: readonly unknown[];
  updateByType(uniform: GroupUniform): boolean;
}

/** How a value is compared with what the buffer was given: a number, a vector's or a colour's parts, a matrix's rows. */
const KINDS = ['isNumberUniform', 'isVector2Uniform', 'isVector3Uniform', 'isVector4Uniform', 'isColorUniform', 'isMatrix3Uniform', 'isMatrix4Uniform'] as const;
const [NUMBER, XY, XYZ, XYZW, RGB, MATRIX3] = [0, 1, 2, 3, 4, 5];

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
  private readonly kinds: number[] = [];
  private readonly at: number[] = [];

  constructor(readonly binding: UniformsBinding) {
    const { uniforms } = binding as unknown as UniformsGroup;
    for (const u of uniforms ?? [null]) {
      const kind = u === null ? -1 : KINDS.findIndex((is) => u[is] === true);
      const node = u?.nodeUniform?.node;
      if (kind < 0 || node === undefined) {
        this.nodes = null;
        return;
      }
      this.nodes!.push(node);
      this.kinds.push(kind);
      this.at.push(u!.offset);
    }
  }

  /** The buffer is given what is another now; whether something was. */
  update(): boolean {
    const { nodes, kinds, at, binding } = this;
    if (nodes === null) return binding.update();
    const group = binding as unknown as UniformsGroup;
    const { values } = group;
    let changed = false;
    for (let i = 0; i < nodes.length; i += 1) {
      if (!stands(kinds[i]!, nodes[i]!.value, values, at[i]!) && group.updateByType(group.uniforms![i]!)) changed = true;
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
  return { own: all.filter((b) => !b.groupNode.shared), shared: all.filter((b) => b.groupNode.shared).map(sharedValuesOf) };
}

function send(b: UniformsBinding, changed: boolean, r: Sender): void {
  if (changed) r.backend.updateBinding(b);
  if (b.updateRanges.length > 0) b.clearUpdateRanges();
}

/** The uniforms of the draw's own are sent if they changed. */
export function sendOwnUniforms({ own }: DrawUniforms, r: Sender): void {
  for (let i = 0; i < own.length; i += 1) send(own[i]!, own[i]!.update(), r);
}

/** Those all draws share are sent, where they were not yet in this render (three's `Bindings.updateSharedForRender`). */
export function sendSharedUniforms({ shared }: DrawUniforms, r: Sender): void {
  for (let i = 0; i < shared.length; i += 1) {
    const { binding } = shared[i]!;
    if (r._nodes!.updateGroup(binding)) send(binding, shared[i]!.update(), r);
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
  for (let i = 0; i < nodes.length; i += 1) {
    const s = nodes[i]!;
    const { noted } = s;
    if (noted !== null && s.frame === frame && (s.byFrame ? noted.frameId === frame.frameId : noted.renderId === frame.renderId)) continue;
    frame.updateNode(s.node);
    if (noted !== null && s.frame === frame) continue;
    const found = frame.updateMap.get(s.node);
    const byRender = found?.renderId === frame.renderId;
    if (found === undefined || (!byRender && found.frameId !== frame.frameId)) continue;
    s.noted = found;
    s.byFrame = !byRender;
    s.frame = frame;
  }
}
