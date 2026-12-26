/**
 * Fighting from behind things. Stand or crouch close to a wall, a crate or a
 * barrier: while the player holds the aim, the view goes over it or leans
 * round it, whichever is free, and goes back into cover when the aim is let
 * go. Nothing in the level needs to be marked: it is looked for with rays,
 * and what is no wider than the player hides nobody.
 *
 * Switch this object off and the aim stays where the player is; the lean
 * keys go on working.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { add, sides, unit, type Vec3 } from '@lib/combat';

export const properties = {
  player: property.entityRef(null, { tooltip: 'Who takes cover.' }),
  eyes: property.entityRef(null, { tooltip: 'The camera at the player’s eyes.' }),
  near: property.number(1.3, { min: 0.3, max: 5, tooltip: 'Metres: only what is this close ahead is cover.' }),
  aside: property.number(0.5, { min: 0.1, max: 2, tooltip: 'Metres a lean moves the eyes, as the camera’s Lean distance.' }),
  standing: property.number(1.7, { min: 0.3, max: 5, tooltip: 'How high the eyes are standing.' }),
};

type Way = 'over' | 'left' | 'right';
interface State {
  /** Out of cover now, and the stance to go back to. */
  out: Way | null;
  low: 'crouch' | 'prone' | null;
}
/** What the shot must be clear for, past the cover. */
const CLEAR = 2.2;
/** How far the cover must go on to the side that stays behind it. */
const WIDE = 0.5;
/** How low the eyes are in each stance. */
const EYES = { stand: 0, crouch: 1.1, prone: 0.5 } as const;
/** What the screen says while there is a way out: aim and you are there. */
const HINTS: Readonly<Record<Way, string>> = { over: '▲ over it', left: '◀ round it', right: 'round it ▶' };

export default {
  instantiate: (): State => ({ out: null, low: null }),
  step(s: State, ctx: BehaviorContext): void {
    const p = ctx.properties as Record<string, any>;
    const me = ctx.physics.characterState(p.player);
    if (me === undefined) return;
    const aiming = ctx.input.held('aim') && !(ctx.input.held('run') && me.stance === 'stand');
    if (!me.enabled) {
      // Down: it does not come back into this cover.
      s.low = null;
      if (s.out !== null) back(s, ctx, p);
    } else if (s.out !== null) {
      if (!aiming) back(s, ctx, p);
    } else if (me.grounded) {
      const way = opening(ctx, p, me.stance);
      ctx.ui.set('cover.hint', way === null || aiming ? '' : `${ctx.input.glyphLabel('aim')}: ${HINTS[way]}`);
      if (way !== null && aiming) go(s, ctx, p, way, me.stance);
    }
  },
};

/** Out of cover: up, or to a side. */
function go(s: State, ctx: BehaviorContext, p: Record<string, any>, way: Way, stance: 'stand' | 'crouch' | 'prone'): void {
  s.out = way;
  if (way === 'over') {
    s.low = stance === 'stand' ? null : stance;
    ctx.character.setStance('stand', p.player);
  } else ctx.camera.set(p.eyes, { lean: way === 'left' ? -1 : 1 });
}

/** And back: the lean belongs to the keys again. */
function back(s: State, ctx: BehaviorContext, p: Record<string, any>): void {
  if (s.out === 'over') {
    if (s.low !== null) ctx.character.setStance(s.low, p.player);
  } else ctx.camera.set(p.eyes, { lean: null });
  s.out = null;
  s.low = null;
}

/** Where a shot straight ahead would be free, when it is not from here; null: it is, or nothing helps. */
function opening(ctx: BehaviorContext, p: Record<string, any>, stance: 'stand' | 'crouch' | 'prone'): Way | null {
  const past = { exclude: [p.player] };
  const { origin, direction } = ctx.camera.screenToRay(0.5, 0.5);
  const free = (at: Vec3, way: Vec3, far: number): boolean => ctx.physics.raycast(at, way, far, past) === null;
  // Cover stands upright: how far the view looks up or down does not matter for how near it is.
  const flat = unit([direction[0], Math.max(-0.35, Math.min(0.35, direction[1])), direction[2]]);
  if (free(origin, flat, p.near)) return null;
  const { right } = sides(flat);
  const goesOn = (k: number): boolean => !free(add(origin, right, WIDE * k), flat, p.near + 0.2);
  if (stance !== 'stand') {
    const rise = p.standing - EYES[stance];
    const above = add(origin, [0, 1, 0], rise);
    if ((goesOn(1) || goesOn(-1)) && free(origin, [0, 1, 0], rise + 0.1) && free(above, flat, p.near + CLEAR)) return 'over';
  }
  for (const [way, k] of [['right', 1], ['left', -1]] as const) {
    const to: Vec3 = [right[0] * k, right[1] * k, right[2] * k];
    if (goesOn(-k) && free(origin, to, p.aside + 0.15) && free(add(origin, to, p.aside), flat, p.near + CLEAR)) return way;
  }
  return null;
}
