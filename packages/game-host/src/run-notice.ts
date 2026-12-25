/**
 * What the page tells the player when the game cannot go on by itself: its run ended on an error, or its picture is
 * gone (the graphics device was lost and is asked for again, or none came back; or every frame fails).
 *
 * The game's own screens cannot say it: a run that ended keeps its last frame for good, without a device the canvas
 * is black while the simulation goes on behind it, and a frame that fails leaves the one before it. So the page puts
 * a box over everything with what happened, the reason in small type (for whoever is asked about it), and a button
 * that starts the game anew where the page gives one. A picture that is back within {@link
 * PICTURE_LOST_SHOWN_AFTER_MS} is not worth a box. One that comes back in parts (the scene's objects before the
 * ground they stand on) keeps it until it is whole.
 *
 * The state is looked at from a timer: neither a run nor a renderer that ended draws a frame that could.
 *
 * A game that could not even start has the same box ({@link showStartFailed}).
 */
import { SCENE_READY_WAIT_S } from '@thirdlight/runtime';

import { styleNode, type HostDom, type HostDomNode } from './dom';

/** How long the picture may be away before the player is told (ms). */
export const PICTURE_LOST_SHOWN_AFTER_MS = 1000;
/** How long the rest of a picture may come after its first frame (ms): as long as a scene's start is waited for. */
export const PICTURE_WHOLE_WAIT_MS = SCENE_READY_WAIT_S * 1000;
/** How long every frame may fail before the player is told (ms). */
export const PICTURE_FAILS_SHOWN_AFTER_MS = 5000;
/** How often the state is looked at (ms). */
export const RUN_NOTICE_TICK_MS = 500;
/** The reason's length in the box. */
const DETAIL_LIMIT = 240;

/** What the player is told. */
export type RunTrouble = 'run_ended' | 'picture_lost' | 'picture_gone' | 'picture_fails';

interface BoxParts {
  /** What it is about (the box's own mark, for tools). */
  readonly mark: string;
  readonly title: string;
  readonly text: string;
  /** The reason in small type ('': none). */
  readonly detail: string;
  /** The way out (null: none). */
  readonly button: { readonly label: string; readonly press: () => void } | null;
}

/** Puts the box over everything in the container, its button held by the keyboard. */
function noticeBox(dom: HostDom, container: HostDomNode, parts: BoxParts): HostDomNode {
  const root = dom.createElement('div');
  root.setAttribute?.('data-tl-run-notice', parts.mark);
  root.setAttribute?.('role', 'alert');
  styleNode(root, 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#000a;z-index:2147482980;font:16px/1.45 system-ui,sans-serif;color:#f4f1e8');
  const panel = dom.createElement('div');
  styleNode(panel, 'max-width:min(440px,86vw);padding:20px 24px;border-radius:12px;background:#1b2330;display:flex;flex-direction:column;gap:10px;text-align:center;box-shadow:0 10px 40px #0008');
  const line = (text: string, css: string): void => {
    const el = dom.createElement('div');
    el.textContent = text;
    styleNode(el, css);
    panel.appendChild(el);
  };
  line(parts.title, 'font-size:22px');
  line(parts.text, '');
  if (parts.detail !== '') line(parts.detail.slice(0, DETAIL_LIMIT), 'font-size:12px;color:#9aa4b2;overflow-wrap:anywhere;user-select:text');
  root.appendChild(panel);
  container.appendChild(root);
  const way = parts.button;
  if (way === null) return root;
  const button = dom.createElement('button');
  button.textContent = way.label;
  button.setAttribute?.('type', 'button');
  styleNode(button, 'font:inherit;padding:8px 14px;border-radius:8px;cursor:pointer;color:inherit;background:#ffffff26;border:2px solid #f4f1e8;align-self:center');
  button.addEventListener?.('click', way.press);
  panel.appendChild(button);
  (button as { focus?: () => void }).focus?.();
  return root;
}

/** What a page says whose game could not start: because it was given no graphics (`graphics`), or for any other reason. */
export function showStartFailed(deps: { readonly dom: HostDom; readonly container: HostDomNode; readonly reason: string; readonly graphics: boolean; readonly again: () => void }): void {
  noticeBox(deps.dom, deps.container, {
    mark: 'start_failed',
    title: 'The game could not start',
    text: deps.graphics
      ? 'It draws with WebGPU, which did not start here. Try again in a few minutes if the game ran here before; otherwise a newer graphics driver may help, and in a browser a current version of Chrome or Edge.'
      : 'Something it needs could not be loaded. Check the connection, then try again.',
    detail: deps.reason,
    button: { label: 'Try again', press: deps.again },
  });
}

const TITLES: Readonly<Record<RunTrouble, string>> = {
  run_ended: 'The game stopped',
  picture_lost: 'Bringing the picture back',
  picture_gone: 'No picture',
  picture_fails: 'No picture',
};

const TEXTS: Readonly<Record<RunTrouble, string>> = {
  run_ended: 'An error ended this run.',
  picture_lost: 'The graphics device stopped and is being started again. This can take a few minutes.',
  picture_gone: 'The graphics device could not be started.',
  picture_fails: 'The game goes on, but its picture cannot be drawn.',
};

/** The way out of what does not mend itself: the page's button, or in words where it has none. */
const RESTART_LABEL = 'Start again';
const RESTART_ELSEWHERE = 'Stop Play and start it again.';

export interface RunNoticeDeps {
  readonly dom: HostDom;
  readonly container: HostDomNode;
  /** Why the run ended on an error (null: it did not). */
  failure(): string | null;
  /** Starts the game anew (absent: the page cannot; Play, where the editor does). */
  readonly restart?: () => void;
  /** Whether what comes back after the first frame is there too (the voxel worlds; asked with each frame until it is). */
  readonly whole?: () => boolean;
  /** The page's clock (ms). */
  now?(): number;
}

export interface RunNotice {
  /** The renderer's state changed. */
  renderer(info: { readonly state: 'initialising' | 'ready' | 'lost' | 'failed'; readonly reason: string }): void;
  /** A frame was drawn (a new renderer is ready before its programs are, and draws nothing until then). */
  drawn(): void;
  /** A frame failed: what was drawn last stays. */
  failed(reason: string): void;
  /** What the box says now (null: no box). */
  readonly shown: RunTrouble | null;
  dispose(): void;
}

export function createRunNotice(deps: RunNoticeDeps): RunNotice {
  const now = deps.now ?? (() => performance.now());
  /** When the picture was lost (null: it is there), and when its first frame since was drawn. */
  let lostAt: number | null = null;
  let firstAt: number | null = null;
  /** The frames that failed with none drawn between them (null: the last one was drawn). */
  let fails: { readonly since: number; last: number; reason: string } | null = null;
  /** Why no picture comes any more. */
  let gone: string | null = null;
  let shown: RunTrouble | null = null;
  let box: HostDomNode | null = null;

  const draw = (trouble: RunTrouble | null, detail: string): void => {
    box?.remove();
    box = null;
    shown = trouble;
    if (trouble === null) return;
    const { dom, restart } = deps;
    const mends = trouble === 'picture_lost';
    // A game that held the pointer gives it back, or nothing here could be clicked.
    if (!mends) (dom as { exitPointerLock?: () => void }).exitPointerLock?.();
    box = noticeBox(dom, deps.container, {
      mark: trouble,
      title: TITLES[trouble],
      text: mends || restart !== undefined ? TEXTS[trouble] : `${TEXTS[trouble]} ${RESTART_ELSEWHERE}`,
      detail,
      button: mends || restart === undefined ? null : { label: RESTART_LABEL, press: restart },
    });
  };

  const look = (): void => {
    const failure = deps.failure();
    const [next, detail]: readonly [RunTrouble | null, string] =
      failure !== null
        ? ['run_ended', failure]
        : gone !== null
          ? ['picture_gone', gone]
          : fails !== null && fails.last - fails.since >= PICTURE_FAILS_SHOWN_AFTER_MS
            ? ['picture_fails', fails.reason]
            : [lostAt !== null && now() - lostAt >= PICTURE_LOST_SHOWN_AFTER_MS ? 'picture_lost' : null, ''];
    if (next !== shown) draw(next, detail);
  };
  const timer = setInterval(look, RUN_NOTICE_TICK_MS);

  return {
    renderer(info) {
      if (info.state === 'failed') gone = info.reason;
      else if (info.state === 'lost') {
        lostAt ??= now();
        // What failed on the device that went says nothing of the next one.
        firstAt = fails = null;
      }
    },
    drawn() {
      fails = null;
      if (lostAt === null) return;
      firstAt ??= now();
      if (deps.whole?.() !== false || now() - firstAt >= PICTURE_WHOLE_WAIT_MS) lostAt = null;
    },
    failed(reason) {
      fails ??= { since: now(), last: 0, reason };
      fails.last = now();
      fails.reason = reason;
    },
    get shown() {
      return shown;
    },
    dispose() {
      clearInterval(timer);
      draw(null, '');
    },
  };
}
