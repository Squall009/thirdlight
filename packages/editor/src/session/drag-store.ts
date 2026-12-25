/**
 * Stores where a drag of the gizmo left its objects, as one edit: the gesture
 * of the object the gizmo stands on decides whether there is anything to
 * store and answers a conflict once (gesture.ts), and the others go with it.
 * A command edits one scene, so a drag over several scenes is a command for
 * each, together one undo step. A prop's block footprint follows it in the
 * same command (the backend writes it).
 */
import type { CommandResult } from './command-sender';
import type { SessionClient } from './client';
import { byScene, editArgs } from './edit-selection';
import type { Gesture, Transform } from './gesture';

/** Another object of a drag, and where it was left. */
export interface Dragged {
  readonly id: string;
  readonly transform: Transform;
}

export type DragClient = Pick<SessionClient, 'command' | 'entityTransform' | 'grouped' | 'projection'>;
type Refusal = Extract<CommandResult, { ok: false }>;

/**
 * `stored`: all of it, and the change comes back like any other. Otherwise the
 * view goes back to what is stored: there was nothing to store, or a command
 * was refused (`refused`).
 */
export type DragOutcome = { readonly stored: true } | { readonly stored: false; readonly refused: Refusal | null };

export async function storeDrag(client: DragClient, gesture: Gesture, to: Transform, others: readonly Dragged[] = []): Promise<DragOutcome> {
  gesture.setLocal(to);
  const decided = gesture.decideCommit();
  if (decided.kind !== 'commit') return { stored: false, refused: null };
  const left = byScene([{ id: gesture.entityId, transform: to }, ...others].map((o) => ({ id: o.id, value: { ...o.transform }, sceneId: client.projection.getEntity(o.id)?.sceneId })));
  /** Sends what is not stored yet; the refusal, or null once all of it is. */
  const send = async (c: DragClient, expectedRevision: number): Promise<Refusal | null> => {
    for (let edits = left[0]; edits !== undefined; edits = left[0]) {
      const res = await c.command('setTransform', editArgs(edits, 'transform', 'transforms')!, expectedRevision);
      if (!res.ok) return res;
      left.shift();
    }
    return null;
  };
  const store = async (c: DragClient): Promise<DragOutcome> => {
    let next = decided;
    for (;;) {
      const refused = await send(c, next.command.expectedRevision);
      if (refused === null) return { stored: true };
      const { response } = refused;
      if (response.ok || response.code !== 'revision_conflict') return { stored: false, refused };
      const again = gesture.handleResult({ ok: false, code: 'revision_conflict', currentRevision: response.currentRevision ?? 0 }, () => client.entityTransform(gesture.entityId) ?? to);
      if (again.kind !== 'commit') return { stored: false, refused };
      next = again;
    }
  };
  return left.length > 1 ? client.grouped(store) : store(client);
}
