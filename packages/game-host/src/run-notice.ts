/**
 * What the page tells the player when the game cannot go on by itself: its run ended on an error, or its picture is
 * gone (the graphics device was lost and is asked for again, or none came back).
 *
 * The game's own screens cannot say it: a run that ended keeps its last frame for good, and without a device the
 * canvas is black while the simulation goes on behind it. So the page puts a box over everything with what happened,
 * the reason in small type (for whoever is asked about it), and a button that starts the game anew where the page
 * gives one. A picture that is back within {@link PICTURE_LOST_SHOWN_AFTER_MS} is not worth a box.
 *
 * The state is looked at from a timer: neither a run nor a renderer that ended draws a frame that could.
 */
import { styleNode, type HostDom, type HostDomNode } from './dom';

/** How long the picture may be away before the player is told (ms). */
export const PICTURE_LOST_SHOWN_AFTER_MS = 1000;
/** How often the state is looked at (ms). */
export const RUN_NOTICE_TICK_MS = 500;
/** The reason's length in the box. */
const DETAIL_LIMIT = 240;

/** What the player is told. */
export type RunTrouble = 'run_ended' | 'picture_lost' | 'picture_gone';

const TITLES: Readonly<Record<RunTrouble, string>> = {
  run_ended: 'The game stopped',
  picture_lost: 'Bringing the picture back',
  picture_gone: 'No picture',
};

const TEXTS: Readonly<Record<RunTrouble, string>> = {
  run_ended: 'An error ended this run.',
  picture_lost: 'The graphics device stopped and is being started again. This can take a few minutes.',
  picture_gone: 'The graphics device could not be started.',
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
  /** The page's clock (ms). */
  now?(): number;
}

export interface RunNotice {
  /** The renderer's state changed. */
  renderer(info: { readonly state: 'initialising' | 'ready' | 'lost' | 'failed'; readonly reason: string }): void;
  /** A frame was drawn: the picture is there (a new renderer is ready before its programs are, and draws nothing until then). */
  drawn(): void;
  /** What the box says now (null: no box). */
  readonly shown: RunTrouble | null;
  dispose(): void;
}

export function createRunNotice(deps: RunNoticeDeps): RunNotice {
  const now = deps.now ?? (() => performance.now());
  /** When the picture was lost (null: it is there). */
  let lostAt: number | null = null;
  /** Why no picture comes any more. */
  let gone: string | null = null;
  let shown: RunTrouble | null = null;
  let box: HostDomNode | null = null;

  const draw = (trouble: RunTrouble | null, detail: string): void => {
    box?.remove();
    box = null;
    shown = trouble;
    if (trouble === null) return;
    const { dom } = deps;
    const root = dom.createElement('div');
    root.setAttribute?.('data-tl-run-notice', trouble);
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
    line(TITLES[trouble], 'font-size:22px');
    const mends = trouble === 'picture_lost';
    line(mends || deps.restart !== undefined ? TEXTS[trouble] : `${TEXTS[trouble]} ${RESTART_ELSEWHERE}`, '');
    if (detail !== '') line(detail.slice(0, DETAIL_LIMIT), 'font-size:12px;color:#9aa4b2;overflow-wrap:anywhere;user-select:text');
    root.appendChild(panel);
    deps.container.appendChild(root);
    box = root;
    if (mends) return;
    // A game that held the pointer gives it back, or nothing here could be clicked.
    (dom as { exitPointerLock?: () => void }).exitPointerLock?.();
    const { restart } = deps;
    if (restart === undefined) return;
    const button = dom.createElement('button');
    button.textContent = RESTART_LABEL;
    button.setAttribute?.('type', 'button');
    styleNode(button, 'font:inherit;padding:8px 14px;border-radius:8px;cursor:pointer;color:inherit;background:#ffffff26;border:2px solid #f4f1e8;align-self:center');
    button.addEventListener?.('click', () => restart());
    panel.appendChild(button);
    (button as { focus?: () => void }).focus?.();
  };

  const look = (): void => {
    const failure = deps.failure();
    const next: RunTrouble | null = failure !== null ? 'run_ended' : gone !== null ? 'picture_gone' : lostAt !== null && now() - lostAt >= PICTURE_LOST_SHOWN_AFTER_MS ? 'picture_lost' : null;
    if (next !== shown) draw(next, next === 'run_ended' ? failure! : next === 'picture_gone' ? gone! : '');
  };
  const timer = setInterval(look, RUN_NOTICE_TICK_MS);

  return {
    renderer(info) {
      if (info.state === 'failed') gone = info.reason;
      else if (info.state === 'lost') lostAt ??= now();
    },
    drawn() {
      lostAt = null;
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
