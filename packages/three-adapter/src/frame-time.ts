/**
 * The time (ms, on `performance.now()`'s clock) the frame being drawn belongs to: the page's animation frame's own
 * timestamp. What moves by time in the picture (effects, animation, wind, clouds) follows it: the callback itself
 * runs up to a refresh late behind other work, and a step measured there is uneven though the frames are not.
 *
 * Outside a page (Node, a worker) there is no such time and `performance.now()` answers, as it does when the page's
 * frame time is stale (a draw asked for with no animation frame running).
 */
const STALE_MS = 100;

export function frameTimeMs(): number {
  const now = globalThis.performance?.now?.() ?? 0;
  const frame = (globalThis as { document?: { timeline?: { currentTime?: unknown } } }).document?.timeline?.currentTime;
  return typeof frame === 'number' && frame <= now && now - frame < STALE_MS ? frame : now;
}
