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
  readonly shared: readonly UniformsBinding[];
}

/** What is used of three's renderer to send them. */
interface Sender {
  readonly backend: { updateBinding(binding: object): void };
  readonly _nodes?: { updateGroup(binding: object): boolean };
}

export function uniformsOf(groups: readonly { readonly bindings: readonly unknown[] }[]): DrawUniforms {
  const all = groups.flatMap(({ bindings }) => bindings as readonly UniformsBinding[]).filter((b) => b.isNodeUniformsGroup === true || b.isNodeUniformBuffer === true);
  return { own: all.filter((b) => !b.groupNode.shared), shared: all.filter((b) => b.groupNode.shared) };
}

function send(b: UniformsBinding, r: Sender): void {
  if (b.update()) r.backend.updateBinding(b);
  if (b.updateRanges.length > 0) b.clearUpdateRanges();
}

/** The uniforms of the draw's own are sent if they changed. */
export function sendOwnUniforms({ own }: DrawUniforms, r: Sender): void {
  for (let i = 0; i < own.length; i += 1) send(own[i]!, r);
}

/** Those all draws share are sent, where they were not yet in this render (three's `Bindings.updateSharedForRender`). */
export function sendSharedUniforms({ shared }: DrawUniforms, r: Sender): void {
  for (let i = 0; i < shared.length; i += 1) if (r._nodes!.updateGroup(shared[i]!)) send(shared[i]!, r);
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
