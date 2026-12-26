/**
 * Cleaning up what the project keeps on disk that nothing uses any more: it is
 * counted once the first file check is through, brought up over the Scene view
 * while nobody agreed to a clean-up of this project, shown in the Clean up
 * dialog, and deleted from there on the owner's word.
 *
 * Browser-only (React).
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { Leftovers } from '@thirdlight/project-model';

import { headlessEditor } from '../../session/client';
import { cleanedUp, leftoversOffer } from '../../session/leftovers';
import type { ItemActions } from '../project/useItemActions';
import type { ClientRef } from './commands';
import type { EditorDialogsState } from './useEditorDialogs';

export interface CleanUp {
  /** What there is (null: not counted yet, or it could not be: `error`). */
  readonly found: Leftovers | null;
  /** What the editor asks over the Scene view (null: nothing, or it was put off). */
  readonly offer: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  /** What the last clean-up did. */
  readonly done: string | null;
  /** Whether the pictures go too. */
  readonly pictures: boolean;
  readonly setPictures: (on: boolean) => void;
  readonly open: () => void;
  readonly putOff: () => void;
  readonly run: () => Promise<void>;
}

export function useCleanUp(d: {
  readonly clientRef: ClientRef;
  /** The project's files were checked: before that a file changed outside the editor may still count as in use. */
  readonly checked: boolean;
  readonly deleteItems: ItemActions['removeAll'];
  readonly setDialog: EditorDialogsState['setDialog'];
}): CleanUp {
  const { clientRef, checked, deleteItems, setDialog } = d;
  const [found, setFound] = useState<Leftovers | null>(null);
  const [later, setLater] = useState(false);
  const [state, setState] = useState<{ readonly busy: boolean; readonly error: string | null; readonly done: string | null }>({ busy: false, error: null, done: null });
  const [pictures, setPictures] = useState(true);

  const count = useCallback(async (): Promise<string | null> => {
    const r = await clientRef.current?.leftovers();
    if (r?.ok === true) setFound(r.leftovers);
    return r === undefined || r.ok ? null : r.error.message;
  }, [clientRef]);

  // An editor that may not ask (its token is not the owner's), or that nobody sits at, brings nothing up.
  const asked = useRef(false);
  useEffect(() => {
    if (!checked || asked.current || headlessEditor()) return;
    asked.current = true;
    void count();
  }, [checked, count]);

  const open = useCallback(() => {
    setLater(true);
    setState({ busy: false, error: null, done: null });
    setDialog('cleanUp');
    void count().then((error) => setState((s) => ({ ...s, error })));
  }, [count, setDialog]);

  const run = useCallback(async () => {
    const c = clientRef.current;
    if (c === null || found === null) return;
    setState({ busy: true, error: null, done: null });
    const r = await c.removeLeftovers();
    if (!r.ok) return setState({ busy: false, error: r.error.message, done: null });
    const chosen = pictures ? found.pictures.items : [];
    const gone = chosen.length === 0 ? null : await deleteItems({ items: chosen.map((p) => ({ kind: 'texture', id: p.assetId })), folders: [] });
    const deleted = gone?.ok === true ? gone.change.removed.reduce((n, k) => n + k.ids.length, 0) : 0;
    await count();
    setState({
      busy: false,
      error: gone?.ok === false ? `The pictures were not deleted: ${gone.message}` : null,
      done: cleanedUp(r.removed, gone?.ok === true ? { deleted, kept: chosen.length - deleted } : null),
    });
  }, [clientRef, found, pictures, deleteItems, count]);

  return { found, offer: found === null || later ? null : leftoversOffer(found), ...state, pictures, setPictures, open, putOff: useCallback(() => setLater(true), []), run };
}
