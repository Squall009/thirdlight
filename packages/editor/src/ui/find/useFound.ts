/**
 * What the find box found for the text in it. The last answer stays until
 * the next one is there (the list does not blink while a word is typed);
 * `typed` says which text it is the answer to, so nothing is chosen from an
 * older one.
 *
 * Browser-only (React).
 */
import { useEffect, useMemo, useState } from 'react';

import { FIND_ROWS, findObjects, findQuery, findSections, foundItems, type FindSection } from '../../session/find';
import type { ProjectedEntity } from '../../session/projection';
import { useCatalog } from '../catalog/catalog-context';

export interface FoundAnswer {
  /** The text this answers. */
  readonly typed: string;
  readonly sections: readonly FindSection[];
  /** Why the project's items could not be looked through (null: they were). */
  readonly error: string | null;
}

export function useFound(typed: string, p: { objects: readonly ProjectedEntity[]; openScenes: readonly string[]; itemsFirst: boolean }): FoundAnswer {
  const { catalog, version } = useCatalog();
  const { objects, openScenes, itemsFirst } = p;
  const query = useMemo(() => findQuery(typed), [typed]);
  const [answer, setAnswer] = useState<FoundAnswer>({ typed: '', sections: [], error: null });
  useEffect(() => {
    if (query === null) return setAnswer({ typed, sections: [], error: null });
    let live = true;
    const inScenes = query.objects === null ? null : findObjects(query.objects, objects, (e) => e.sceneId === undefined || openScenes.includes(e.sceneId));
    const show = (items: ReturnType<typeof foundItems> | null, error: string | null): void => {
      if (live) setAnswer({ typed, sections: findSections(inScenes, items, itemsFirst), error });
    };
    if (query.items === null || catalog === null) show(null, null);
    else
      void catalog.page(query.items, 0, FIND_ROWS).then(
        (page) => show(foundItems(typed, page), null),
        (e: unknown) => show(null, e instanceof Error ? e.message : String(e)),
      );
    return () => {
      live = false;
    };
    // `version`: the index changed, so its items are asked for again.
  }, [query, typed, catalog, version, objects, openScenes, itemsFirst]);
  return answer;
}
