/**
 * The Inspector's Import city… with a fake host: the form read into the
 * commands MCP sends (an empty world and the object on it at its finest
 * bricks, then `importCity`; or `importCity` into the object's world), only
 * the materials picked by hand among its arguments; a name nothing matches
 * stops a new world, not an import into a world whose layer may hold it; a
 * refused import says why and where the next try goes; the report's lines.
 */
import { describe, expect, it } from 'vitest';
import { cityForm, cityReportLines, folderOf, sendCity, unmatchedNames, type CityForm, type CityHost, type CityRead, type CityView } from './city-import';

const READ: CityRead = { origin: [-16, -16], buildings: 2, open: 1, styles: ['brick'], materials: [{ name: 'brick_wall', use: 'building', material: 20 }, { name: 'road', use: 'surface', material: null }] };
const REPORT: CityView = { width: 1024, height: 512, buildings: 168, open: 0, highest: 158, warnings: [{ message: 'corners off the whole metre: ragged when seen from far', count: 9, buildings: [4, 7] }] };

function fakeHost(answers: Record<string, { ok: true; city?: CityView } | { ok: false; code?: string; message?: string }> = {}): CityHost & { sent: Array<[string, Record<string, unknown>]> } {
  const sent: Array<[string, Record<string, unknown>]> = [];
  return {
    sent,
    command: (op, args) => {
      sent.push([op, args]);
      return Promise.resolve(answers[op] ?? { ok: true });
    },
    readCity: () => Promise.resolve({ ok: true, read: READ }),
  };
}
const form = (patch: Partial<CityForm> = {}): CityForm => ({ ...cityForm(['city-1']), folder: 'maps/town', ...patch });

describe('Import city… in the voxel world section', () => {
  it('a new world: made empty, the object on it at half-metre bricks, then the city with the materials picked by hand', async () => {
    const host = fakeHost({ importCity: { ok: true, city: REPORT } });
    const seen: CityView[] = [];
    expect(await sendCity(host, 'ent-1', { world: 'old', sea: 1 }, 'old', form({ materials: { road: 4, gone: 9 }, under: 3 }), READ, (r) => seen.push(r))).toEqual({ why: null, into: 'city-2' });
    expect(host.sent).toEqual([
      ['createVoxelWorld', { world: 'city-2' }],
      ['setComponent', { entityId: 'ent-1', component: 'voxelWorld', value: { world: 'city-2', sea: 1, bakeLevel: 0.5 } }],
      ['importCity', { world: 'city-2', folder: 'maps/town', materials: { road: 4 }, under: 3 }],
    ]);
    expect(cityReportLines(seen[0]!)).toEqual(['168 buildings over 512 × 256 m, the highest 158 m', '9 corners off the whole metre: ragged when seen from far (building 4, 7, …)']);
  });

  it('a name nothing matches stops a new world before anything is sent; into this world the import answers', async () => {
    expect(unmatchedNames(form(), READ)).toEqual(['road']);
    const host = fakeHost();
    for (const bad of [form(), form({ folder: ' ' }), form({ name: 'Bad Name' })]) expect((await sendCity(host, 'ent-1', { world: 'old' }, 'old', bad, READ)).why).not.toBeNull();
    expect((await sendCity(host, 'ent-1', { world: 'old' }, 'old', form({ materials: { road: 4 } }), null)).why).toMatch(/not been read/);
    expect(host.sent).toEqual([]);
    expect(await sendCity(host, 'ent-1', { world: 'old', bakeLevel: 0.5 }, 'old', form({ target: 'this' }), READ)).toEqual({ why: null, into: 'old' });
    expect(host.sent).toEqual([['importCity', { world: 'old', folder: 'maps/town' }]]);
  });

  it('left alone, the bricks stay as they were; a refused import says why, and the next try goes into the world made', async () => {
    const host = fakeHost({ importCity: { ok: false, code: 'city_size', message: 'maps/town/roofs.png is 4 × 2 pixels' } });
    expect(await sendCity(host, 'ent-1', { world: 'old', bakeLevel: 1 }, 'old', form({ fine: false, materials: { road: 4 } }), READ)).toEqual({ why: 'City: maps/town/roofs.png is 4 × 2 pixels', into: 'city-2' });
    expect(host.sent[1]).toEqual(['setComponent', { entityId: 'ent-1', component: 'voxelWorld', value: { world: 'city-2', bakeLevel: 1 } }]);
    const taken = fakeHost({ createVoxelWorld: { ok: false, code: 'world_exists' } });
    expect((await sendCity(taken, 'ent-1', { world: 'old' }, 'old', form({ materials: { road: 4 } }), READ)).why).toMatch(/choose another name/);
    expect(taken.sent.length).toBe(1);
  });

  it('a picked picture names its folder', () => {
    expect([folderOf('maps/town/ground.png'), folderOf('ground.png')]).toEqual(['maps/town', '']);
  });
});
