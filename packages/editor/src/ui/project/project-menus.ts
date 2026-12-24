/**
 * The project window's menus: what a right-click offers for an item, a
 * folder or a selection of them, and the Create menu.
 */
import { reimportChoices } from '../../session/asset-reimport';
import { countOf, folderKey, itemKey, selectionOf, type ProjectItem, type ProjectSelection } from '../../session/project-items';
import type { MenuEntry } from '../MenuBar';
import type { ItemActions } from './useItemActions';

export interface ProjectMenuDeps {
  /** The folder shown (null: All assets). */
  readonly folder: string | null;
  /** The chosen items' and folders' keys. */
  readonly chosen: ReadonlySet<string>;
  readonly actions: ItemActions | undefined;
  readonly naming: { newFolder(): void; renameFolder(folder: string): void };
  readonly deleting: { start(sel: ProjectSelection): void; close(): void };
  readonly importing: { start(sel: ProjectSelection): void; close(): void };
  /** Runs a command and shows its refusal. */
  readonly run: (what: Promise<string | null>) => Promise<boolean>;
  /** Start naming a new item of a kind. */
  readonly startCreate: (key: string, label: string, defaultName: string) => void;
  readonly onOpen: (item: ProjectItem) => void;
  readonly onFolder: (folder: string) => void;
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
    const importAgain = (): void => {
      d.deleting.close();
      d.importing.start(sel);
    };
    const remove = (): void => {
      d.importing.close();
      d.deleting.start(sel);
    };
    return [
      ...(reimportChoices(sel).any ? [{ label: all ? `Import ${countOf(sel)} again…` : 'Import again…', onSelect: importAgain }] : []),
      ...(all || deletes ? [{ label: all ? `Delete ${countOf(sel)}` : 'Delete', shortcut: 'Del', onSelect: remove }] : []),
    ];
  };

  const of = (item: ProjectItem | null, onFolder: string | undefined): MenuEntry[] => {
    const made: MenuEntry = { label: 'Create', items: create() };
    if (onFolder !== undefined) return [{ label: 'Open', onSelect: () => d.onFolder(onFolder) }, { label: 'Rename', onSelect: () => d.naming.renameFolder(onFolder) }, ...many(folderKey(onFolder), true), 'separator', made];
    if (item === null) return [made];
    return [
      { label: 'Open', onSelect: () => d.onOpen(item) },
      ...(item.kind === 'prefab' && d.actions !== undefined ? [{ label: 'Create variant', onSelect: () => void d.run(d.actions!.createVariant(item.id)) }] : []),
      // A scene is deleted from the Hierarchy, once it is empty.
      ...many(itemKey(item), item.kind !== 'scene'),
      'separator',
      made,
    ];
  };
  return { create, of };
}
