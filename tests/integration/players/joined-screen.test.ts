/**
 * A screen that is one picture while its players are together and one each while they are apart: one camera follows the
 * middle of them, backs away to keep both in it and hands over to each player's own, which it takes over from again
 * when they meet.
 */
import { describe, expect, it } from 'vitest';

import { worldToScreen, type CameraViewInfo } from '@thirdlight/runtime';

import { box, FRIEND, HZ, join, level, play, STAND_Y, stick, T, type Any, type Happens, type Level } from './kit';

const chase = (more: Any = {}): Any => ({ id: 'chase', components: { transform: T([0, 0, 0]), virtualCamera: { rig: 'follow', target: 'hero-1', distance: 5, pitch: 20, yawAction: 'turn', rotateSpeed: 90, collision: false, blend: 'cut', ...more } } });
const DYNAMIC = { max: 4, character: 'friend', start: 2, screen: { mode: 'dynamic' } };
/** The two characters `apart` metres apart (the second one to the right), and the camera. */
const two = (apart: number, more: readonly Any[] = [chase()]): Any[] => level(more).map((e) => (e.id === 'hero-2' ? { ...e, components: { ...e.components, transform: T([apart, STAND_Y, 0]) } } : e));
const game = (apart: number, more: Partial<Level> = {}): Level => ({ entities: two(apart), players: DYNAMIC, ...more });

interface Shown {
  /** How far the screen is split, and the way from the first part to the second (degrees). */
  readonly open: number;
  readonly turn: number;
  readonly main: CameraViewInfo;
  readonly second: CameraViewInfo;
}

/** What the screen shows after each step. */
function screen(): { readonly at: Shown[]; readonly look: (h: Any, step: number) => void } {
  const at: Shown[] = [];
  return {
    at,
    look: (h, step) => {
      // (A page beside a worker reads by its own clock.)
      const lens = h.rt.readCameraViewAt?.(1, [0, 0, 0], [0, 0, 0, 1]) ?? h.rt.readCameraView([0, 0, 0], [0, 0, 0, 1]);
      if (lens === null || h.rt.cameraView() === null) return;
      const second = h.rt.players.views()[1]?.id;
      at[step] = { open: lens.open, turn: Math.round((lens.turn * 180) / Math.PI), main: h.rt.cameraView(), second: second === undefined ? null : h.rt.cameraView(second) } as Shown;
    },
  };
}
const walk = (x: number, y = 0): Any => ({ move: stick(x, y) });
const yaw = (v: CameraViewInfo): number => (2 * Math.atan2(v.rotation[1]!, v.rotation[3]!) * 180) / Math.PI;
const near = (a: readonly number[], b: readonly number[], digits = 4): void => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, digits));

describe('a screen that joins and splits', () => {
  it('is one picture of both while they are together, backs away as they part, and splits into each one’s own', async () => {
    const s = screen();
    // The second walks away to the right for four seconds, then back.
    const at = (n: number): Happens => (n >= 60 && n < 540 ? { others: { 2: walk(1) } } : n >= 700 && n < 1180 ? { others: { 2: walk(-1) } } : {});
    const run = await play('single', game(2), 1300, at, s.look);
    expect(run.errors).toEqual([]);
    const start = s.at[50]!;
    expect(start.open).toBe(0);
    // Behind the middle of the two, at the camera's own distance.
    near(start.main.position, [1, start.main.position[1]!, 5 * Math.cos((20 * Math.PI) / 180)], 2);
    expect(start.second.position).toEqual(start.main.position);
    // It is the picture of both of them.
    expect([start.main.target, start.main.beside, start.second.beside]).toEqual(['hero-1', ['hero-2'], undefined]);
    const parted = s.at.findIndex((v) => v !== undefined && v.open > 0);
    expect(parted).toBeGreaterThan(100);
    // It stood half as far off again by then, and both saw the same until then.
    const last = s.at[parted - 1]!;
    expect(last.main.position[2]).toBeGreaterThan(start.main.position[2]! * 1.4);
    expect(last.main.position[2]).toBeLessThanOrEqual(start.main.position[2]! * 1.5 + 1e-6);
    expect(last.second.position).toEqual(last.main.position);
    // Then each has their own, in 0.6 s, without a jump on the way.
    expect(s.at[parted + 0.6 * HZ - 2]!.open).toBeLessThan(1);
    expect(s.at[parted + 0.6 * HZ + 1]!.open).toBe(1);
    const own = s.at[620]!;
    expect(own.open).toBe(1);
    near(own.main.position, [0, start.main.position[1]!, start.main.position[2]!], 2);
    expect(own.second.position[0]! - own.main.position[0]!).toBeGreaterThan(9);
    expect(own.second.position[2]).toBeCloseTo(own.main.position[2]!, 2);
    expect([own.main.beside, own.second.target]).toEqual([undefined, 'hero-2']);
    // The second is on the right, so is their part.
    expect(own.turn).toBe(0);
    // And together again when they meet.
    const met = s.at.findIndex((v, n) => n > 700 && v.open === 0);
    expect(met).toBeGreaterThan(800);
    expect(s.at[1290]!.second.position).toEqual(s.at[1290]!.main.position);
    for (let n = 60; n < 1290; n += 1) {
      for (const k of ['main', 'second'] as const) {
        const [a, b] = [s.at[n]![k].position, s.at[n + 1]![k].position];
        expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), `${k} at ${n}`).toBeLessThan(0.3);
      }
    }
  }, 60_000);

  it('is turned by everybody while it is one, then each by their own player, and joins to the middle of how they look', async () => {
    const s = screen();
    // The second turns the one picture; they part; each turns theirs the other way; they meet again.
    const at = (n: number): Happens => {
      if (n >= 60 && n < 120) return { others: { 2: { turn: stick(1) } } };
      if (n >= 200 && n < 210) return { others: { 2: { bigStep: { v: 1, p: n === 200 ? 'pressed' : 'none' } } } };
      if (n >= 300 && n < 360) return { own: { turn: stick(1) }, others: { 2: { turn: stick(-1) } } };
      if (n === 420) return { others: { 2: { smallStep: { v: 1, p: 'pressed' } } } };
      return {};
    };
    const steps = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent') return;
          const them = ctx.players.get(2);
          if (them.input.pressed('bigStep')) ctx.character.place([14, ${STAND_Y}, 0], 0, them.entityId);
          if (them.input.pressed('smallStep')) ctx.character.place([2, ${STAND_Y}, 0], 0, them.entityId);
        },
      };`;
    const entities = [...two(2), { id: 'world', components: { transform: T([0, -9, 0]), behavior: { behaviorId: 'steps', values: {} } } }];
    const run = await play('single', game(2, { entities, scripts: { steps } }), 600, at, s.look);
    expect(run.errors).toEqual([]);
    const one = s.at[150]!;
    expect(one.open).toBe(0);
    // Half a second at 90 degrees a second, by the second player, for both.
    expect(yaw(one.main)).toBeCloseTo(-45, 0);
    expect(one.second.rotation).toEqual(one.main.rotation);
    // Put far away, the second is not in the picture on the way there: the screen is split at once.
    const torn = s.at.findIndex((v) => v !== undefined && v.open > 0);
    expect(s.at[torn]!.open).toBe(1);
    expect(s.at[torn]!.main.position[0]).toBeLessThan(5);
    expect(s.at[torn]!.second.position[0]).toBeGreaterThan(9);
    // Each starts as the one picture was turned, and turns alone.
    const alone = s.at[400]!;
    expect(yaw(s.at[290]!.main)).toBeCloseTo(-45, 0);
    expect(yaw(alone.main)).toBeCloseTo(-90, 0);
    expect(yaw(alone.second)).toBeCloseTo(0, 0);
    // The one picture they come to looks between the two.
    const met = s.at[590]!;
    expect(met.open).toBe(0);
    expect(yaw(met.main)).toBeCloseTo(-45, 0);
  }, 60_000);

  it('splits for somebody a wall hides from the camera, and for who looks through another one', async () => {
    // The second walks along the far side of a wall, near enough for one picture, and comes back.
    const wall = box('wall-1', [2, 1.5, -4.5], [0.25, 1.5, 3.5]);
    const at = (n: number): Happens => (n >= 60 && n < 240 ? { others: { 2: walk(0, 1) } } : n >= 420 && n < 600 ? { others: { 2: walk(0, -1) } } : {});
    const behind = { collision: true, occlusion: 'pullIn' };
    for (const [more, open] of [[[], [0, 0, 0]], [[wall], [0, 1, 0]]] as const) {
      const s = screen();
      const run = await play('single', game(4, { entities: two(4, [chase(behind), ...more]) }), 720, at, s.look);
      expect(run.errors).toEqual([]);
      expect([50, 400, 710].map((n) => s.at[n]!.open)).toEqual(open);
      // The camera never came nearer to them for it: it stood where it was until each had their own.
      const parted = s.at.findIndex((v) => v !== undefined && v.open > 0);
      if (parted > 0) for (let n = 60; n < parted + 0.6 * HZ; n += 1) expect(Math.hypot(...s.at[n]!.main.position.map((v, k) => v - s.at[n - 1]!.main.position[k]!)), `at ${n}`).toBeLessThan(0.2);
    }

    const own = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent' || ctx.players.of(ctx.entityId)?.slot !== 2) return;
          if (ctx.stepIndex === 100) ctx.camera.activate('tower-cam');
          if (ctx.stepIndex === 300) ctx.camera.deactivate('tower-cam');
        },
      };`;
    const tower = { id: 'tower-cam', components: { transform: T([0, 8, 20]), virtualCamera: { rig: 'fixed', priority: 5, enabled: false, blendTime: 0.2 } } };
    const entities = two(2, [chase(), tower]).map((e) => (e.id.startsWith('hero') ? { ...e, components: { ...e.components, behavior: { behaviorId: 'own', values: {} } } } : e));
    const t = screen();
    const other = await play('single', game(2, { entities, scripts: { own } }), 460, () => ({}), t.look);
    expect(other.errors).toEqual([]);
    expect([90, 250, 450].map((n) => t.at[n]!.open)).toEqual([0, 1, 0]);
    expect([t.at[250]!.main.live, t.at[250]!.second.live]).toEqual(['chase', 'tower-cam']);
    near(t.at[250]!.second.position, [0, 8, 20]);
  }, 60_000);

  it('decides anew at a cut for everybody: a cutscene is one picture at once, and what a wall hides splits as it comes back', async () => {
    const wall = box('wall-1', [2, 1.5, -4.5], [0.25, 1.5, 3.5]);
    const scene = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent') return;
          if (ctx.stepIndex === 420) ctx.camera.activate('scene-cam');
          if (ctx.stepIndex === 480) ctx.camera.deactivate('scene-cam');
        },
      };`;
    const cam = { id: 'scene-cam', components: { transform: T([0, 8, 20]), virtualCamera: { rig: 'fixed', priority: 5, enabled: false, blend: 'cut' } } };
    const entities = [...two(4, [chase({ collision: true, occlusion: 'pullIn' }), wall, cam]), { id: 'world', components: { transform: T([0, -9, 0]), behavior: { behaviorId: 'scene', values: {} } } }];
    const s = screen();
    const run = await play('single', game(4, { entities, scripts: { scene } }), 560, (n) => (n >= 60 && n < 240 ? { others: { 2: walk(0, 1) } } : {}), s.look);
    expect(run.errors).toEqual([]);
    const cuts = s.at.flatMap((v, n) => (v !== undefined && s.at[n - 1] !== undefined && s.at[n - 1]!.main.live !== v.main.live ? [n] : []));
    expect(cuts).toHaveLength(2);
    const [begins, ends] = cuts as [number, number];
    expect([begins - 1, begins, ends - 1, ends].map((n) => [s.at[n]!.main.live, s.at[n]!.open])).toEqual([['chase', 1], ['scene-cam', 0], ['scene-cam', 0], ['chase', 1]]);
    expect(s.at[begins]!.second.position).toEqual([0, 8, 20]);
  }, 60_000);

  it('begins a restarted run as the first one, however it was split', async () => {
    const again = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) { if (ctx.phase === 'intent' && ctx.stepIndex === 400) ctx.lifecycle.restart(); },
      };`;
    // So far apart one picture still holds them, and a split one does not join yet.
    const entities = [...two(8.3), { id: 'world', components: { transform: T([0, -9, 0]), behavior: { behaviorId: 'again', values: {} } } }];
    const s = screen();
    const run = await play('single', game(8.3, { entities, scripts: { again } }), 480, (n) => (n >= 60 && n < 300 ? { others: { 2: walk(1, 1) } } : {}), s.look);
    expect(run.errors).toEqual([]);
    expect([s.at[50]!.open, s.at[390]!.open]).toEqual([0, 1]);
    expect(s.at[390]!.turn).not.toBe(s.at[50]!.turn);
    const { open, turn, main, second } = s.at[450]!;
    expect({ open, turn }).toEqual({ open: s.at[50]!.open, turn: s.at[50]!.turn });
    near(main.position, s.at[50]!.main.position);
    near(second.position, s.at[50]!.second.position);
  }, 60_000);

  it('keeps both in the picture on a narrow page too, through a lens as wide as they need; the game is the same', async () => {
    const on = async (width: number, height: number): Promise<{ readonly digests: readonly string[]; readonly apart: number[]; readonly fov: number[]; readonly parts: number }> => {
      const [apart, fov] = [[] as number[], [] as number[]];
      let parts = Infinity;
      const run = await play('single', game(2), 420, (n) => (n >= 60 ? { others: { 2: walk(1) } } : {}), (h, step) => {
        const rt = h.rt as Any;
        for (const v of rt.players.views()) rt.setCameraViewport(width, height, v.id);
        const [position, rotation] = [[0, 0, 0], [0, 0, 0, 1]];
        const lens = rt.readCameraView(position, rotation);
        if (rt.cameraView() === null || step < 5) return;
        if (lens.open > 0) parts = Math.min(parts, step);
        if (step > parts) return;
        const drawn = { position, rotation, ...lens, across: 0 } as Parameters<typeof worldToScreen>[0];
        // How far out each stands, as a share of the way from the middle to the side.
        apart.push(Math.max(...['hero-1', 'hero-2'].map((id) => Math.abs(worldToScreen(drawn, width / height, ...(rt.curr.get(id).position as [number, number, number])).x * 2 - 1))));
        fov.push(lens.fovY);
      });
      expect(run.errors).toEqual([]);
      return { digests: run.digests, apart, fov, parts };
    };
    const [wide, narrow, tall] = [await on(1280, 720), await on(820, 1180), await on(400, 800)];
    for (const page of [narrow, tall]) {
      expect(page.parts).toBe(wide.parts);
      expect(page.digests).toEqual(wide.digests);
      expect(Math.max(...page.apart)).toBeLessThan(0.9);
      // It opens as they part and no further than that takes, without a jump.
      expect(page.fov[0]).toBeCloseTo(wide.fov[0]!, 6);
      expect(page.fov.at(-1)).toBeGreaterThan(wide.fov.at(-1)! + 10);
      for (let n = 1; n < page.fov.length; n += 1) expect(Math.abs(page.fov[n]! - page.fov[n - 1]!)).toBeLessThan(0.5);
    }
    expect(new Set(wide.fov.map((v) => v.toFixed(6))).size).toBe(1);
  }, 60_000);

  it('turns the line with the way from the first player to the second, as far as the project lets it', async () => {
    const s = screen();
    // The second stands to the right, walks far ahead of the first, and then is to the left.
    const at = (n: number): Happens => (n >= 60 && n < 1100 ? { others: { 2: walk(-1, 1) } } : {});
    const run = await play('single', game(14), 1100, at, s.look);
    expect(run.errors).toEqual([]);
    expect(s.at[50]!.open).toBe(1);
    expect(s.at[50]!.turn).toBe(0);
    const turns = s.at.filter((v) => v !== undefined).map((v) => v.turn);
    for (let n = 1; n < turns.length; n += 1) expect(Math.abs(turns[n]! - turns[n - 1]!)).toBeLessThan(5);
    expect(turns.at(-1)).toBeGreaterThan(40);
    // It lies as the project lays it for two where it says so.
    for (const [screenOf, turn] of [[{ lineTurns: false }, 0], [{ lineTurns: false, two: 'stacked' }, -90]] as const) {
      const f = screen();
      await play('single', game(14, { players: { ...DYNAMIC, screen: { mode: 'dynamic', ...screenOf } } }), 300, at, f.look);
      expect(new Set(f.at.filter((v) => v !== undefined).map((v) => v.turn))).toEqual(new Set([turn]));
    }
  }, 60_000);

  it('is the first player’s own on the whole screen while they are alone, and takes in who comes', async () => {
    const at = (n: number): Happens => (n === 60 ? { roster: [join(2)] } : n === 200 ? { roster: [join(3)] } : {});
    const players = { ...DYNAMIC, start: 1 };
    // (Who joins without a character placed for them starts beside the first.)
    const entities = level([chase()]).filter((e) => e.id !== 'hero-2');
    const s = screen();
    const run = await play('single', game(0, { entities, players, prefabs: [FRIEND] }), 320, at, s.look);
    expect(run.errors).toEqual([]);
    const seen = s.at.filter((v) => v !== undefined);
    expect(new Set(seen.map((v) => v.open))).toEqual(new Set([0]));
    // It moves to the middle of them without a jump.
    for (let n = 1; n < seen.length; n += 1) expect(Math.hypot(...seen[n]!.main.position.map((v, k) => v - seen[n - 1]!.main.position[k]!))).toBeLessThan(0.1);
    expect(s.at[190]!.main.position).not.toEqual(s.at[50]!.main.position);
    expect(s.at[310]!.second.position).toEqual(s.at[310]!.main.position);
  }, 60_000);

  it('is the same for the page of a game whose simulation runs in a worker', async () => {
    const at = (n: number): Happens => (n >= 60 && n < 540 ? { others: { 2: walk(-1, 0.4) } } : {});
    const [here, there] = [screen(), screen()];
    const run = await play('single', game(12), 600, at, here.look);
    const worker = await play('worker', game(12), 600, at, there.look);
    expect([...run.errors, ...worker.errors]).toEqual([]);
    expect(worker.digests).toEqual(run.digests.slice(0, worker.digests.length));
    expect([here.at[50]!.open, here.at[590]!.open]).toEqual([1, 0]);
    for (const n of [50, 590]) expect(there.at[n]).toEqual(here.at[n]);
  }, 60_000);
});
