/**
 * The Inspector's New world… with a fake host: the form read into the one
 * `createVoxelWorld` command (an empty start, or flat ground as a square on
 * the origin) and then one `setComponent` pointing the object at the world,
 * its other settings kept; a refused create sends nothing more, a form that
 * cannot be sent sends nothing.
 */
import { describe, expect, it } from 'vitest';
import { makeNewWorld, newWorldArgs, newWorldForm, type NewWorldHost } from './voxel-world-create';

/** A host that answers each op as `answers` says (default applied) and keeps what was sent. */
function fakeHost(answers: Record<string, { ok: true } | { ok: false; code?: string; message?: string }> = {}): NewWorldHost & { sent: Array<{ op: string; args: Record<string, unknown> }> } {
  const sent: Array<{ op: string; args: Record<string, unknown> }> = [];
  return {
    sent,
    command: (op, args) => {
      sent.push({ op, args });
      return Promise.resolve(answers[op] ?? { ok: true });
    },
  };
}

const COMPONENT = { world: 'old', bakeLevel: 1 };

describe('New world… in the voxel world section', () => {
  it('opens on flat ground in the first terrain material, named after the worlds taken', () => {
    expect(newWorldForm([{ id: 9 }, { id: 4 }], ['world-1'])).toEqual({ name: 'world-2', start: 'flat', height: 0, material: 4, size: 256 });
    expect(newWorldForm([])).toMatchObject({ start: 'empty', material: null });
  });

  it('sends one createVoxelWorld for a flat start, then one setComponent with the world, the other settings kept', async () => {
    const host = fakeHost();
    const why = await makeNewWorld(host, 'ent-1', COMPONENT, { name: 'meadow', start: 'flat', height: 1.5, material: 4, size: 512 });
    expect(why).toBeNull();
    expect(host.sent).toEqual([
      { op: 'createVoxelWorld', args: { world: 'meadow', start: { kind: 'flat', height: 1.5, material: 4, min: [-256, -256], max: [256, 256] } } },
      { op: 'setComponent', args: { entityId: 'ent-1', component: 'voxelWorld', value: { world: 'meadow', bakeLevel: 1 } } },
    ]);
  });

  it('an empty start sends no start', async () => {
    const host = fakeHost();
    expect(await makeNewWorld(host, 'ent-1', COMPONENT, { name: 'void', start: 'empty', height: 0, material: null, size: 256 })).toBeNull();
    expect(host.sent[0]).toEqual({ op: 'createVoxelWorld', args: { world: 'void' } });
    expect(host.sent).toHaveLength(2);
  });

  it('a refused create sends nothing more and says why; a form that cannot be sent sends nothing', async () => {
    const taken = fakeHost({ createVoxelWorld: { ok: false, code: 'world_exists', message: 'voxels/meadow/ is there already' } });
    expect(await makeNewWorld(taken, 'ent-1', COMPONENT, { name: 'meadow', start: 'empty', height: 0, material: null, size: 256 })).toMatch(/there already/);
    expect(taken.sent.map((s) => s.op)).toEqual(['createVoxelWorld']);
    const none = fakeHost();
    expect(await makeNewWorld(none, 'ent-1', COMPONENT, { name: 'Bad Name', start: 'empty', height: 0, material: null, size: 256 })).toMatch(/lower-case/);
    expect(await makeNewWorld(none, 'ent-1', COMPONENT, { name: 'ok', start: 'flat', height: 0, material: null, size: 256 })).toMatch(/terrain/);
    expect(await makeNewWorld(none, 'ent-1', COMPONENT, { name: 'ok', start: 'flat', height: 0.3, material: 4, size: 256 })).toMatch(/steps of 0.5/);
    expect(none.sent).toEqual([]);
    expect(newWorldArgs({ name: 'ok', start: 'flat', height: 0, material: 4, size: 0 }).ok).toBe(false);
  });
});
