/**
 * Play as the editor starts it: the toolbar's buttons, "Play from here" (the
 * Scene view's menu too), and Play's keys, which work wherever the focus is
 * in the editor: Ctrl/Cmd+Enter starts the game and stops it, with Shift it
 * starts from here. An item in front that publishes takes them first, so its
 * edits are in the game. A text of several lines and an open dialog keep the
 * keys.
 */
import { useCallback, useEffect, useRef } from 'react';
import type { PlaneLock } from '@thirdlight/project-model';
import { playKeyOf, type PlayKey } from '../../session/play-keys';
import { sceneOfPlace } from '../../session/play-scene';
import type { PlayFromItem } from '../script/publishing';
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
  /** The Project Settings window covers the item in front. */
  covered: boolean;
  setNotice: SetNotice;
}

export interface PlayControls extends PlayFromItem {
  /** Starts Play at a point of the page (none: under the pointer, else where the Scene view looks). */
  readonly here: (at?: { x: number; y: number }) => Promise<void>;
  /** A Play button or key: the item in front has it first. */
  readonly press: (key: PlayKey) => void;
}

export function usePlayHere(deps: PlayHereDeps): PlayControls {
  const latest = useRef(deps);
  latest.current = deps;
  const front = useRef<((key: PlayKey) => void) | null>(null);
  const here = useCallback<PlayControls['here']>(async (at) => {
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
  const start = useCallback(
    (key: PlayKey): void => {
      const { session } = latest.current;
      if (key === 'playHere') void here();
      else void (session.playing ? session.stop() : Promise.resolve()).then(() => session.play());
    },
    [here],
  );
  const press = useCallback(
    (key: PlayKey): void => {
      const { session, covered } = latest.current;
      if (front.current !== null && !covered) front.current(key);
      else if (key === 'play' && session.playing) void session.stop();
      else start(key);
    },
    [start],
  );
  useEffect(() => {
    // Before the focused field's own keys: Enter alone is the field's.
    const onKeyDown = (e: KeyboardEvent): void => {
      const key = playKeyOf(e);
      if (key === null || document.querySelector('[aria-modal="true"]') !== null) return;
      const at = e.target as HTMLElement | null;
      const publishes = front.current !== null && !latest.current.covered;
      if (!publishes && (at?.tagName === 'TEXTAREA' || at?.isContentEditable === true)) return;
      e.preventDefault();
      e.stopPropagation();
      // A field stores its edit when it loses the keyboard; the start waits for what is being stored. Code has it as it is typed.
      if (at?.isContentEditable !== true) (document.activeElement as HTMLElement | null)?.blur();
      press(key);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [press]);
  return { here, press, front, start };
}
