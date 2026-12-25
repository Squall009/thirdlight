/** What "Import again…" offers, sends and says, for assets and folders chosen together. */
import { describe, expect, it } from 'vitest';

import { describeReimport, reimportArgs, reimportChoices, type AssetUpdateView } from './asset-reimport';
import type { ProjectItem, ProjectSelection } from './project-items';

const item = (kind: string, id: string): ProjectItem => ({ key: `${kind}:${id}`, kind, id, name: id }) as unknown as ProjectItem;
const chosen = (items: ProjectItem[], folders: string[] = []): ProjectSelection => ({ items, folders }) as unknown as ProjectSelection;
const did = (r: Partial<AssetUpdateView>): AssetUpdateView => ({ moved: [], reimported: [], rebuilt: [], failed: [], unchanged: 0, ...r });

describe('importing chosen files again', () => {
  it('offers the settings that suit what is chosen, and nothing for what is no imported file', () => {
    expect(reimportChoices(chosen([item('texture', 'a')]))).toEqual({ any: true, textures: true, models: false });
    expect(reimportChoices(chosen([item('model', 'm'), item('audio', 's')]))).toEqual({ any: true, textures: false, models: true });
    expect(reimportChoices(chosen([item('material', 'stone')]))).toEqual({ any: false, textures: false, models: false });
    expect(reimportChoices(chosen([], ['assets/walls']))).toEqual({ any: true, textures: true, models: true });
  });

  it('names the assets and the folders in one command, and only the settings that were picked', () => {
    expect(reimportArgs(chosen([item('texture', 'a'), item('material', 'stone')], ['assets/walls']), { ktx2: 'normal' })).toEqual({ assetIds: ['a'], folders: ['assets/walls'], ktx2: 'normal' });
    expect(reimportArgs(chosen([], ['assets/walls']), {})).toEqual({ folders: ['assets/walls'] });
  });

  it('says what came of it: imported again, found elsewhere, nothing done', () => {
    const again = (n: number): AssetUpdateView['reimported'] => Array.from({ length: n }, (_, i) => ({ assetId: `t-${i}`, file: `assets/t-${i}.png`, version: 2 }));
    expect(describeReimport(did({ reimported: again(1240), moved: [{ assetId: 't-0', from: 'a', to: 'b' }, { assetId: 'x', from: 'a', to: 'b' }] }))).toBe('Imported 1,240 files again. Found 1 file in another folder. One undo takes it back.');
    expect(describeReimport(did({ unchanged: 1 }))).toBe('Nothing to do: it is imported that way already.');
    expect(describeReimport(did({ unchanged: 40, failed: [{ assetId: 'a', file: null, code: 'x', message: 'y' }] }))).toBe('Nothing was imported again.');
  });
});
