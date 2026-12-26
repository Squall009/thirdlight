/**
 * The selection kept to the objects the panels have: what was just made is
 * selected once they have it, and what is gone (deleted, undone) is selected
 * no more. An object is not theirs yet while the project is being read again,
 * although the editor holds it already.
 */
import { useCallback, useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';

import type { ProjectedEntity } from '../../session/projection';
import { withoutGone, type Selection } from '../../session/scene-pick';
import { waitFor } from '../wait-for';
import type { SameWindowTurn } from '../workspace/EditorWindow';

export interface SelectLater {
  /** Asked for before something is made: selects it once it is there. */
  readonly selectLater: () => (ids: readonly string[], primary?: string) => Promise<void>;
  /** Whether the panels have an object by now. */
  readonly isShown: (id: string) => boolean;
}

export function useSelectLater(d: {
  readonly entities: readonly ProjectedEntity[];
  /** The same, as they are when it is read. */
  readonly entitiesRef: RefObject<readonly ProjectedEntity[]>;
  readonly selection: Selection;
  readonly setSelection: Dispatch<SetStateAction<Selection>>;
  readonly sameWindowTurn: SameWindowTurn;
  /** Read the open prefab again: what was made in it is drawn (and selectable) then. */
  readonly refreshStage: () => Promise<void>;
}): SelectLater {
  const { entities, entitiesRef, selection, setSelection, sameWindowTurn, refreshStage } = d;
  const isShown = useCallback((id: string) => entitiesRef.current.some((e) => e.id === id), [entitiesRef]);
  const selectLater = useCallback(() => {
    const pick = sameWindowTurn(setSelection);
    return async (ids: readonly string[], primary = ids[0]): Promise<void> => {
      await refreshStage();
      await waitFor(() => (ids.every(isShown) ? true : null));
      pick({ ids: [...ids], primary: primary ?? null });
    };
  }, [isShown, refreshStage, sameWindowTurn, setSelection]);
  useEffect(() => {
    const present = new Set(entities.map((e) => e.id));
    setSelection((now) => withoutGone(now, (id) => !present.has(id)));
  }, [entities, selection, setSelection]);
  return { selectLater, isShown };
}
