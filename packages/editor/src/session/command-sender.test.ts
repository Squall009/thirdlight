/** What the sender adds to a command, and what of the answer it hands on. */
import { describe, expect, it } from 'vitest';

import { CommandSender, type CommandSenderHost } from './command-sender';
import { Projection } from './projection';

function sender(answer: Record<string, unknown> = {}): { send: (op: string, args: unknown) => ReturnType<CommandSender['issue']>; sent: () => unknown } {
  const projection = new Projection();
  projection.hydrate({ revision: 1, entities: [{ id: 'shelf', components: {} }] as never });
  const posted: { args: unknown }[] = [];
  const host: CommandSenderHost = {
    projectId: 'p',
    projection,
    post: async <T,>(body: unknown) => {
      posted.push(body as { args: unknown });
      return { ok: true, revision: 2, duplicated: false, change: null, ...answer } as T;
    },
    activeScene: () => 'level',
    newItemFolder: () => '',
    applyAcked: () => undefined,
    report: () => undefined,
    resync: async () => undefined,
    disposed: () => false,
  };
  const commands = new CommandSender(host);
  return { send: (op, args) => commands.issue(op, args, 1, undefined, { kind: 'browser', clientId: 'c' }, true), sent: () => posted.at(-1)?.args };
}

describe('the scene of what a command makes', () => {
  it('is the active one for new objects and pasted values, unless they go under an object', async () => {
    const { send, sent } = sender();
    await send('pasteEntities', { entities: [], parentId: null });
    expect(sent()).toEqual({ entities: [], parentId: null, sceneId: 'level' });
    await send('pasteEntities', { entities: [], parentId: 'shelf' });
    expect(sent()).toEqual({ entities: [], parentId: 'shelf' });
  });

  it('is left to the backend for copies of objects it knows, which stand beside them', async () => {
    const { send, sent } = sender();
    await send('pasteEntities', { entityIds: ['shelf'] });
    expect(sent()).toEqual({ entityIds: ['shelf'] });
  });
});

describe('the answer', () => {
  it('names every copy a paste made', async () => {
    const copies = [{ from: 'shelf', id: 'shelf-2' }, { from: 'cup', id: 'cup-2' }];
    const res = await sender({ createdId: 'shelf-2', copies }).send('pasteEntities', { entityIds: ['shelf', 'cup'] });
    expect(res).toMatchObject({ ok: true, createdId: 'shelf-2', copies });
  });
});
