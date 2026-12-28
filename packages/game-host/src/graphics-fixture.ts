/** A player's graphics settings over a stand-in for the renderer and the frame pacing: for tests of what shows and changes them. */
import { DEFAULT_QUALITY_LEVELS, graphicsBaseOf, qualityLevelOf, type FrameRateCap, type GraphicsChoices } from '@thirdlight/project-model';

import { Graphics, type GraphicsConfig } from './graphics';

export interface GraphicsFixtureOptions extends Partial<GraphicsConfig> {
  /** What the browser kept (a map to look into, and to start again from). */
  readonly kept?: Map<string, string>;
  /** The level the game starts at on this machine. */
  readonly starts?: string;
  /** The page is not to be written to. */
  readonly full?: boolean;
}

export function graphicsFixture(o: GraphicsFixtureOptions = {}) {
  const { kept = new Map<string, string>(), starts = 'medium', full = false, ...config } = o;
  const levels = config.levels ?? DEFAULT_QUALITY_LEVELS;
  /** What the renderer and the pacing were told last, and what was said. */
  const told = { quality: null as string | null, choices: {} as GraphicsChoices, cap: (config.base?.frameRateCap ?? null) as FrameRateCap | null, log: [] as string[] };
  const graphics = new Graphics({
    config: { levels, base: graphicsBaseOf({}), ...config },
    adapter: () => ({
      setQuality: (id) => ((told.quality = id), true),
      setGraphics: (choices) => void (told.choices = choices),
      startingQuality: () => starts,
      qualityLevel: () => qualityLevelOf(levels, told.quality ?? starts).id,
    }),
    frameRateCap: () => told.cap,
    setFrameRateCap: (fps) => void (told.cap = fps),
    storage: {
      get: (k) => kept.get(k) ?? null,
      set: (k, v) => {
        if (full) throw Object.assign(new Error('no room'), { name: 'QuotaExceededError' });
        kept.set(k, v);
      },
      remove: (k) => void kept.delete(k),
    },
    namespace: 'game',
    log: (message) => void told.log.push(message),
  });
  graphics.start();
  return { graphics, told, kept };
}
