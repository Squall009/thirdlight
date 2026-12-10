/**
 * A project API over HTTP with each step's large-plant tiles waited for (benches, picture runs, the e2e backend's
 * commands): the backend makes them after the step answers.
 */
export type ApiCall = (path: string, body?: unknown, method?: string) => Promise<{ status: number; json: Record<string, unknown> }>;
type PlantsFollow = { pending: number; finished: number; reports: unknown[] };

/** How long a bench waits for a step's plant tiles (a whole town's grass growing a tree took about 5 min). */
const PLANTS_SETTLE_MS = 30 * 60_000;

/**
 * The project API with each step's large-plant tiles waited for: the backend makes them after the step answers, so a
 * bench's next step, take or undo would otherwise race them. The reports of the run that made them are put in the
 * answer as `plants` (where the step's answer held them when the tiles were made inside it), with `answerMs`, the
 * step's own answer, and `plantsMs`, the wall clock from the answer to the tiles landing.
 */
export function withPlantsSettled(call: ApiCall, project: string): ApiCall {
  // A read, so sent again when its connection drops: the tiles' overlay write holds the backend's thread for tens of
  // seconds on a town, and a request waiting through it can be cut by the server's header timer.
  const follow = async (): Promise<PlantsFollow | null> => {
    for (let i = 0; ; i++) {
      try {
        return ((await call('commands', { op: 'queryProject', projectId: project, args: {} })).json['followUps'] as { plants?: PlantsFollow } | undefined)?.plants ?? null;
      } catch (e) {
        if (i >= 20) throw e;
        await new Promise((ok) => setTimeout(ok, 1000));
      }
    }
  };
  return async (path, body = {}, method = 'POST') => {
    const op = (body as { op?: unknown } | null)?.op;
    if (path !== 'commands' || typeof op !== 'string' || op.startsWith('query')) return call(path, body, method);
    const f0 = (await follow())?.finished ?? 0;
    const ta = performance.now();
    const r = await call(path, body, method);
    const t0 = performance.now();
    let f = await follow();
    while (f !== null && f.pending > 0) {
      if (performance.now() - t0 > PLANTS_SETTLE_MS) throw new Error(`${op}: its plant tiles were still being made after ${PLANTS_SETTLE_MS / 60_000} min`);
      await new Promise((ok) => setTimeout(ok, 250));
      f = await follow();
    }
    return f !== null && f.finished > f0 ? { ...r, json: { ...r.json, plants: f.reports, answerMs: Math.round(t0 - ta), plantsMs: Math.round(performance.now() - t0) } } : r;
  };
}
