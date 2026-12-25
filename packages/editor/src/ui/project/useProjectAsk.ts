/**
 * What the project window is asked to show from outside: a search over the
 * whole project (a menu's "Prefab copy…", all that the find box found), or
 * one item in its folder, scrolled to and chosen. It is asked once: the
 * window does not go back to it when it is shown again. What comes back is
 * the item's place in the list, for as long as that list is shown.
 *
 * Browser-only (React).
 */
import { useEffect, useRef, useState } from 'react';

import type { IndexQuery } from '../../session/catalog';
import type { ProjectItem } from '../../session/project-items';
import { useCatalog } from '../catalog/catalog-context';

export type ProjectAsk = { readonly search: string } | { readonly item: ProjectItem; readonly folder: string };

export function useProjectAsk(p: {
  ask: ProjectAsk | null;
  /** The window took what was asked. */
  taken: () => void;
  /** What the window lists now. */
  folder: string | null;
  text: string;
  query: IndexQuery;
  show: (folder: string | null, text: string) => void;
  choose: (item: ProjectItem) => void;
}): number | null {
  const { catalog } = useCatalog();
  const { ask, folder, text, query } = p;
  const latest = useRef(p);
  latest.current = p;
  const looking = useRef<Extract<ProjectAsk, { item: unknown }> | null>(null);
  /** Where the item is in the list it was looked for in. */
  const [found, setFound] = useState<{ query: IndexQuery; at: number } | null>(null);
  useEffect(() => {
    if (ask === null) return;
    const { show, taken } = latest.current;
    looking.current = 'item' in ask ? ask : null;
    if ('item' in ask) show(ask.folder, '');
    else show(null, ask.search);
    taken();
  }, [ask]);
  useEffect(() => {
    const want = looking.current;
    if (want === null || catalog === null || folder !== want.folder || text !== '') return;
    looking.current = null;
    void catalog.placeOf(query, want.item.kind, want.item.id).then(
      (at) => {
        if (at === null || latest.current.query !== query) return;
        setFound({ query, at });
        latest.current.choose(want.item);
      },
      () => undefined,
    );
  }, [ask, catalog, folder, text, query]);
  // Another folder, search or order is another list.
  return found !== null && found.query === query ? found.at : null;
}
