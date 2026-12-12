/**
 * Where a Play start is while its answer is awaited: the stage being prepared, how long it has taken and the stages
 * done (`GET /api/v1/projects/:projectId/play/progress`). A client that gives up waiting (the editor, `tl_play_start`,
 * a proxy's timeout in front of it) reads it and names the stage it gave up in, instead of a bare timeout.
 *
 * The start route times its stages as each ends (`timings` in the start answer); the closure's own stages
 * (`CLOSURE_STAGES`) are timed the same way inside its `closure` stage. The stage being prepared is the first of
 * either list that has not ended.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CLOSURE_STAGES } from '@thirdlight/exporter';
import type { PlayStartProgress, SessionError } from '@thirdlight/protocol';

/** The start route's stages in the order it runs them (each `mark`ed as it ends). */
export const PLAY_START_STAGES = ['session', 'request', 'check', 'warm', 'state', 'capture', 'bundle', 'closure', 'layers', 'publish'] as const;

/** What each stage does, as the editor and the tools say it. */
const STAGE_WORDS: Readonly<Record<string, string>> = {
  session: 'opening an editor session for the play',
  request: 'reading the request',
  check: "checking the project's files (imports missing from the cache are made again)",
  warm: 'waiting for the Play build made ahead',
  state: "reading the project's state",
  capture: 'capturing the content',
  bundle: 'reading the play bundle',
  'closure.view': 'gathering the content',
  'closure.behaviors': 'compiling the scripts',
  'closure.assets': 'preparing assets and texture arrays',
  'closure.scenes': 'writing the scenes',
  'closure.rigs': 'reading the rigs',
  'closure.manifest': 'writing the manifest',
  layers: "compiling the layers round the start (the Scene view's camera)",
  publish: 'publishing the play content',
};

/** The stage being prepared: the first start stage not ended, inside the closure the first closure stage not ended. */
export function playStartStage(done: Readonly<Record<string, number>>, closure: Readonly<Record<string, number>>): string {
  const s = PLAY_START_STAGES.find((x) => done[x] === undefined);
  if (s === undefined) return 'answer';
  if (s !== 'closure') return s;
  const c = CLOSURE_STAGES.find((x) => closure[x] === undefined);
  return c === undefined ? 'closure' : `closure.${c}`;
}

/** One project's start under way: its clock and the two timing tables its route fills as stages end. */
export interface StartUnderWay {
  readonly startedAt: number;
  readonly done: Readonly<Record<string, number>>;
  readonly closure: Readonly<Record<string, number>>;
  /** A stage's words for this start, where they hold a count (`layers`: the regions still compiling). */
  readonly notes?: Readonly<Record<string, string>>;
}

/** The progress answer of a start under way (`starting: false` when none is). */
export function startProgressOf(s: StartUnderWay | undefined, now: number): PlayStartProgress {
  if (s === undefined) return { ok: true, starting: false };
  const stage = playStartStage(s.done, s.closure);
  const elapsedMs = Math.max(0, Math.round(now - s.startedAt));
  const sum = (t: Readonly<Record<string, number>>): number => Object.values(t).reduce((a, b) => a + b, 0);
  // The closure's own stages only (a part timed inside one, `assets.arrays`, is not a stage).
  const closureEnded = CLOSURE_STAGES.reduce((a, k) => a + (s.closure[k] ?? 0), 0);
  const ended = sum(s.done) + (stage.startsWith('closure.') ? closureEnded : 0);
  return {
    ok: true,
    starting: true,
    stage,
    what: s.notes?.[stage] ?? STAGE_WORDS[stage] ?? stage,
    elapsedMs,
    stageMs: Math.max(0, elapsedMs - ended),
    done: { ...s.done, ...Object.fromEntries(Object.entries(s.closure).map(([k, v]) => [`closure.${k}`, v])) },
  };
}

/**
 * Each project's newest Play start under way: `begin` makes the two tables the start route fills as its stages end,
 * `end` drops them once the route is done (whether or not its caller still waits: a caller that gave up reads where
 * the start went on), `route` answers `GET …/play/progress`.
 */
export function startProgressRegistry(deps: {
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly sendError: (res: ServerResponse, error: SessionError) => void;
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}) {
  const underWay = new Map<string, StartUnderWay>();
  return {
    begin(projectId: string, startedAt: number): StartUnderWay & { done: Record<string, number>; closure: Record<string, number>; notes: Record<string, string> } {
      const mine = { startedAt, done: {} as Record<string, number>, closure: {} as Record<string, number>, notes: {} as Record<string, string> };
      underWay.set(projectId, mine);
      return mine;
    },
    end(projectId: string, mine: StartUnderWay): void {
      if (underWay.get(projectId) === mine) underWay.delete(projectId);
    },
    route(req: IncomingMessage, res: ServerResponse, projectId: string): void {
      const authError = deps.requireAuth(req, projectId, false);
      if (authError !== null) deps.sendError(res, authError);
      else deps.sendJson(res, 200, startProgressOf(underWay.get(projectId), performance.now()));
    },
  };
}
