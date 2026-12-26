/**
 * The climbing starter's yard as a script plays it: where the player goes and
 * what it presses, leg by leg, each until the character is where the leg
 * ends. It goes by where the character (and the lift) is, never by the time,
 * so it plays the same in a test and in the page.
 */

/** A leg: its name, what is pressed in its `n`th step with the character at `c`, and whether it is done. `w`: the lift's height and a way to move the character. */
const LEGS = String.raw`
  const to = (c, x, z) => {
    const [dx, dz] = [x - c.position.x, z - c.position.z];
    const far = Math.hypot(dx, dz);
    return far < 0.02 ? {} : { x: dx / Math.max(far, 0.3), z: dz / Math.max(far, 0.3), run: far > 1.5 };
  };
  const move = (c) => c.parkour?.move ?? null;
  const at = (c, x, z) => c.grounded && Math.hypot(c.velocity.x, c.velocity.z) < 0.01 && Math.hypot(x - c.position.x, z - c.position.z) < 0.1;
  const hangs = (c) => move(c) === 'hang';
  const tap = (n) => n % 40 < 6;
  // A push toward the wall counts once it is new: hands off the stick first.
  const pullUp = (x, z) => (c, n) => (n > 60 ? { x, z } : {});
  const LEGS = [
    ['over the fence', (c) => ({ z: -1, run: true, jump: c.position.z < 14.4 && c.position.z > 13 }), (c) => c.position.z < 11.6 && c.grounded],
    ['over the low wall', (c) => ({ z: -1, run: true, jump: c.position.z < 10.7 && c.position.z > 9.4 }), (c) => c.position.z < 7.4 && c.grounded],
    ['to the terrace', (c) => to(c, -9, 5.6), (c) => at(c, -9, 5.6)],
    ['up its wall to the edge', (c, n) => ({ z: -0.4, jump: n < 6 }), hangs],
    ['up onto the terrace', pullUp(0, -1), (c) => c.grounded],
    ['across the gap to an edge', (c) => ({ z: -1, run: true, jump: c.position.z < -1.5 }), hangs],
    ['up onto the landing', pullUp(0, -1), (c) => c.grounded],
    ['to the tower', (c) => to(c, -9, -8), (c) => at(c, -9, -8)],
    ['up to its sill', (c, n) => ({ z: -0.4, jump: n < 6 }), hangs],
    ['round it by the sill', (c, n) => ({ x: n > 40 ? 1 : 0 }), (c) => c.position.z < -14 && c.position.x < -7.6],
    ['down to the balcony', (c, n) => ({ letGo: n === 10 }), (c) => c.grounded],
    ['to the climbing wall', (c) => to(c, -0.8, -16.1), (c) => at(c, -0.8, -16.1)],
    ['up the wall to the roof', () => ({ x: 1 }), (c) => c.grounded && c.position.y > 9.5],
    ['to the edge of the roof', (c) => to(c, 3.2, -11.9), (c) => at(c, 3.2, -11.9)],
    ['across to the first ledge', (c) => ({ z: 1, run: true, jump: c.position.z > -10.1 }), hangs],
    ['along it', (c, n) => ({ x: n > 40 ? 1 : 0 }), (c) => c.position.x > 3.9],
    ['a leap to the second', (c, n) => ({ x: 1, jump: tap(n) }), (c, n) => n > 10 && hangs(c) && c.position.x > 5],
    ['along that', () => ({ x: 0.5 }), (c) => c.position.x > 6.8],
    ['a leap up to the top', (c, n) => ({ jump: n > 40 && tap(n) }), (c) => hangs(c) && c.position.y > 11],
    ['up onto the high wall', pullUp(0, 1), (c) => c.grounded && c.position.y > 13],
    ['along the top', (c) => to(c, 16.4, -6.6), (c) => at(c, 16.4, -6.6)],
    ['onto the lift', (c, n, w) => (w.lift > 12.3 ? to(c, 18.6, -6.6) : {}), (c, n, w) => at(c, 18.6, -6.6) && w.lift < 12],
    ['down with it', () => ({}), (c) => c.position.y < 3],
    ['off it', (c) => to(c, 18.6, -4.2), (c) => at(c, 18.6, -4.2)],
    ['up to its edge as it rises', (c, n, w) => ({ z: n < 60 ? -0.4 : 0, jump: n > 60 && w.rises && w.lift > 2.4 && w.lift < 3.2 && tap(n) }), hangs],
    ['up with it by the hands', () => ({}), (c, n, w) => w.lift > 12.3],
    ['up onto it', pullUp(0, -1), (c) => c.grounded],
    ['to the crate', (c, n, w) => { if (n === 1) w.place([9, 0.95, 15.2], 180); return {}; }, (c, n) => n > 20 && c.grounded],
    ['push it to the wall', () => ({ z: -1 }), (c) => c.position.z < 12.1],
    ['onto it', (c, n) => ({ z: -1, jump: n < 6 }), (c) => c.grounded && c.position.y > 1.9],
    ['a stop there', (c, n) => ({}), (c, n) => n > 60],
    ['up to the edge above', (c, n) => ({ z: -0.4, jump: n < 6 }), hangs],
    ['up onto the lookout', pullUp(0, -1), (c) => c.grounded && c.position.y > 5],
  ];
`;

/** What the legs are called, in their order. */
export const COURSE_LEGS: readonly string[] = [...LEGS.matchAll(/^ {4}\['([^']+)'/gm)].map((m) => m[1]!);

/** The script; it saves the leg it is at (`leg`; at last `the end`) and those it has done (`done`). */
export const COURSE_SCRIPT = `${LEGS}
export default {
  instantiate() { return { leg: 0, n: 0, jumped: false, lift: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    const c = ctx.physics.characterState();
    if (c === undefined) return;
    const lift = ctx.world.transform(ctx.world.find('Lift')).position[1];
    // Its top, and whether it goes up.
    const w = { lift: lift + 0.31, rises: lift > s.lift, place: (p, facing) => ctx.character.place(p, facing) };
    s.lift = lift;
    if (s.leg < LEGS.length && s.n > 0 && LEGS[s.leg][2](c, s.n, w)) {
      s.leg += 1;
      s.n = 0;
    }
    const press = s.leg < LEGS.length ? LEGS[s.leg][1](c, s.n, w) : {};
    s.n += 1;
    ctx.emit({ kind: 'character_move', x: press.x ?? 0, z: press.z ?? 0, ...(press.run === true ? { run: true } : {}) });
    const jump = press.jump === true;
    if (jump || s.jumped) ctx.emit({ kind: 'control_jump', value: jump ? (s.jumped ? 'held' : 'pressed') : 'released' });
    s.jumped = jump;
    if (press.letGo === true) ctx.character.letGo();
    ctx.save.set('leg', s.leg < LEGS.length ? LEGS[s.leg][0] : 'the end');
    ctx.save.set('done', LEGS.slice(0, s.leg).map(([name]) => name));
  },
};
`;
