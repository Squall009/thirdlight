/** Storing a drag of one or several objects: the commands it sends, over scenes and against a conflict. */
import { describe, expect, it } from 'vitest';

import { storeDrag, type DragClient } from './drag-store';
import { Gesture, type Transform } from './gesture';

const at = (x: number): Transform => ({ position: [x, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

interface Sent {
  args: Record<string, unknown>;
  expected: number;
}

/** A client over objects in scenes that answers `answers` in turn (then stores). */
function client(sceneOf: Record<string, string>, answers: ({ code: string; currentRevision?: number } | 'stored')[] = []) {
  const sent: Sent[] = [];
  const groups: number[] = [];
  const c = {
    projection: { getEntity: (id: string) => ({ id, sceneId: sceneOf[id] }) },
    entityTransform: () => at(100),
    command: (op: string, args: Record<string, unknown>, expected: number) => {
      expect(op).toBe('setTransform');
      sent.push({ args, expected });
      const answer = answers.shift() ?? 'stored';
      return Promise.resolve(answer === 'stored' ? { ok: true } : { ok: false, response: { ok: false, ...answer } });
    },
    grouped: async (action: (scope: unknown) => Promise<unknown>) => {
      const before = sent.length;
      const r = await action(c);
      groups.push(sent.length - before);
      return r;
    },
  };
  return { sent, groups, client: c as unknown as DragClient };
}
const drag = (): Gesture => new Gesture('a', 7, at(0));

describe('storing a drag', () => {
  it('sends one command for the object, and none when it was let go where it stood', async () => {
    const one = client({ a: 's' });
    expect(await storeDrag(one.client, drag(), at(2))).toEqual({ stored: true });
    expect(one.sent).toEqual([{ args: { entityId: 'a', transform: at(2) }, expected: 7 }]);
    const none = client({ a: 's' });
    expect(await storeDrag(none.client, drag(), at(0), [{ id: 'b', transform: at(1) }])).toEqual({ stored: false, refused: null });
    expect(none.sent).toEqual([]);
  });

  it('sends the objects of one scene in one command, each with its own transform', async () => {
    const c = client({ a: 's', b: 's', c: 's' });
    expect(await storeDrag(c.client, drag(), at(2), [{ id: 'b', transform: at(3) }, { id: 'c', transform: at(4) }])).toEqual({ stored: true });
    expect(c.sent).toEqual([{ args: { entityId: 'a', transform: at(2), entityIds: ['b', 'c'], transforms: [at(3), at(4)] }, expected: 7 }]);
    expect(c.groups).toEqual([]);
  });

  it('sends a command for each scene, together one step', async () => {
    const c = client({ a: 's', b: 't', c: 's' });
    expect(await storeDrag(c.client, drag(), at(2), [{ id: 'b', transform: at(3) }, { id: 'c', transform: at(4) }])).toEqual({ stored: true });
    expect(c.sent.map((s) => s.args['entityId'])).toEqual(['a', 'b']);
    expect(c.sent[0]!.args['entityIds']).toEqual(['c']);
    expect(c.groups).toEqual([2]);
  });

  it('answers a conflict once, with what is not stored yet', async () => {
    const c = client({ a: 's', b: 't' }, ['stored', { code: 'revision_conflict', currentRevision: 9 }]);
    expect(await storeDrag(c.client, drag(), at(2), [{ id: 'b', transform: at(3) }])).toEqual({ stored: true });
    expect(c.sent.map((s) => [s.args['entityId'], s.expected])).toEqual([['a', 7], ['b', 7], ['b', 9]]);
    const twice = client({ a: 's' }, [{ code: 'revision_conflict', currentRevision: 9 }, { code: 'revision_conflict', currentRevision: 10 }]);
    expect(await storeDrag(twice.client, drag(), at(2))).toMatchObject({ stored: false, refused: { response: { currentRevision: 10 } } });
    expect(twice.sent).toHaveLength(2);
  });

  it('stops at any other refusal', async () => {
    const c = client({ a: 's', b: 't' }, [{ code: 'invalid_transform' }]);
    expect(await storeDrag(c.client, drag(), at(2), [{ id: 'b', transform: at(3) }])).toMatchObject({ stored: false, refused: { response: { code: 'invalid_transform' } } });
    expect(c.sent).toHaveLength(1);
  });
});
