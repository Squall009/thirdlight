/**
 * The name being typed in the project window's bar: a new folder's, a renamed
 * folder's, or a new item's (the Create menu names it in place). Enter or its
 * button sends the command; Escape or cancel puts it away.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';

import type { FolderView } from '../../session/catalog';
import { freeFolderName, isWithin } from '../../session/project-items';
import type { ItemActions } from './useItemActions';
import type { ProjectCommands } from './useProjectCommands';

interface NamingDeps {
  /** The folder shown (null: All assets), and its subfolders (a new folder's suggested name is none of theirs). */
  readonly folder: string | null;
  readonly subfolders: readonly FolderView[];
  readonly commands: ProjectCommands;
  readonly actions: ItemActions | undefined;
  /** Runs a command and shows its refusal; whether it was applied. */
  readonly run: (what: Promise<string | null>) => Promise<boolean>;
  readonly onFolder: (folder: string | null) => void;
  /** A folder was renamed: what named it is out of date. */
  readonly onRenamed: () => void;
}

export interface Naming {
  /** Name a new folder in the folder shown. */
  newFolder(): void;
  renameFolder(path: string): void;
  /** Name a new item of a kind (its Create menu key): it is made in the folder shown. */
  create(key: string, label: string, defaultName: string): void;
  /** The field, while a name is being typed. */
  readonly field: JSX.Element | null;
}

export function useNaming(d: NamingDeps): Naming {
  const { folder, subfolders, commands, actions, run, onFolder, onRenamed } = d;
  // `create`: the new item's Create menu key.
  const [naming, setNaming] = useState<{ mode: 'new' | 'rename' | 'create'; folder: string; value: string; create?: { key: string; label: string } } | null>(null);

  const finish = async (): Promise<void> => {
    if (naming === null) return;
    const name = naming.value.trim();
    if (name === '') return;
    if (naming.mode === 'create' && naming.create !== undefined && actions !== undefined) {
      if (await run(actions.create(naming.create.key, name))) setNaming(null);
      return;
    }
    if (naming.mode === 'new') {
      if (await run(commands.createFolder(naming.folder === '' ? name : `${naming.folder}/${name}`))) setNaming(null);
      return;
    }
    const parent = naming.folder.includes('/') ? naming.folder.slice(0, naming.folder.lastIndexOf('/')) : '';
    const renamed = parent === '' ? name : `${parent}/${name}`;
    if (await run(commands.renameFolder(naming.folder, name))) {
      setNaming(null);
      // Inside the renamed folder: stay there under its new name.
      if (folder !== null && isWithin(folder, naming.folder)) onFolder(`${renamed}${folder.slice(naming.folder.length)}`);
      onRenamed();
    }
  };

  const field = naming !== null && (
    <span className="tl-project__naming">
      {naming.create !== undefined && <span className="tl-project__naming-kind">new {naming.create.label}:</span>}
      <input
        className="tl-input tl-input--small"
        aria-label={naming.create !== undefined ? 'new item name' : 'folder name'}
        autoFocus
        onFocus={(e) => e.target.select()}
        value={naming.value}
        onChange={(e) => setNaming({ ...naming, value: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void finish();
          if (e.key === 'Escape') setNaming(null);
        }}
      />
      <button className="tl-btn tl-btn--small" onClick={() => void finish()}>
        {naming.mode === 'rename' ? 'rename' : naming.mode === 'create' ? 'create' : 'make'}
      </button>
      <button className="tl-btn tl-btn--small" onClick={() => setNaming(null)}>
        cancel
      </button>
    </span>
  );
  return {
    newFolder: () => {
      if (folder !== null) setNaming({ mode: 'new', folder, value: freeFolderName(subfolders.map((f) => f.name)) });
    },
    renameFolder: (path) => setNaming({ mode: 'rename', folder: path, value: path.slice(path.lastIndexOf('/') + 1) }),
    create: (key, label, defaultName) => setNaming({ mode: 'create', folder: folder ?? '', value: defaultName, create: { key, label } }),
    field: field === false ? null : field,
  };
}
