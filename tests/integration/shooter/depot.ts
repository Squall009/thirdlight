/** What a player knows of the depot's guards, and how it fights them. */
import type { Doing, Player, Vec3 } from './player';

const RATE = 120;
export const GUARDS = ['Guard 1', 'Guard 2', 'Guard 3', 'Guard 4'] as const;

/** What a guard shows: how it stands, and what its hands do. */
export const shows = (p: Player, guard: string): readonly [stands: string, hands: string] => {
  const pose = p.rt.animatorPoses().get(p.named(guard));
  return [pose.state, pose.layers[0].state];
};
export const isDown = (p: Player, guard: string): boolean => shows(p, guard)[0] === 'Shut down';

/** Where a part of its body is now, as it stands or kneels. */
export const boneOf = (p: Player, guard: string, bone: 'chest' | 'head'): Vec3 => {
  const at = [0, 0, 0];
  if (p.rt.sockets.nodeWorld(p.named(guard), bone, at, [0, 0, 0, 1]) !== true) throw new Error(`${guard} shows no ${bone}`);
  return at as never;
};
/** Whether the player has a part of it before its eyes. */
export const inSight = (p: Player, guard: string, bone: 'chest' | 'head'): boolean => p.sees(boneOf(p, guard, bone), p.parts(p.named(guard)));

const far = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** Turns to the nearest guard in sight and fires bursts at it, the next one after it, until `enough`. */
export function* fights(p: Player, enough: () => boolean, seconds = 60): Doing {
  const until = p.frames.length + seconds * RATE;
  while (!enough()) {
    if (p.frames.length > until) throw new Error(`the guards ${GUARDS.filter((g) => !isDown(p, g)).join(', ')} stand after ${seconds} s`);
    if (Number(p.screen('weapon.rounds')) === 0) {
      yield* p.tap('reload');
      yield* p.wait(2.4);
      continue;
    }
    const [guard] = GUARDS.filter((g) => !isDown(p, g) && inSight(p, g, 'chest')).sort((a, b) => far(p.where(p.named(a)), p.at) - far(p.where(p.named(b)), p.at));
    if (guard === undefined) {
      yield* p.wait(0.05, ['aim']);
      continue;
    }
    for (let i = 0; i < 24; i += 1) {
      const [right, down] = p.off(boneOf(p, guard, 'chest'));
      const off = Math.hypot(right, down);
      const share = Math.min(0.6, 1.3 / Math.max(off, 1e-6));
      yield { turn: [right * share, down * share], held: off < 1.2 ? ['aim', 'fire'] : ['aim'] };
    }
  }
}
