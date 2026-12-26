/**
 * The page's clock for a game that is drawn without a graphics card. A frame in software takes many times what the
 * game's own work in it takes, so a game played like that never sees the time a player's frames have: what it spreads
 * over frames it does at once, as on a page that is hopelessly late. On this clock the drawing costs nothing: the next
 * frame is due when a card that is never late would have it, and only the page's own work, at a share of the time it
 * took (it shares the processor with the drawing), can make a frame late.
 *
 * `installSteadyClock` is for `addInitScript`, before any other script; it runs in the page and closes over nothing.
 * The workers keep their own clocks: to the game they are as fast as if they had the machine to themselves.
 */
export function installSteadyClock({ hz, workShare }: { readonly hz: number; readonly workShare: number }): void {
  const real = performance.now.bind(performance);
  const ask = requestAnimationFrame.bind(window);
  const interval = 1000 / hz;
  /** The game's time when the last frame began and ended, and the machine's when this frame or this wait began. */
  let start = real();
  let end = start;
  let since = start;
  let inFrame = false;
  const now = (): number => {
    const did = (real() - since) * workShare;
    // Between two frames the time stops short of the next one: what runs there never finds itself late for it.
    return inFrame ? start + did : Math.max(end, Math.min(end + did, start + interval - 0.01));
  };
  let calls = new Map<number, FrameRequestCallback>();
  let asked = 0;
  const frame = (): void => {
    start = Math.max(end, start + interval);
    since = real();
    inFrame = true;
    const mine = calls;
    calls = new Map();
    for (const call of mine.values()) {
      try {
        call(start);
      } catch (e) {
        reportError(e);
      }
    }
    end = now();
    since = real();
    inFrame = false;
  };
  Object.defineProperty(performance, 'now', { configurable: true, value: now });
  window.requestAnimationFrame = (call) => {
    if (calls.size === 0) ask(frame);
    calls.set((asked += 1), call);
    return asked;
  };
  window.cancelAnimationFrame = (id) => void calls.delete(id);
}
