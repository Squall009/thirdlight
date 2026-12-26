/**
 * Frames worked out and not drawn, for a page that only waits. Without a graphics card a frame's drawing takes ten
 * times the game's own work in it, and what a game still brings in after a walk comes over a thousand frames. With the
 * drawing off the page does all it does for a frame and makes every pass, and none of their draws goes to the card.
 *
 * What is drawn once for many frames (a shadow map that is kept) stays empty where that fell into the wait: for runs
 * that count what frames ask for, never for pictures.
 *
 * `installDrawSwitch` is for `addInitScript`, before a script that counts the draws; it and `switchDraws` run in the
 * page and close over nothing.
 */
interface DrawSwitch {
  __tlUndrawn?: boolean;
}

export function installDrawSwitch(): void {
  const page = globalThis as unknown as DrawSwitch & { GPURenderPassEncoder?: { prototype: Record<string, ((...a: unknown[]) => unknown) | undefined> } };
  const pass = page.GPURenderPassEncoder?.prototype;
  for (const method of ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect', 'executeBundles']) {
    const draw = pass?.[method];
    if (pass === undefined || draw === undefined) continue;
    pass[method] = function (this: object, ...a: unknown[]) {
      return page.__tlUndrawn === true ? undefined : draw.apply(this, a);
    };
  }
}

/** The page's draws on or off from now on (no effect on a page without the switch). */
export function switchDraws(on: boolean): void {
  (globalThis as unknown as DrawSwitch).__tlUndrawn = !on;
}
