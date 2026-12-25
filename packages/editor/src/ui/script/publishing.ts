/**
 * What the code tabs and the visual script's tab do alike: compile what is
 * written once the typing rests, and publish it, asking for the trust it
 * needs, then play when a play key asked for it.
 *
 * Browser-only (React).
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';

import type { PlayKey } from '../../session/play-keys';

/** Idle pause before what is written is compiled (long enough not to compile mid-word). */
export const CHECK_IDLE_MS = 700;

export interface IdleCheck<R> {
  /** The newest answer (null: none yet, or one is on its way). */
  readonly result: R | null;
  readonly checking: boolean;
  /** Compile now, unless what is written was compiled already. */
  now: () => void;
  /** Compile now. */
  again: () => void;
}

/** Compiles `text` after a short pause following each edit (and once on load); a later compile's answer wins. */
export function useIdleCheck<R>(text: string | null, check: () => Promise<R>): IdleCheck<R> {
  const [state, setState] = useState<{ of: string | null; result: R | null }>({ of: null, result: null });
  const latest = useRef({ text, check });
  latest.current = { text, check };
  const timer = useRef<number | null>(null);
  const seq = useRef(0);
  const again = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const mine = ++seq.current;
    const of = latest.current.text;
    setState({ of, result: null });
    void latest.current.check().then((result) => {
      if (mine === seq.current) setState({ of, result });
    });
  }, []);
  useEffect(() => {
    if (text === null) return;
    timer.current = window.setTimeout(again, CHECK_IDLE_MS);
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    };
  }, [text, again]);
  return { result: state.result, checking: state.of !== null && state.result === null, now: () => (state.of === text ? undefined : again()), again };
}

/** Play, as the item in front has it. */
export interface PlayFromItem {
  /** The item in front takes the Play button and its keys first (null: nothing in front does). */
  readonly front: MutableRefObject<((key: PlayKey) => void) | null>;
  /** Starts the game, again when it runs. */
  readonly start: (key: PlayKey) => void;
}

/** Before and beside what a publish answers. */
type Unanswered = { readonly kind: 'working' } | { readonly kind: 'failed'; readonly message: string };

export interface Publishing<O> {
  /** The last outcome, and the play that was asked for with it. */
  readonly state: { readonly outcome: O | Unanswered; readonly then: PlayKey | null } | null;
  /** Publish (`acknowledge`: the trust it asked for is given), then play when `then` says so. */
  readonly run: (acknowledge: boolean, then: PlayKey | null) => void;
  readonly clear: () => void;
}

/**
 * Publishing the item in front, one at a time. While the item shows, Play's
 * button and keys publish its edits first; with none they play at once.
 *
 * What a publish asked or said is about the `text` it had: another text,
 * typed here or published elsewhere, takes it back, so that a trust given
 * is for the source it was asked for.
 */
export function usePublishing<O extends { kind: string }>(text: string | null, play: PlayFromItem, edited: () => boolean, publish: (acknowledge: boolean) => Promise<O>, beforePlay?: () => void): Publishing<O> {
  const [state, setState] = useState<Publishing<O>['state']>(null);
  const clear = useCallback(() => setState(null), []);
  useEffect(() => clear(), [text, clear]);
  const busy = useRef(false);
  const start = (key: PlayKey): void => {
    beforePlay?.();
    play.start(key);
  };
  const run = (acknowledge: boolean, then: PlayKey | null): void => {
    if (busy.current) return;
    busy.current = true;
    setState({ outcome: { kind: 'working' }, then });
    void publish(acknowledge)
      .catch((e: unknown): Unanswered => ({ kind: 'failed', message: e instanceof Error ? e.message : String(e) }))
      .then((outcome) => {
        busy.current = false;
        setState({ outcome, then });
        if (then !== null && (outcome.kind === 'published' || outcome.kind === 'saved')) start(then);
      });
  };
  const onKey = useRef<(key: PlayKey) => void>(() => undefined);
  onKey.current = (key) => (edited() ? run(false, key) : start(key));
  const { front } = play;
  useEffect(() => {
    const mine = (key: PlayKey): void => onKey.current(key);
    front.current = mine;
    return () => {
      if (front.current === mine) front.current = null;
    };
  }, [front]);
  return { state, run, clear };
}

/** What a trust question's button says it does next. */
export const thenText = (publish: string, then: PlayKey | null): string => (then === null ? publish : `${publish} and play${then === 'playHere' ? ' from here' : ''}`);
