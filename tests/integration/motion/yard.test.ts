/**
 * The motion starter's yard, made as a user makes the project and gone through
 * by a player that sees where it is and presses what a person would.
 *
 * Every move over the course has a clip that is made for it, the hands stay on
 * the edges they hold, and feet stand where they stand. People who are pushed
 * catch themselves with a recorded stagger and walk back, those who see
 * somebody come step aside, and nobody runs on the spot against the guard.
 * Who finds their way by themselves walks as a player would.
 * One key takes everybody from one way of moving to the other. What was
 * pressed plays the same in the simulation worker.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startHarness } from '../m22-worker/harness';
import { madeGame, type Any, type Game } from '../shooter/kit';
import { Player, type Doing, type Press, type Vec3 } from '../shooter/player';

const RATE = 120;
/** The most steps the way may take (it takes about 75 s of play). */
const LONGEST = 110 * RATE;
/** How high the edges are that are held on the way (m): the terrace, the landing and the tower's sill, then the ledges on the hall. */
const EDGES = [2.6, 3.9, 6.2, 2.7, 2.7, 4.4, 6.1, 6.1];
/** A wrist is so far under the edge its hand lies on (m). */
const UNDER = 0.055;

let game: Game;
beforeAll(async () => {
  game = await madeGame('starter-motion');
}, 120_000);
afterAll(() => game?.dispose());

/** The clip somebody shows, unless one fades into another. */
const shown = (p: Player, id: string): string | null => p.rt.animators.poseOf(id).clips.find((c: Any) => c.weight > 0.9)?.clip ?? null;
const joints = ({ rt, id }: { readonly rt: Any; readonly id: string }, ...names: string[]): Vec3[] =>
  names.map((node) => {
    const at: [number, number, number] = [0, 0, 0];
    if (rt.sockets.nodeWorld(id, node, at, [0, 0, 0, 1]) !== true) throw new Error(`no ${node}`);
    return at;
  });
const apart = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
/** The furthest any of some places is from where it was. */
const gone = (now: readonly Vec3[], from: readonly Vec3[]): number => Math.max(...now.map((at, i) => Math.hypot(...at.map((v, k) => v - from[i]![k]!))));

/** What is seen of the player while it goes about. */
class Watch {
  /** The clips it showed, by what its hands did (else: on foot, or in the air). */
  readonly clips: Record<string, Set<string>> = {};
  /** By hang: how high the hands were, and how far they got from where they took hold while it hung still. */
  readonly hangs: { height: number; slid: number; readonly from: readonly Vec3[] }[] = [];
  private held = 0;

  look(p: Player): void {
    const { parkour, grounded } = p.state;
    const does: string = parkour?.move ?? (grounded ? 'foot' : 'air');
    const clip = shown(p, p.id);
    if (clip !== null) (this.clips[does] ??= new Set()).add(clip);
    this.held = does === 'hang' && parkour.along === 0 ? this.held + 1 : 0;
    // From half a second on after it took hold.
    if (this.held < RATE / 2) return;
    const hands = joints(p, 'hand_L', 'hand_R');
    if (this.held === RATE / 2) this.hangs.push({ height: (hands[0]![1] + hands[1]![1]) / 2, slid: 0, from: hands });
    const hang = this.hangs.at(-1)!;
    hang.slid = Math.max(hang.slid, gone(hands, hang.from));
  }
}

const hangs = (p: Player): boolean => p.state.parkour?.move === 'hang';
const stands = (p: Player): boolean => p.state.grounded;
const between = (v: number, a: number, b: number): boolean => v > a && v < b;

/** The stick held a way over the ground, as the camera sees it. */
function toward(p: Player, x: number, z: number, held: readonly string[] = []): Press {
  const yaw = (p.eyes.yaw * Math.PI) / 180;
  return { walk: [x * Math.cos(yaw) - z * Math.sin(yaw), -x * Math.sin(yaw) - z * Math.cos(yaw)], held };
}
/** What is pressed (its first step: 0) until something is so. */
function* until(what: string, press: (n: number) => Press, done: () => boolean, seconds = 8): Doing {
  for (let n = 0; n === 0 || !done(); n += 1) {
    if (n > seconds * RATE) throw new Error(`not in ${seconds} s: ${what}`);
    yield press(n);
  }
}
/** A jump up the wall in front to the edge over it, and a moment there. */
function* upTo(p: Player, what: string): Doing {
  yield* until(what, (n) => toward(p, 0, -0.5, n < 6 ? ['jump'] : []), () => hangs(p));
  yield* p.wait(0.9);
}
/** Up onto what it hangs from: the stick counts once it is pushed anew. */
const pullUp = (p: Player): Doing => until('up onto it', () => toward(p, 0, -1), () => stands(p));

/** Over the climbing course, from its start to the roof. */
function* course(p: Player): Doing {
  yield* p.walk(-9, 17, { held: ['run'], near: 0.5 });
  // Over the fence and the low wall at a run, and up the terrace's wall.
  yield* until('over both', () => toward(p, 0, -1, between(p.at[2], 13, 14.5) || between(p.at[2], 9.4, 10.9) ? ['run', 'jump'] : ['run']), () => p.at[2] < 7.6 && stands(p));
  yield* p.walk(-9, 5.75);
  yield* upTo(p, 'to the terrace');
  yield* pullUp(p);
  // Across the gap to the edge of the landing.
  yield* until('across the gap', () => toward(p, 0, -1, p.at[2] < -1.5 ? ['run', 'jump'] : ['run']), () => hangs(p));
  yield* p.wait(0.9);
  yield* pullUp(p);
  // Round the tower by its sill, and down to the balcony.
  yield* p.walk(-9, -8);
  yield* upTo(p, 'to the sill');
  yield* until('round two corners', () => ({ walk: [1, 0] }), () => p.at[2] < -14 && p.at[0] < -7.4, 20);
  yield* p.tap('letGo');
  yield* until('down to the balcony', () => ({}), () => stands(p));
  // Up the climbing wall to the roof.
  yield* p.walk(-0.75, -16.1);
  yield* until('to the roof', () => toward(p, 1, 0), () => stands(p) && p.at[1] > 9.5);
}

/** Up the hall by its ledges: along them, a leap to the right, two up and one to the left. */
function* ledges(p: Player): Doing {
  yield* p.walk(2.2, -8.9);
  yield* upTo(p, 'to the first ledge');
  /** A leap to where the stick points; the button counts once the hands have closed. */
  const leap = function* (what: string, x: number, there: () => boolean): Doing {
    yield* until(what, (n) => ({ walk: [x, 0], held: n % 40 < 6 ? ['jump'] : [] }), () => hangs(p) && there());
    yield* p.wait(0.9);
  };
  yield* until('along the first', () => ({ walk: [1, 0] }), () => p.at[0] > 2.9);
  yield* leap('to the second', 1, () => p.at[0] > 4.4);
  yield* until('along the second', () => ({ walk: [1, 0] }), () => p.at[0] > 5.5);
  yield* leap('to the third', 0, () => p.at[1] > 3);
  yield* leap('to the fourth', 0, () => p.at[1] > 4.6);
  yield* until('to the end of the fourth', () => ({ walk: [-1, 0] }), () => p.at[0] < 5);
  yield* leap('to the fifth', -1, () => p.at[0] < 3.6);
}

/** What is seen of somebody while the player does something: how far they get from where they were, and the clips they show. */
interface Told {
  readonly far: number;
  readonly clips: readonly string[];
}
function* watching(p: Player, id: string, doing: Doing): Generator<Press, Told, void> {
  const from = p.where(id);
  const clips = new Set<string>();
  let far = 0;
  for (const press of doing) {
    yield press;
    far = Math.max(far, apart(p.where(id), from));
    const clip = shown(p, id);
    if (clip !== null) clips.add(clip);
  }
  return { far, clips: [...clips] };
}

/** Among the people of the yard; what is seen of them goes into `told`. */
function* people(p: Player, told: Record<string, Any>): Doing {
  const near = (name: string, x: number, z: number): string =>
    game.objects.filter((e) => e.name === name && e.components.patrol === undefined).sort((a, b) => apart(p.where(a.id), [x, 0, z]) - apart(p.where(b.id), [x, 0, z]))[0]!.id;
  // Somebody who stands alone is shoved, and comes back.
  const alone = near('Somebody', 3.2, 2.4);
  const home = p.where(alone);
  yield* p.walk(4.2, 2.4);
  yield* p.walk(4.05, 2.4, { near: 0.05 });
  told.shoved = yield* watching(p, alone, (function* (): Doing {
    yield* p.tap('shove');
    yield* p.wait(6);
  })());
  told.back = apart(p.where(alone), home);
  // One who sees the player come makes room.
  yield* p.walk(2.8, 9);
  told.room = yield* watching(p, near('Somebody who steps aside', 2.8, 6), p.walk(2.8, 3.4));
  // The guard does not: the player runs into them, and stops there.
  const guard = near('Guard', 1.4, -8.6);
  yield* p.walk(1.4, -6.4);
  const against = function* (seconds: number): Doing {
    for (let n = 0; n < seconds * RATE; n += 1) yield toward(p, 0, -1, ['run']);
  };
  told.guard = yield* watching(p, guard, against(1.5));
  told.against = (yield* watching(p, p.id, against(0.5))).clips;
  // The other way of moving, and back.
  const ways = (): unknown[] => [p.screen('moving'), ...[p.id, guard].map((id) => p.rt.animators.poseOf(id).state)];
  told.ways = [ways()];
  for (let i = 0; i < 2; i += 1) {
    yield* p.tap('switch');
    yield* p.wait(0.5);
    told.ways.push(ways());
  }
}

describe('the motion starter\'s yard', () => {
  it('is gone through with a clip for every move, hands that keep hold and people who catch themselves, the same in the page and in the worker', async () => {
    const told: Record<string, Any> = {};
    const player = new Player(game, function* (p) {
      yield* p.wait(0.5);
      yield* course(p);
      told.roof = p.at[1];
      yield* p.wait(3);
      const feet = joints(p, 'toe_L', 'toe_R');
      yield* p.wait(2);
      told.slid = gone(joints(p, 'toe_L', 'toe_R'), feet);
      // Down from the roof, the short way.
      yield* people(p, told);
      yield* ledges(p);
    });
    const watch = new Watch();
    const page = await startHarness('single', { ...game.config, digestSteps: true, input: player });
    let now = 10;
    while (!player.done) {
      if (player.frames.length > LONGEST) throw new Error(`not through after ${LONGEST / RATE} s, at ${player.at.join(', ')}`);
      await page.tick((now += 1 / RATE));
      player.rt = page.rt;
      if (player.failed !== null) throw player.failed;
      watch.look(player);
    }
    const diagnostics = page.rt.getDiagnostics();
    const digests = [...page.digests];
    await page.dispose();
    expect(diagnostics.ok ? diagnostics.diagnostics.errors : [diagnostics]).toEqual([]);

    // Each move has the clips made for it; a fall that lasts goes round.
    const made: Record<string, readonly string[]> = { vault: ['Vault'], jumpUp: ['Jump up'], hang: ['Hang', 'Catch', 'Settle', 'Shimmy left', 'Shimmy right'], climbUp: ['Pull up'], corner: ['Corner right'], wall: ['Wall up'], leap: ['Leap right', 'Leap up', 'Leap left'], air: ['Run and jump', 'Airborne'], foot: ['Stand', 'Walk', 'Run'] };
    for (const [move, clips] of Object.entries(made)) expect([...(watch.clips[move] ?? [])], move).toEqual(expect.arrayContaining([...clips]));
    // The hands lie on the edges, and stay there.
    expect(watch.hangs.map((h) => h.height)).toEqual(EDGES.map((y) => expect.closeTo(y - UNDER, 1.7)));
    for (const { height, slid } of watch.hangs) expect(slid, `at ${height} m`).toBeLessThan(0.005);
    expect(told.roof).toBeGreaterThan(9.5);
    expect(told.slid).toBeLessThan(0.005);

    // Pushed, and back by their own steps to where they belong; nobody pushes who steps aside.
    expect(told.shoved.far).toBeGreaterThan(0.4);
    expect(told.shoved.clips.some((c: string) => c.startsWith('Pushed'))).toBe(true);
    expect(told.back).toBeLessThan(0.02);
    expect(told.room.far).toBeGreaterThan(0.5);
    expect(told.room.clips.some((c: string) => c.startsWith('Side') || c.startsWith('Quick side'))).toBe(true);
    expect(told.room.clips.filter((c: string) => c.startsWith('Pushed'))).toEqual([]);
    expect(told.guard).toEqual({ far: 0, clips: ['Stand'] });
    expect(told.against.filter((c: string) => c.startsWith('Run'))).toEqual([]);
    expect(told.ways).toEqual([['Motion matching', 'Matched', 'Matched'], ['A state for each move', 'On foot', 'On foot'], ['Motion matching', 'Matched', 'Matched']]);

    // What was pressed, played by the simulation in its worker.
    const worker = await startHarness('worker', { ...game.config, digestSteps: true, replay: player.frames });
    now = 10;
    while (worker.digests.length < digests.length) await worker.tick((now += 1 / RATE));
    const same = worker.digests.slice(0, digests.length);
    await worker.dispose();
    expect(same.findIndex((x, i) => x !== digests[i])).toBe(-1);
  }, 400_000);

  it('has somebody who finds their way by themselves set off, turn and stop with feet that stand', async () => {
    // One of those on their way walks by themselves, and waits at each of three places. The others would be in the way.
    const { snapshot } = game.config;
    const { id, ...one } = game.objects.find((e) => e.components.patrol !== undefined)!;
    const { faceMovement: _turns, ...own } = one.components;
    const patrol = { mode: 'waypoints', waypoints: [[0, 0, -4], [3, 0, -4], [0, 0, 0]], loop: true, speed: 1.5, wait: 2 };
    const entities = [...game.objects.filter((e) => e.components.patrol === undefined), { ...one, id, components: { ...own, walker: {}, patrol } }];
    const page = await startHarness('single', { ...game.config, snapshot: { ...snapshot, scene: { ...snapshot.scene, entities } } });
    const seen = (): { at: Vec3; hips: Vec3; toes: Vec3[] } => {
      const [hips, ...toes] = joints({ rt: page.rt, id }, 'hips', 'toe_L', 'toe_R');
      return { at: [...page.rt.sim.curr.get(id).position] as unknown as Vec3, hips: hips!, toes };
    };
    let now = 10;
    await page.tick(now);
    let last = seen();
    /** m: how far the foot that moves less went while they walked, and how far they walked. */
    let [slid, went] = [0, 0];
    /** By stop: how far their hips were from their place once they had stood for a second and a half. */
    const stops: number[] = [];
    let stood = 0;
    for (let n = 0; n < 17 * RATE; n += 1) {
      await page.tick((now += 1 / RATE));
      const is = seen();
      const far = apart(is.at, last.at);
      if (far > 0) {
        went += far;
        slid += Math.min(...is.toes.map((toe, i) => apart(toe, last.toes[i]!)));
      }
      stood = far > 0 ? 0 : stood + 1;
      if (stood === 1.5 * RATE) stops.push(apart(is.hips, is.at));
      last = is;
    }
    await page.dispose();
    expect(went).toBeGreaterThan(10);
    // Only watched, and not told where they want to go, the matching has them slide nearly twice as far.
    expect(slid / went).toBeLessThan(0.033);
    expect(stops).toEqual([expect.closeTo(0, 1.7), expect.closeTo(0, 1.7), expect.closeTo(0, 1.7)]);
  }, 200_000);
});
