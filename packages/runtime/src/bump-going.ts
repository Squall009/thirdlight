/**
 * How somebody who can be bumped into goes about, as the clips of their
 * animators are chosen by it. While their own way takes them along they are
 * only watched. What a push does with them, how far they step aside and where
 * their way back ends is known ahead: they are led.
 */
import { AT_REST, CATCHES_ITSELF, type BumpBody } from './bump-body';
import { REELS } from './character-moves';
import { ON_FOOT, type Going } from './motion-path';
import { EASE } from './way-back';

/** s: they have turned to face another way after so long, as they are drawn (`Sway`). */
const TURNS_IN = 1 / 3;
/** rad: nearer than this they face it. */
const TURNED = 0.02;

/** How it goes about after a step of `dt` seconds. */
export function goingOf(b: BumpBody, dt: number): Going {
  const { ride, sway, told } = b;
  const seen = { does: told.grounded ? ON_FOOT : { ...ON_FOOT, grounded: false, vy: told.velocityY }, carry: [ride.x * dt, ride.y * dt, ride.z * dt] as const, turned: sway.faces };
  const turn = b.face - sway.faces;
  if (b.wentX === 0 && b.wentZ === 0 && Math.abs(turn) < TURNED) return { ...seen, steering: null };
  const pushed = Math.hypot(b.leftX, b.leftZ);
  const [x, z] = pushed > 0 ? [b.ownX + b.leftX, b.ownZ + b.leftZ] : [b.ownX + b.wentX, b.ownZ + b.wentZ];
  const steering = { vx: x, vz: z, toX: b.ownX, toZ: b.ownZ, acceleration: EASE, deceleration: EASE, turn: Math.abs(turn) < TURNED ? null : turn, turnSpeed: Math.abs(turn) / TURNS_IN };
  if (pushed > 0) return { ...seen, steering: { ...steering, deceleration: CATCHES_ITSELF, pushed: pushed > REELS } };
  const speed = Math.hypot(x, z);
  // Aside they go as fast as they have to, and stop when there is room.
  if (told.room > 0) return { ...seen, steering: { ...steering, toX: x, toZ: z, deceleration: Math.max(EASE, (speed * speed) / told.room), stopsIn: told.room } };
  if (!b.returning) return { ...seen, steering };
  // Back to where they belong, the way they walk already.
  const [wayX, wayZ] = speed > AT_REST ? [x / speed, z / speed] : [-b.offX / b.away, -b.offZ / b.away];
  return { ...seen, steering: { ...steering, toX: wayX * b.settings.returnSpeed, toZ: wayZ * b.settings.returnSpeed, stopsIn: b.away } };
}
