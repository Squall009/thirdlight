/**
 * The game's own animators and sprites with nothing else of a game round them
 * (no script, no player, no physics): what the editor plays figures with, in
 * the Scene view and in its previews.
 *
 * Pure.
 */
import type { SpriteSheet } from '@thirdlight/project-model';
import { spriteTimings } from '@thirdlight/project-model/sprite-sheet-edit';
import { AnimatorSystem, DEFAULT_FIXED_STEP_HZ, type AnimatorControllerLike, type AnimatorSystemHost } from '@thirdlight/runtime';

/** Steps a second, as in a game whose project sets no other rate. */
export const FIGURE_HZ = DEFAULT_FIXED_STEP_HZ;

const NOBODY: ReadonlySet<string> = new Set();

/** `around`: what of a game there is. */
export function createFigures(controllers: readonly AnimatorControllerLike[], sheets: readonly SpriteSheet[], around: Partial<AnimatorSystemHost> = {}): AnimatorSystem {
  return new AnimatorSystem(
    controllers,
    {
      hz: FIGURE_HZ,
      seed: 0,
      characterIds: () => [],
      transformOf: () => undefined,
      grounded: () => true,
      inactive: () => NOBODY,
      stepIndex: () => 0,
      rigOf: () => null,
      worldMatrix: () => false,
      // What is wrong with a sprite or an animator is told among the project's problems.
      warn: () => undefined,
      ...around,
    },
    spriteTimings(sheets),
  );
}
