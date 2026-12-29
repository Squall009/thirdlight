/**
 * The Inspector's Import city… with a fake host: a new world's commands in their order (the empty world, the import,
 * the object pointed at it), an import into the object's world alone, a refused import that leaves no empty world
 * behind, and the lines that say what was made.
 */
import { describe, expect, it } from 'vitest';
import { cityForm, cityLines, folderOf, sendCity, type CityForm, type CityHost, type CityView } from './city-import';

const CITY: CityView = { width: 1024, height: 512, buildings: 12, open: 2, doors: 2, stairs: 1, withoutDoor: [], withoutStairs: [7] };

function fakeHost(refuse?: string): CityHost & { sent: Array<[string, Record<string, unknown>]> } {
  const sent: Array<[string, Record<string, unknown>]> = [];
  return {
    sent,
    command: (op, args) => {
      sent.push([op, args]);
      return Promise.resolve(op === refuse ? { ok: false, code: 'city_invalid', message: 'roofs.png is wrong' } : { ok: true, ...(op === 'importCity' ? { city: CITY } : {}) });
    },
  };
}
const form = (patch: Partial<CityForm> = {}): CityForm => ({ ...cityForm(), folder: 'maps/town', ...patch });

describe('Import city… in the voxel world section', () => {
  it('a new world: made empty, the city imported into it, then the object pointed at it', async () => {
    const host = fakeHost();
    let made: CityView | null = null;
    expect(await sendCity(host, 'ent-1', { world: 'old', bakeLevel: 1 }, 'old', form({ name: 'town' }), (c) => (made = c))).toBeNull();
    expect(host.sent).toEqual([
      ['createVoxelWorld', { world: 'town' }],
      ['importCity', { world: 'town', folder: 'maps/town' }],
      ['setComponent', { entityId: 'ent-1', component: 'voxelWorld', value: { world: 'town', bakeLevel: 1 } }],
    ]);
    expect(cityLines(made!)).toEqual(['512 × 256 m, 12 buildings, 2 of them open', 'too narrow for stairs: 7']);
  });

  it("into this world: the import alone; a form that cannot be sent sends nothing", async () => {
    const host = fakeHost();
    expect(await sendCity(host, 'ent-1', { world: 'old' }, 'old', form({ target: 'this' }))).toBeNull();
    expect(host.sent).toEqual([['importCity', { world: 'old', folder: 'maps/town' }]]);
    for (const bad of [form({ folder: ' ' }), form({ name: 'Bad Name' })]) expect(await sendCity(host, 'ent-1', {}, 'old', bad)).not.toBeNull();
    expect(host.sent).toHaveLength(1);
  });

  it('a refused import into a new world says why and takes the empty world away', async () => {
    const host = fakeHost('importCity');
    expect(await sendCity(host, 'ent-1', {}, 'old', form({ name: 'town' }))).toBe('City: roofs.png is wrong');
    expect(host.sent.map(([op]) => op)).toEqual(['createVoxelWorld', 'importCity', 'deleteVoxelWorld']);
  });

  it("takes a picked file's folder", () => {
    expect([folderOf('maps/town/ground.png'), folderOf('ground.png')]).toEqual(['maps/town', '']);
  });
});
