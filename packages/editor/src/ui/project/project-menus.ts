/**
 * The project window's menus: what a right-click offers for an item, a
 * folder or a selection of them, and the Create menu.
 */
import { isOutOfDate } from '@thirdlight/protocol';

import { reimportChoices } from '../../session/asset-reimport';
import { countOf, folderKey, isAssetKind, itemKey, selectionOf, type ProjectItem } from '../../session/project-items';
import { modelsOf, studioPage } from '../../session/studio-assets';
import type { MenuEntry } from '../MenuBar';
import type { StudioModel } from '../studio/studio-context';
import type { BatchPanels } from './useBatchPanels';
import type { ItemActions } from './useItemActions';

export interface ProjectMenuDeps {
  /** The folder shown (null: All assets). */
  readonly folder: string | null;
  /** The chosen items' and folders' keys. */
  readonly chosen: ReadonlySet<string>;
  readonly actions: ItemActions | undefined;
  readonly naming: { newFolder(): void; renameFolder(folder: string): void };
  readonly batch: Pick<BatchPanels, 'askDelete' | 'askImportAgain'>;
  /** Runs a command and shows its refusal. */
  readonly run: (what: Promise<string | null>) => Promise<boolean>;
  /** Start naming a new item of a kind. */
  readonly startCreate: (key: string, label: string, defaultName: string) => void;
  readonly onOpen: (item: ProjectItem) => void;
  readonly onFolder: (folder: string) => void;
  /** Show an item in the Inspector. */
  readonly onShow: (item: ProjectItem) => void;
  /** What came from Thirdlight Studio (null: none is set up). */
  readonly studio: Pick<StudioModel, 'view' | 'of' | 'update' | 'settings' | 'tweaks'> | null;
}

/** What the tile round `target` shows: a folder, an item, or neither (a piece's tile is part of its file, with no menu of its own). */
export function tileAt(target: HTMLElement): { readonly folder?: string; readonly item: ProjectItem | null } {
  const li = target.closest('li');
  const folder = li?.getAttribute('data-folder') ?? undefined;
  if (folder !== undefined) return { folder, item: null };
  // An item's tile names its kind and id, an asset's its asset.
  const own = li?.hasAttribute('data-piece') === false ? li : null;
  const kind = li?.getAttribute('data-item-kind') ?? own?.getAttribute('data-kind') ?? null;
  const id = li?.getAttribute('data-item-id') ?? own?.getAttribute('data-asset-id') ?? null;
  return { item: kind !== null && id !== null ? { kind, id } : null };
}

export function projectMenus(d: ProjectMenuDeps): { create(): MenuEntry[]; of(item: ProjectItem | null, onFolder: string | undefined): MenuEntry[] } {
  /** The Create menu: each kind, grouped into submenus where a kind has variants (graph material templates, graph kinds). */
  const create = (): MenuEntry[] => {
    const out: MenuEntry[] = [{ label: 'Folder', disabled: d.folder === null, reason: 'Choose a folder of the game folder first', onSelect: d.naming.newFolder }];
    const groups = new Map<string, MenuEntry[]>();
    for (const k of d.actions?.createKinds ?? []) {
      const entry = { label: k.label, onSelect: () => (k.immediate === true ? void d.run(d.actions!.create(k.key, k.defaultName)) : d.startCreate(k.key, k.group !== undefined ? `${k.group}: ${k.label}` : k.label, k.defaultName)) };
      if (k.group === undefined) {
        out.push(entry);
        continue;
      }
      let g = groups.get(k.group);
      if (g === undefined) {
        g = [];
        groups.set(k.group, g);
        out.push({ label: k.group, items: g });
      }
      g.push(entry);
    }
    return out;
  };

  /** Delete and Import again, of what is chosen when the menu is on one of several, else of what it is on (`deletes`: it can be deleted alone). */
  const many = (key: string, deletes: boolean): MenuEntry[] => {
    const all = d.chosen.size > 1 && d.chosen.has(key);
    const sel = selectionOf(all ? d.chosen : [key]);
    return [
      ...(reimportChoices(sel).any ? [{ label: all ? `Import ${countOf(sel)} again…` : 'Import again…', onSelect: () => d.batch.askImportAgain(sel) }] : []),
      ...(all || deletes ? [{ label: all ? `Delete ${countOf(sel)}` : 'Delete', shortcut: 'Del', onSelect: () => d.batch.askDelete(sel) }] : []),
    ];
  };

  /** Of the assets from Thirdlight Studio among what is chosen: bring the ones out of date up to date; one alone is changed here or opened there. */
  const fromStudio = (item: ProjectItem): MenuEntry[] => {
    const { studio } = d;
    if (studio === null || !isAssetKind(item.kind)) return [];
    const key = itemKey(item);
    const all = d.chosen.size > 1 && d.chosen.has(key);
    const assets = [...new Set(selectionOf(all ? d.chosen : [key]).items.flatMap((i) => studio.of(i.id) ?? []))];
    const [first] = assets;
    if (first === undefined) return [];
    const due = assets.filter(isOutOfDate);
    const [model] = first.hasSettings ? modelsOf(first) : [];
    const settings = (assetId: string): void => {
      d.onShow({ kind: 'asset', id: assetId });
      studio.settings(first);
    };
    return [
      ...(due.length > 0 ? [{ label: due.length === 1 ? 'Update from Studio' : `Update ${due.length} from Studio`, onSelect: () => studio.update(due) }] : []),
      ...(assets.length === 1 && model !== undefined ? [{ label: 'Change its settings', disabled: studio.tweaks.get()?.differs === true, reason: 'Settings are being changed that are not applied yet: apply or cancel them first', onSelect: () => settings(model.assetId) }] : []),
      ...(assets.length === 1 ? [{ label: 'Open in Studio', onSelect: () => void window.open(studioPage(studio.view.url, first), '_blank', 'noreferrer') }] : []),
    ];
  };

  const of = (item: ProjectItem | null, onFolder: string | undefined): MenuEntry[] => {
    const made: MenuEntry = { label: 'Create', items: create() };
    if (onFolder !== undefined) return [{ label: 'Open', onSelect: () => d.onFolder(onFolder) }, { label: 'Rename', onSelect: () => d.naming.renameFolder(onFolder) }, ...many(folderKey(onFolder), true), 'separator', made];
    if (item === null) return [made];
    return [
      { label: 'Open', onSelect: () => d.onOpen(item) },
      ...(item.kind === 'prefab' && d.actions !== undefined ? [{ label: 'Create variant', onSelect: () => void d.run(d.actions!.createVariant(item.id)) }] : []),
      ...fromStudio(item),
      // A scene is deleted from the Hierarchy, once it is empty.
      ...many(itemKey(item), item.kind !== 'scene'),
      'separator',
      made,
    ];
  };
  return { create, of };
}
