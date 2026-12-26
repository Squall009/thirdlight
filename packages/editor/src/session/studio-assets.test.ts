import type { StudioAsset, StudioFileSide, StudioView } from '@thirdlight/protocol';
import { describe, expect, it } from 'vitest';

import { newLook, outOfDate, reportLines, studioAssetsById, studioLines, studioLists, studioPage, studioState, updatedLine, updateSize } from './studio-assets';

const side = (sha256: string, bytes = 1024): StudioFileSide => ({ sha256, bytes });
const asset = (name: string, more: Partial<StudioAsset> = {}): StudioAsset => ({ path: `art/${name}.studio.json`, name, kind: 'asset', sort: 'crate', state: 'same', why: [], error: null, left: false, edited: [], missing: [], files: [], assetIds: [name], opens: name, ...more });
const view = (items: StudioAsset[]): StudioView => ({ url: 'http://studio.test', state: 'ready', message: null, lookedAt: 0, toCompare: 0, updating: [], items });

describe('what is said of the assets from Studio', () => {
  it('lists what is out of date first, and what needs nothing apart', () => {
    const v = view([asset('b'), asset('c', { state: 'changed' }), asset('d', { state: 'failed' }), asset('a', { state: 'changed' }), asset('kept', { state: 'changed', left: true }), asset('song', { state: 'once', assetIds: [] })]);
    const { due, rest } = studioLists(v);
    expect(due.map((a) => a.name)).toEqual(['a', 'c', 'd']);
    expect(rest.map((a) => a.name)).toEqual(['kept', 'b', 'song']);
    expect(outOfDate(v).map((a) => a.name)).toEqual(['c', 'a']);
    expect(studioLists(null)).toEqual({ due: [], rest: [] });
  });

  it('says how the project stands, and that it goes on without Studio', () => {
    const [crate, rocks] = [asset('crate', { state: 'changed' }), asset('rocks')];
    const said = (v: Partial<StudioView>, items = [crate, rocks]): string => studioState({ ...view(items), ...v }, 5 * 60_000);
    expect(said({})).toBe('1 of 2 assets from Studio is out of date.');
    expect(said({}, [rocks, rocks])).toBe('All 2 assets from Studio are up to date.');
    expect(said({}, [])).toBe('Nothing in this project came from Studio yet.');
    expect(said({ state: 'looking', toCompare: 3 })).toMatch(/^Studio is making 3 assets again/);
    expect(said({ state: 'looking' })).toBe('Looking for what is out of date…');
    expect(said({ state: 'unavailable', message: 'it cannot be asked: nothing is running there' })).toBe('It cannot be asked: nothing is running there. What is listed is from 5 min ago. Everything else works without it.');
  });

  it('finds an asset by each of its files', () => {
    const kit = asset('inn', { assetIds: ['inn', 'inn_plaster'] });
    const by = studioAssetsById(view([kit, asset('crate')]));
    expect([by.get('inn_plaster'), by.get('crate')?.name, by.get('mine')]).toEqual([kit, 'crate', undefined]);
  });

  it('says why, and what somebody changed since', () => {
    const a = asset('crate', { state: 'changed', why: ['The recipe was changed: its width'], edited: ['crate.glb'], missing: ['crate_mask.png'] });
    expect(studioLines(a)).toEqual(['The recipe was changed: its width', 'Changed in this project since Studio delivered it: crate.glb', 'No longer in this project: crate_mask.png']);
  });

  it('says how much an update writes, and shows its model rather than a picture', () => {
    const files = [
      { name: 'crate_mask.png', path: 'art/crate_mask.png', before: null, after: side('p') },
      { name: 'crate.glb', path: 'art/crate.glb', before: side('a', 3 * 2 ** 20), after: side('b', 2 ** 20) },
      { name: 'crate_other.glb', path: 'art/crate_other.glb', before: side('c'), after: null },
    ];
    const a = asset('crate', { state: 'changed', files });
    expect(updateSize(a)).toBe('1.0 MB, was 3.0 MB');
    expect(newLook(a)).toMatchObject({ digest: 'b', kind: 'model' });
    expect(newLook({ ...a, files: files.slice(0, 1) })).toMatchObject({ digest: 'p', kind: 'picture' });
    expect([updateSize(asset('crate')), newLook(asset('crate'))]).toEqual([null, null]);
  });

  it('opens an asset where it is changed', () => {
    expect(studioPage('http://studio.test', asset('old crate'))).toBe('http://studio.test/#/assets/shape/old%20crate');
    expect(studioPage('http://studio.test', asset('guard', { kind: 'character' }))).toBe('http://studio.test/#/characters/body/guard');
    expect(studioPage('http://studio.test', asset('wall', { kind: 'texture' }))).toBe('http://studio.test/#/games');
  });

  it('says what became of an update', () => {
    const names = new Map([['a', 'Crate'], ['b', 'Rocks']]);
    const report = { updated: [{ path: 'a', assetIds: ['crate'], notes: ['its lamp moved'] }], refused: [{ path: 'b', why: 'it is no model' }], confirm: [], revision: 4 };
    expect(updatedLine(report, names)).toBe('Crate is up to date. One undo takes it back.');
    expect(reportLines(report, names)).toEqual(['Rocks stays as it was: it is no model', 'Crate: its lamp moved']);
    expect(updatedLine({ ...report, updated: [] }, names)).toBeNull();
  });
});
