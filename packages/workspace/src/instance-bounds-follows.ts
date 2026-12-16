/**
 * Instance sets' bounds (`instances.bounds`), written by the backend only: always the box of the set's stored buffer.
 *
 * - Before the command: a client's own bounds never count. A `setComponent` of `instances` carries each set's stored
 *   bounds in place of what was sent (so a re-sent component, or a no-op on a set without bounds, is still a
 *   `no_change`); a create or paste drops them. Never refused: a client may send back what it read.
 * - After the command's own change: every set the command wrote (new, or its component changed) is given the bounds of
 *   its buffer as a follow-up in the same transaction (`applyFollows`: one revision, one undo step), or loses them when
 *   its buffer has none (no copies, a float not finite). Undo puts the command's value back, then its inverse; redo
 *   replays what was written. A set the command did not write keeps what it has: a stored set gains bounds at its
 *   next write, never on open.
 */
import type { ComponentFollow, SceneDocument } from '@thirdlight/commands';
import { isPlainObject } from '@thirdlight/shared';
import { instanceBoundsOfBytes, sameInstanceBounds, type InstanceBounds, type InstancesComponent } from '@thirdlight/project-model';

import { readSourceBlob } from './content-store';
import type { StrokeBuffer } from './instance-strokes';
import { contentCtx } from './service-content';
import type { Core, ProjectSession } from './session';

type Entity = { id: string; components: Record<string, unknown> };
type Obj = Record<string, unknown>;

/** A component value with `bounds` set to `b` (absent: none). */
function withBounds(v: Obj, b: InstanceBounds | undefined): Obj {
  const { bounds: _sent, ...rest } = v;
  return b === undefined ? rest : { ...rest, bounds: b };
}

/** An entity payload (create, paste) without bounds on its instance set. */
function entityWithout(e: unknown): unknown {
  if (!isPlainObject(e) || !isPlainObject(e['components']) || !isPlainObject(e['components']['instances']) || !('bounds' in e['components']['instances'])) return e;
  return { ...e, components: { ...e['components'], instances: withBounds(e['components']['instances'], undefined) } };
}

/**
 * The command's arguments with a client's bounds replaced (see the file's note); null: the op sends no set.
 * `stored(entityId)`: the set's stored component (undefined: none).
 */
export function replaceSentBounds(op: string, args: Obj, stored: (entityId: unknown) => InstancesComponent | undefined): Obj | null {
  if (op === 'setComponent' && args['component'] === 'instances') {
    const carry = (id: unknown, v: unknown): unknown => (isPlainObject(v) ? withBounds(v, stored(id)?.bounds) : v);
    const value = carry(args['entityId'], args['value']);
    const ids: unknown[] = Array.isArray(args['entityIds']) ? args['entityIds'] : [];
    if (ids.length === 0) return { ...args, value };
    // Several sets: each carries its own (one value shared by all becomes one a set).
    const given = Array.isArray(args['values']) ? (args['values'] as unknown[]) : null;
    return { ...args, value, values: ids.map((id, i) => carry(id, given !== null ? given[i] : args['value'])) };
  }
  if (op === 'createEntity') return { ...args, ...(args['components'] !== undefined ? { components: (entityWithout({ components: args['components'] }) as Obj)['components'] } : {}) };
  if ((op === 'createEntities' || op === 'pasteEntities') && Array.isArray(args['entities'])) return { ...args, entities: (args['entities'] as unknown[]).map(entityWithout) };
  return null;
}

/**
 * The follow-ups that give every set the command wrote (from `before` to `after`) its buffer's bounds. A buffer that
 * cannot be read is left for the commit's blob check to refuse. `stroke`: a brush stroke's buffer, not yet published.
 */
export function planInstanceBounds(core: Core, s: ProjectSession, before: SceneDocument, after: SceneDocument, stroke: StrokeBuffer | null): ComponentFollow[] {
  const was = new Map((before.entities as unknown as Entity[]).map((e) => [e.id, e.components['instances'] as InstancesComponent | undefined]));
  const follows: ComponentFollow[] = [];
  for (const e of after.entities as unknown as Entity[]) {
    const inst = e.components['instances'] as InstancesComponent | undefined;
    if (inst === undefined) continue;
    const prev = was.get(e.id);
    if (prev !== undefined && JSON.stringify(prev) === JSON.stringify(inst)) continue;
    let want: InstanceBounds | undefined;
    if (prev !== undefined && prev.bounds !== undefined && prev.buffer === inst.buffer && prev.count === inst.count) want = prev.bounds;
    else {
      const bytes = stroke !== null && stroke.digest === inst.buffer ? stroke.bytes : bufferBytes(core, s, inst.buffer);
      if (bytes === null) continue;
      want = instanceBoundsOfBytes(bytes, inst.count);
    }
    if (sameInstanceBounds(inst.bounds, want)) continue;
    follows.push({ entityId: e.id, component: 'instances', restore: inst, next: withBounds(inst as unknown as Obj, want) });
  }
  return follows;
}

function bufferBytes(core: Core, s: ProjectSession, digest: string): Uint8Array | null {
  const r = readSourceBlob(core, contentCtx(s), { digest });
  return r.ok ? r.bytes : null;
}
