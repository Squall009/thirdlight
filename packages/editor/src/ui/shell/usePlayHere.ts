/**
 * "Play from here" (the toolbar, the Scene view's menu, its key) and Play's
 * keys, which work wherever the focus is in the editor: Ctrl/Cmd+Enter starts
 * the game and stops it, with Shift it starts from here. A text of several
 * lines and an open dialog keep them.
 */
import { useCallback, useEffect, useRef } from 'react';
import type { PlaneLock } from '@thirdlight/project-model';
import { playKeyOf } from '../../session/play-keys';
import { sceneOfPlace } from '../../session/play-scene';
import type { ClientRef, SetNotice, ViewportRef } from './commands';
import type { PlaySession } from './usePlaySession';

export interface PlayHereDeps {
  clientRef: ClientRef;
  viewportRef: ViewportRef;
  session: Pick<PlaySession, 'playing' | 'play' | 'stop'>;
  /** The scene being worked in (undefined: a project of one scene). */
  activeSceneId: string | undefined;
  /** The scenes' default planes. */
  scenePlanes: ReadonlyMap<string, PlaneLock>;
  setNotice: SetNotice;
}

/** Starts Play at a point of the page (none: under the pointer, else where the Scene view looks). */
export type PlayHereAt = (at?: { x: number; y: number }) => Promise<void>;

export function usePlayHere(deps: PlayHereDeps): PlayHereAt {
  const latest = useRef(deps);
  latest.current = deps;
  const playHere = useCallback<PlayHereAt>(async (at) => {
    const { clientRef, viewportRef, session, activeSceneId, scenePlanes, setNotice } = latest.current;
    const c = clientRef.current;
    const found = await viewportRef.current?.playHere.find(at ?? null, activeSceneId === undefined ? undefined : scenePlanes.get(activeSceneId));
    if (c === null || found === undefined) return;
    if ('refused' in found) return setNotice(`Play from here: ${found.refused}.`);
    const { owner, ...place } = found;
    const sceneId = sceneOfPlace(owner === null ? undefined : c.projection.getEntity(owner)?.sceneId, activeSceneId, c.projection.startScenes);
    if (session.playing) await session.stop();
    await session.play({ ...(sceneId !== undefined ? { sceneId } : {}), place });
  }, []);
  useEffect(() => {
    // Before the focused field's own keys: Enter alone is the field's.
    const onKeyDown = (e: KeyboardEvent): void => {
      const key = playKeyOf(e);
      const at = e.target as HTMLElement | null;
      if (key === null || at?.tagName === 'TEXTAREA' || at?.isContentEditable === true || document.querySelector('[aria-modal="true"]') !== null) return;
      e.preventDefault();
      e.stopPropagation();
      // A field stores its edit when it loses the keyboard; the start waits for what is being stored.
      (document.activeElement as HTMLElement | null)?.blur();
      const { session } = latest.current;
      if (key === 'playHere') void playHere();
      else if (session.playing) void session.stop();
      else void session.play();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [playHere]);
  return playHere;
}
