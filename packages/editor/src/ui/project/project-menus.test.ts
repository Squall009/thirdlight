/** What a right-click offers for assets that came from Thirdlight Studio, and that it offers nothing of it without one. */
import type { StudioAsset } from '@thirdlight/protocol';
import { describe, expect, it } from 'vitest';

import { projectMenus, type ProjectMenuDeps } from './project-menus';

const file = { name: 'crate.glb', path: 'art/crate.glb', before: { sha256: 'a', bytes: 1 }, after: { sha256: 'b', bytes: 1 } };
const asset = (name: string, more: Partial<StudioAsset> = {}): StudioAsset => ({ path: `art/${name}.studio.json`, name, kind: 'asset', sort: 'crate', state: 'same', why: [], error: null, left: false, edited: [], missing: [], files: [{ ...file, assetIds: [name] }], assetIds: [name], opens: name, hasSettings: true, ...more });

/** The menu of the asset `on`, with these ones from Studio (null: there is none), and what choosing an entry does. */
function menu(on: string, items: StudioAsset[] | null, more: { chosen?: string[]; unapplied?: boolean } = {}) {
  const did: string[] = [];
  const studio = {
    view: { url: 'http://studio.test', state: 'ready', message: null, lookedAt: 0, toCompare: 0, updating: [], items: items ?? [] },
    of: (id: string) => items?.find((a) => a.assetIds.includes(id)),
    update: (assets: readonly StudioAsset[]) => did.push(`update ${assets.map((a) => a.name).join()}`),
    settings: (a: StudioAsset) => did.push(`settings of ${a.name}`),
    tweaks: { get: () => (more.unapplied === true ? { differs: true } : null) },
  } as unknown as NonNullable<ProjectMenuDeps['studio']>;
  const none = (): void => undefined;
  const menus = projectMenus({
    folder: 'art',
    chosen: new Set((more.chosen ?? []).map((id) => `model:${id}`)),
    actions: undefined,
    naming: { newFolder: none, renameFolder: none },
    batch: { askDelete: none, askImportAgain: none },
    run: () => Promise.resolve(true),
    startCreate: none,
    onOpen: none,
    onFolder: none,
    onShow: (item) => did.push(`show ${item.id}`),
    studio: items === null ? null : studio,
  });
  const entries = menus.of({ kind: 'model', id: on }, undefined).flatMap((e) => (typeof e === 'object' && 'label' in e && /Studio|settings/.test(e.label) ? [e] : []));
  return {
    labels: entries.map((e) => ('disabled' in e && e.disabled === true ? `${e.label} (off)` : e.label)),
    choose: (label: string): string[] => {
      const e = entries.find((x) => x.label === label);
      if (e !== undefined && 'onSelect' in e) e.onSelect?.();
      return did;
    },
  };
}

describe('the menu of an asset from Studio', () => {
  it('offers its settings, and an update only when it is out of date', () => {
    expect(menu('crate', [asset('crate')]).labels).toEqual(['Change its settings', 'Open in Studio']);
    expect(menu('crate', [asset('crate', { state: 'changed' })]).labels).toEqual(['Update from Studio', 'Change its settings', 'Open in Studio']);
  });

  it('shows the model whose settings are changed, also from one of its pictures', () => {
    const crate = asset('crate', { files: [{ ...file, assetIds: ['crate'] }, { name: 'crate_mask.png', path: 'art/crate_mask.png', before: null, after: null, assetIds: ['mask'] }], assetIds: ['crate', 'mask'] });
    expect(menu('mask', [crate]).choose('Change its settings')).toEqual(['show crate', 'settings of crate']);
  });

  it('leaves the settings out for what is changed in Studio alone, and for more than one', () => {
    expect(menu('guard', [asset('guard', { kind: 'character', hasSettings: false })]).labels).toEqual(['Open in Studio']);
    expect(menu('a', [asset('a', { state: 'changed' }), asset('b', { state: 'changed' })], { chosen: ['a', 'b'] }).labels).toEqual(['Update 2 from Studio']);
  });

  it('waits while other settings are not applied yet', () => {
    expect(menu('crate', [asset('crate')], { unapplied: true }).labels).toEqual(['Change its settings (off)', 'Open in Studio']);
  });

  it('says nothing of Studio for an asset that is not from there, or without one', () => {
    expect([menu('mine', [asset('crate')]).labels, menu('crate', null).labels]).toEqual([[], []]);
  });
});
