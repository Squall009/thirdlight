/**
 * Somebody who helps: they go to where there is trouble, put themselves
 * before whoever makes it, push back when it goes on, and return to their
 * post when it is quiet.
 *
 *   helps → warns → goes …
 */
import { LINES, TELL, far, over as above, playersOf, way, type Vec3 } from '@lib/town';

import { faces, gesture, gestures, goes, holds, looks, says, steadies, stops } from './body';
import { goesOn, walks } from './day';
import { begins, lasts, over, toDay, type Doing, type Person } from './state';

/** Metres within which a call reaches them. */
const REACH = 45;
/** They stay so near to whoever made trouble, and follow them no further than this from where it was. */
const NEAR = 1.7;
const FOLLOWS = 12;
/** m/s: how fast who is pushed back goes off. */
const PUSH = 5;

/** There is trouble at a point. */
export function calls(g: Person, at: Vec3, whose: string): void {
  const { s, ctx } = g;
  if (s.doing === 'inside' || s.doing === 'enters' || s.doing === 'leaves' || far(g.at, at) > REACH) return;
  // It goes on while they stand there.
  if (s.doing === 'warns') s.pushes = true;
  if (s.doing === 'warns' || s.doing === 'helps') return;
  s.trouble = at;
  s.whose = playersOf(ctx).includes(whose) ? whose : '';
  toDay(g, TELL.away);
  steadies(g);
  ctx.walker.avoid(g.me, []);
  looks(g, above(at, 1), 2);
  begins(g, 'helps', 25);
}

const culprit = ({ s, ctx }: Person): Vec3 | null => {
  const at = s.whose === '' ? undefined : ctx.world.worldTransform(s.whose)?.position;
  return at === undefined || far(at, s.trouble) > FOLLOWS ? null : at;
};

/** To who made it, or to where it was. */
function helps(g: Person): void {
  const { s, p, at } = g;
  const who = culprit(g);
  const to = who ?? s.trouble;
  if (far(at, to) > (who === null ? 2.5 : NEAR) && !over(g)) return goes(g, to, p.runs, who === null ? 2 : NEAR - 0.3);
  stops(g);
  says(g, who === null ? LINES.guard.looks : LINES.guard.comes);
  s.pushes = false;
  begins(g, 'warns', who === null ? 4 : 7);
}

/** Eye to eye with them, until they have understood. */
function warns(g: Person): void {
  const { s, ctx, at, p } = g;
  const who = culprit(g);
  if (who === null) {
    holds(g, 'Waits');
  } else {
    looks(g, s.whose, 1);
    if (far(at, who) > NEAR + 0.5) goes(g, who, p.walks * 1.2, NEAR - 0.2);
    faces(g, who);
    if (s.pushes) pushes(g, who);
    else if (gesture(g) === 'Nothing' && lasts(g) > 2.5 && ctx.random.chance(0.03)) {
      gestures(g, 'Complains');
      says(g, LINES.guard.warns);
    }
  }
  if (!over(g)) return;
  says(g, LINES.guard.goes);
  faces(g, null);
  if (s.place !== null) walks(g);
  else goesOn(g);
}

function pushes(g: Person, who: Vec3): void {
  const { s, ctx, at } = g;
  if (far(at, who) > NEAR + 0.4) return;
  s.pushes = false;
  gestures(g, 'Shoves', 0.06);
  says(g, LINES.guard.pushes);
  const line = way(at, who);
  ctx.character.impulse([line[0] * PUSH, 0.6, line[2] * PUSH], s.whose);
  begins(g, 'warns', 7);
}

export const HELPS: Readonly<Partial<Record<Doing, (g: Person) => void>>> = { helps, warns };
