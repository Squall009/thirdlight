/**
 * The scripts' and script libraries' edits that are not published (saved)
 * yet: kept in this browser until they are, so a reload brings them back, and
 * named in the status bar and on their tabs, because Play runs what is
 * published.
 */
import { useEffect, useMemo, useReducer, useState } from 'react';
import type { ScriptLibrary } from '@thirdlight/project-model';

import { browserStorage } from '../../session/browser-storage';
import type { DocRef } from '../../session/editor-window';
import { KeptDrafts } from '../../session/kept-drafts';
import type { BehaviorDeclarationView } from '../../session/prefab-projection';
import { LIBRARY_FORM, SCRIPT_FORM } from '../../session/script-drafts';
import { newCodeMemory, type CodeMemory } from '../script/CodeEditor';

/** An item with edits not published yet, as the editor window's document. */
export type UnpublishedItem = DocRef & { readonly name: string };

export function useUnpublished(projectId: string | null, scripts: readonly BehaviorDeclarationView[], libraries: readonly ScriptLibrary[]) {
  /** Goes up when an item becomes edited or is no longer. */
  const [draftsVersion, changed] = useReducer((n: number) => n + 1, 0);
  const [{ scriptDrafts, libraryDrafts, memoryOf }] = useState(() => {
    const storage = projectId === null ? null : browserStorage();
    const memories = new Map<string, CodeMemory>();
    return {
      scriptDrafts: new KeptDrafts(storage, `thirdlight.draft.script.${projectId}.`, SCRIPT_FORM, changed),
      libraryDrafts: new KeptDrafts(storage, `thirdlight.draft.library.${projectId}.`, LIBRARY_FORM, changed),
      /** What a tab's code view keeps while it is not shown. */
      memoryOf: (tab: string): CodeMemory => {
        const memory = memories.get(tab) ?? newCodeMemory();
        memories.set(tab, memory);
        return memory;
      },
    };
  });
  useEffect(() => {
    // The page goes: what was typed last is kept at once. Edits this browser could not keep: it asks before they are lost.
    const leaving = (e: Event): void => {
      const kept = [scriptDrafts.keepNow(), libraryDrafts.keepNow()];
      if (kept.includes(false)) e.preventDefault();
    };
    window.addEventListener('beforeunload', leaving);
    window.addEventListener('pagehide', leaving);
    return () => {
      window.removeEventListener('beforeunload', leaving);
      window.removeEventListener('pagehide', leaving);
    };
  }, [scriptDrafts, libraryDrafts]);
  const unpublished = useMemo<UnpublishedItem[]>(
    () => [
      ...scripts.filter((b) => scriptDrafts.edited(b.behaviorId)).map((b) => ({ kind: 'script', id: b.behaviorId, name: b.displayName })),
      ...libraries.filter((l) => libraryDrafts.edited(l.libraryId)).map((l) => ({ kind: 'script-library', id: l.libraryId, name: l.name })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the drafts change in place; draftsVersion signals it
    [scripts, libraries, scriptDrafts, libraryDrafts, draftsVersion],
  );
  return { scriptDrafts, libraryDrafts, draftsVersion, memoryOf, unpublished };
}
