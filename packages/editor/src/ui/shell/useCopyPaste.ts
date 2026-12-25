/**
 * Duplicate, Copy and Paste of the chosen objects (`session/clipboard.ts`
 * says where the copies go). Duplicate names the objects and the backend
 * copies them where they are; Copy keeps their values, so that they can be
 * pasted after the originals changed or went, into any scene or an open
 * prefab. What was made is chosen, all of it.
 */
import { useCallback, useRef, type MutableRefObject } from 'react';

import type { ObjectCopy } from '@thirdlight/commands';
import type { SessionClient } from '../../session/client';
import { COPY_STEP_M, footOf, freeOffset, minus, namedForPaste, standing, standingOf, type Clipboard } from '../../session/clipboard';
import { byScene, rootsOf, type ObjectOf } from '../../session/edit-selection';
import type { ProjectedEntity } from '../../session/projection';
import type { ClientRef, ReportFailure, SetNotice, ViewportRef } from './commands';
import { onPrefabStage, type PrefabStage } from './usePrefabStage';

export interface CopyPasteDeps {
  clientRef: ClientRef;
  viewportRef: ViewportRef;
  objectOf: ObjectOf;
  selectedIdRef: MutableRefObject<string | null>;
  selectionRef: MutableRefObject<string[]>;
  openPrefabRef: MutableRefObject<PrefabStage | null>;
  /** Reads the open prefab's objects again (none is open: nothing to do). */
  refreshStage: () => Promise<void>;
  /** Taken before a command is sent: chooses what it made (`primary`: the one shown) when it answers, unless the editor window opened or closed meanwhile. */
  selectLater: () => (ids: readonly string[], primary?: string) => Promise<void>;
  setNotice: SetNotice;
  reportFailure: ReportFailure;
}

/** The objects a copy could land on: the open prefab's own (it is shown by itself), else those of the open scenes. */
const around = (c: SessionClient, prefab: PrefabStage | null): readonly ProjectedEntity[] => prefab?.entities ?? c.visibleEntities();

export function useCopyPaste(deps: CopyPasteDeps) {
  const { clientRef, viewportRef, objectOf, selectedIdRef, selectionRef, openPrefabRef, refreshStage, selectLater, setNotice, reportFailure } = deps;
  const clipboardRef = useRef<Clipboard | null>(null);
  const turn = useRef<Promise<void>>(Promise.resolve());
  /** One after the other, and after the edits already sent: each finds its place among what the ones before it left. */
  const inTurn = useCallback((run: (c: SessionClient) => Promise<void>): Promise<void> => {
    const step = async (): Promise<void> => {
      const c = clientRef.current;
      if (c === null) return;
      await c.settled();
      await refreshStage();
      await run(c);
    };
    turn.current = turn.current.then(step, step);
    return turn.current;
  }, [clientRef, refreshStage]);
  const chosen = useCallback((): readonly string[] => (selectionRef.current.length > 0 ? selectionRef.current : selectedIdRef.current !== null ? [selectedIdRef.current] : []), [selectedIdRef, selectionRef]);

  /** Edit → Duplicate (Ctrl+D): the whole selection with all under it, each copy beside its original, one undo step. */
  const duplicate = useCallback((): Promise<void> => {
    const ids = chosen();
    const shown = selectedIdRef.current;
    const select = selectLater();
    return inTurn(async (c) => {
      const roots = rootsOf(ids, objectOf);
      const copies: ObjectCopy[] = [];
      await c.grouped(async (scope) => {
        // An open prefab's objects stand in the prefab, the scenes' in the world: each kind finds its own place.
        for (const objects of [roots.filter(onPrefabStage), roots.filter((e) => !onPrefabStage(e))]) {
          if (objects.length === 0) continue;
          const there = around(c, onPrefabStage(objects[0]) ? openPrefabRef.current : null);
          const places = standing(there);
          const offset = freeOffset(standingOf(objects.map((e) => e.id), there, places), places.values(), [COPY_STEP_M, 0, 0]);
          for (const part of byScene(objects)) {
            const res = await scope.command('pasteEntities', { entityIds: part.map((e) => e.id), offset }, scope.projection.revision);
            if (!res.ok) return reportFailure('Duplicate', res);
            copies.push(...(res.copies ?? []));
          }
        }
      });
      if (copies.length > 0) await select(copies.map((x) => x.id), copies.find((x) => x.from === shown)?.id);
    });
  }, [chosen, inTurn, objectOf, openPrefabRef, reportFailure, selectLater, selectedIdRef]);

  /** Edit → Copy (Ctrl+C): keep the selection's values, from any scene or the open prefab. */
  const copy = useCallback(async (): Promise<void> => {
    const c = clientRef.current;
    const ids = chosen();
    if (c === null || ids.length === 0) return;
    // An edit on its way is part of what is copied.
    await c.settled();
    const read = await c.queryCopies(ids);
    if (!read.ok) return setNotice(`Copy failed: ${read.error.message}`);
    const roots = read.roots.map((r) => r.id);
    const prefab = onPrefabStage(objectOf(roots[0] ?? '')) ? openPrefabRef.current : null;
    const there = around(c, prefab);
    const placed = standingOf(roots, there, standing(there));
    clipboardRef.current = { entities: read.entities, roots: read.roots, placed, prefabId: prefab?.prefabId ?? null, foot: footOf(viewportRef.current?.framing.worldBoxOfAll(roots) ?? null, placed) };
    setNotice(`Copied ${roots.length} object${roots.length === 1 ? '' : 's'}`, 'info');
  }, [chosen, clientRef, objectOf, openPrefabRef, setNotice, viewportRef]);

  /**
   * Edit → Paste (Ctrl+V): into the active scene (the open prefab, while one
   * is open), inside the chosen folder if one is chosen, where the objects
   * were copied. "Paste here" (`under`, a place in the page): on what is
   * under the pointer. Between a prefab and a scene, whose places have
   * nothing to do with one another: on the prefab's root, or where the
   * camera looks.
   */
  const paste = useCallback((under?: { readonly x: number; readonly y: number }): Promise<void> => {
    const clip = clipboardRef.current;
    if (clip === null) return Promise.resolve(setNotice('Nothing to paste yet: copy an object first (Ctrl+C)'));
    const here = under === undefined ? undefined : viewportRef.current?.dropPoint(under.x, under.y);
    const target = selectedIdRef.current !== null ? objectOf(selectedIdRef.current) : undefined;
    const folder = target?.kind === 'folder' ? target : undefined;
    const select = selectLater();
    return inTurn(async (c) => {
      const prefab = openPrefabRef.current;
      const there = around(c, prefab);
      const places = standing(there);
      const elsewhere = (): readonly [number, number, number] | undefined => {
        if (clip.prefabId === (prefab?.prefabId ?? null)) return undefined;
        if (prefab !== null) return places.get(prefab.rootId)?.at ?? [0, 0, 0];
        const [x, y, z] = viewportRef.current?.focusPoint() ?? [0, 0, 0];
        return [Math.round(x * 4) / 4, Math.round(y * 4) / 4, Math.round(z * 4) / 4];
      };
      const at = here ?? elsewhere();
      const offset = freeOffset(clip.placed, places.values(), at === undefined ? [0, 0, 0] : minus(at, clip.foot));
      const sceneId = folder?.sceneId ?? c.getSceneView().active;
      const listed = there.filter((e) => prefab !== null || e.sceneId === undefined || e.sceneId === sceneId);
      const entities = namedForPaste(clip, listed.map((e) => e.name));
      const res = await c.command('pasteEntities', { entities, parentId: folder?.id ?? prefab?.rootId ?? null, offset }, c.projection.revision);
      if (!res.ok) return reportFailure('Paste', res);
      await select((res.copies ?? []).map((x) => x.id), res.createdId);
    });
  }, [inTurn, objectOf, openPrefabRef, reportFailure, selectLater, selectedIdRef, setNotice, viewportRef]);

  return { duplicate, copy, paste, clipboardRef };
}
