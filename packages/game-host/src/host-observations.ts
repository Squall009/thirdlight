/**
 * Parts of what the host tells an observer (`GameHost.observe`) that are
 * read from the running game alone.
 */
import type { Runtime } from '@thirdlight/runtime';

import type { DialogueObservation, SocketObservation } from './host-types';

/** The objects riding on sockets and where they are (world position, composed up their parents). */
export function socketsObservation(rt: Runtime, entities: readonly { readonly id: string; readonly parentId?: string }[]): { sockets?: SocketObservation[] } {
  const list = rt.socketAttachments?.() ?? [];
  if (list.length === 0) return {};
  const parents = new Map<string, string>();
  for (const e of entities) if (e.parentId !== undefined) parents.set(e.id, e.parentId);
  const p = [0, 0, 0];
  const r = [0, 0, 0, 1];
  const s = [1, 1, 1];
  const worldOf = (id: string): [number, number, number] | null => {
    if (rt.readInterpolated === undefined || !rt.readInterpolated(id, p, r, s)) return null;
    let x = p[0]!, y = p[1]!, z = p[2]!;
    // Any depth (the snapshot's chains are acyclic: validated); one longer than the objects can only loop.
    for (let cur = parents.get(id), depth = 0; cur !== undefined; cur = parents.get(cur), depth += 1) {
      if (depth > parents.size) {
        console.error(`[game-host] the parent chain of ${id} loops back on itself`);
        break;
      }
      if (!rt.readInterpolated(cur, p, r, s)) break;
      // x := parentPos + parentRot · (parentScale ⊙ x)
      const sx = x * s[0]!, sy = y * s[1]!, sz = z * s[2]!;
      const [ax, ay, az, aw] = r as [number, number, number, number];
      const tx = 2 * (ay * sz - az * sy), ty = 2 * (az * sx - ax * sz), tz = 2 * (ax * sy - ay * sx);
      x = p[0]! + sx + aw * tx + (ay * tz - az * ty);
      y = p[1]! + sy + aw * ty + (az * tx - ax * tz);
      z = p[2]! + sz + aw * tz + (ax * ty - ay * tx);
    }
    return [x, y, z];
  };
  const out: SocketObservation[] = [];
  for (const a of list.slice(0, 64)) {
    const at = worldOf(a.entityId);
    if (at !== null) out.push({ entityId: a.entityId, target: a.target, node: a.node, position: at });
  }
  return out.length > 0 ? { sockets: out } : {};
}

/**
 * The conversation as the dialogue UI shows it (read from the
 * view model the runner publishes, so threaded Play reports it the same).
 */
export function dialogueObservation(rt: Runtime): { dialogue?: DialogueObservation } {
  const d = (rt.uiView?.().model as { dialogue?: Record<string, unknown> } | undefined)?.dialogue;
  if (d === undefined || d === null || typeof d !== 'object') return {};
  const line = d['line'] as Record<string, unknown> | null | undefined;
  const choices = Array.isArray(d['choices']) ? (d['choices'] as { text?: unknown }[]) : [];
  const backlog = Array.isArray(d['backlog']) ? (d['backlog'] as { text?: unknown; speaker?: unknown; choice?: unknown }[]) : [];
  const str = (v: unknown, n = 256): string => (typeof v === 'string' ? v.slice(0, n) : '');
  return {
    dialogue: {
      running: d['active'] === true,
      dialogueId: str(d['dialogueId'], 64),
      node: str(d['node'], 64),
      kind: str(d['kind'], 16),
      line:
        line !== null && line !== undefined && typeof line === 'object'
          ? { id: str(line['id'], 64), speaker: str(line['speaker'], 64), name: str(line['plainName'], 64), expression: str(line['expression'], 32), portrait: str(line['portrait'], 64), text: str(line['text']), reveal: typeof line['reveal'] === 'number' ? line['reveal'] : 0, total: typeof line['total'] === 'number' ? line['total'] : 0, voiced: line['voiced'] === true }
          : null,
      choices: choices.slice(0, 16).map((c) => str(c.text, 128)),
      backlog: backlog.length,
      backlogTail: backlog.slice(-8).map((b) => ({ speaker: str(b.speaker, 64), text: str(b.text, 128), choice: b.choice === true })),
      backlogOpen: d['backlogOpen'] === true,
      skip: d['skipMode'] === true,
      auto: d['autoMode'] === true,
    },
  };
}
