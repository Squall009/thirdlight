/**
 * The views of the players at one machine: one picture that follows the first
 * of them, or one each through a camera made for one player, turned by that
 * player's input alone and moved by the scripts on their character.
 */
import { describe, expect, it } from 'vitest';

import type { CameraViewInfo } from '@thirdlight/runtime';

import { join, leave, level, play, stick, T, type Any, type Happens, type Level } from './kit';

/** A camera behind the first player's character, turned by the `turn` action. */
const chase = (more: Any = {}): Any => ({ id: 'chase', components: { transform: T([0, 0, 0]), virtualCamera: { rig: 'follow', target: 'hero-1', distance: 5, pitch: 20, yawAction: 'turn', rotateSpeed: 90, collision: false, blend: 'cut', ...more } } });
const SPLIT = { max: 4, character: 'friend', start: 2, screen: { mode: 'split' } };
const game = (more: Partial<Level> = {}): Level => ({ entities: level([chase()]), players: SPLIT, ...more });

type Views = Record<string, CameraViewInfo | null>;
/** What every view shows after chosen steps, and who has them: `at[step]`. */
function lookAt(steps: readonly number[]): { readonly at: Record<number, { readonly views: Views; readonly seats: readonly Any[]; readonly hidden: Record<string, string[]> }>; readonly look: (h: Any, step: number) => void } {
  const at: Record<number, Any> = {};
  return {
    at,
    look: (h, step) => {
      if (!steps.includes(step)) return;
      const list = h.rt.players.views();
      at[step] = {
        seats: list.map((v: Any) => [v.id, v.slot]),
        views: Object.fromEntries(list.map((v: Any) => [v.id, h.rt.cameraView(v.id)])),
        hidden: Object.fromEntries(list.map((v: Any) => [v.id, [...h.rt.hiddenEntities(v.id)].sort()])),
      };
    },
  };
}
const apart = (v: CameraViewInfo | null | undefined, x: number): number => Math.hypot(v!.position[0] - x, v!.position[2]);

describe('a view for each player at the machine', () => {
  it('follows that player\'s own character with one camera, turns by their input alone, and steers their walk', async () => {
    const look = lookAt([30, 140, 300]);
    const run = await play('single', game(), 300, (s): Happens => (s >= 40 && s < 100 ? { others: { 2: { turn: stick(1) } } } : s >= 150 && s < 290 ? { own: { move: stick(0, 1) }, others: { 2: { move: stick(0, 1) } } } : {}), look.look);
    expect(run.errors).toEqual([]);
    expect(look.at[30]!.seats).toEqual([['main', 1], ['player-2', 2]]);
    const [one, two] = [look.at[30]!.views['main']!, look.at[30]!.views['player-2']!];
    expect([one.live, one.target, two.live, two.target]).toEqual(['chase', 'hero-1', 'chase', 'hero-2']);
    // (The second player's character stands at x 12, or beside the first: wherever it is, its own view is behind it.)
    expect(one.position[2]).toBeCloseTo(two.position[2], 1);
    // Half a second of turning at 90 degrees a second, in the second's view alone.
    const later = look.at[140]!.views;
    expect(later['main']!.rotation).toEqual(one.rotation);
    const yaw = (v: CameraViewInfo): number => (2 * Math.atan2(v.rotation[1]!, v.rotation[3]!) * 180) / Math.PI;
    expect(Math.abs(yaw(later['player-2']!) - yaw(two))).toBeGreaterThan(40);
    // Each walks ahead in their own picture.
    const end = look.at[300]!.views;
    const [dz1, dx1] = [end['main']!.position[2]! - later['main']!.position[2]!, end['main']!.position[0]! - later['main']!.position[0]!];
    expect(dz1).toBeLessThan(-1.5);
    expect(Math.abs(dx1)).toBeLessThan(0.01);
    expect(Math.abs(end['player-2']!.position[0]! - later['player-2']!.position[0]!)).toBeGreaterThan(1);
  }, 60_000);

  it('comes and goes with its player; who stays keeps theirs, and who has been here longest has the main one', async () => {
    const look = lookAt([40, 80, 160, 220, 280]);
    const at = (s: number): Happens =>
      s === 50 ? { roster: [join(2)] } : s === 120 ? { roster: [leave(1)] } : s === 170 ? { roster: [join(1)] } : s === 230 ? { roster: [leave(1), leave(2)] } : s >= 60 && s < 110 ? { others: { 2: { turn: stick(1) } } } : {};
    const run = await play('single', game({ players: { ...SPLIT, start: 1 } }), 280, at, look.look);
    expect(run.errors).toEqual([]);
    expect([40, 80, 160, 220, 280].map((n) => look.at[n]!.seats)).toEqual([[['main', 1]], [['main', 1], ['player-2', 2]], [['main', 2]], [['main', 2], ['player-1', 1]], [['main', null]]]);
    // The second's view is the main one once the first has gone, turned as the second had it.
    const mine = look.at[160]!.views['main']!;
    expect(mine.target).toBe('hero-2');
    expect(mine.rotation).not.toEqual(look.at[40]!.views['main']!.rotation);
    // Whoever takes the free number takes nothing else from them, and looks the way their picture does, at their own character.
    const both = look.at[220]!.views;
    expect(both['main']).toMatchObject({ target: 'hero-2', rotation: mine.rotation, position: mine.position });
    expect(both['player-1']).toMatchObject({ target: 'hero-1', rotation: mine.rotation });
    // The worker sends the page every one of them.
    const there = lookAt([40, 80, 160, 220]);
    const worker = await play('worker', game({ players: { ...SPLIT, start: 1 } }), 280, at, there.look);
    expect(worker.errors).toEqual([]);
    expect(worker.digests).toEqual(run.digests.slice(0, worker.digests.length));
    for (const n of [40, 80, 160, 220]) expect(there.at[n]).toEqual(look.at[n]);
  }, 60_000);

  it('is one for all of them unless the project gives each their own: it follows the first who plays, and each turns it', async () => {
    const look = lookAt([30, 140, 200]);
    const at = (s: number): Happens => (s >= 40 && s < 100 ? { others: { 2: { turn: stick(1) } } } : s === 150 ? { roster: [leave(1)] } : {});
    const run = await play('single', game({ players: { max: 4, character: 'friend', start: 2 } }), 200, at, look.look);
    expect(run.errors).toEqual([]);
    expect([30, 200].map((n) => look.at[n]!.seats)).toEqual([[['main', 1]], [['main', 2]]]);
    expect([30, 200].map((n) => look.at[n]!.views['main']!.target)).toEqual(['hero-1', 'hero-2']);
    expect(look.at[140]!.views['main']!.rotation).not.toEqual(look.at[30]!.views['main']!.rotation);
  }, 60_000);

  it('is moved by the scripts on that player\'s character, by `player.camera`, or with every other by anybody else\'s script', async () => {
    const own = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent' || ctx.stepIndex !== 40) return;
          const me = ctx.players.of(ctx.entityId ?? ctx.entity.id);
          ctx.camera.set('chase', { distance: 3 + me.slot });
          if (me.slot === 2) ctx.camera.setTarget('chase', 'tower');
          note(ctx, 'own', [me.slot, ctx.camera.live(), ctx.camera.get('chase').distance]);
        },
      };`;
    const anybody = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent') return;
          if (ctx.stepIndex === 80) ctx.camera.set('chase', { letterbox: 0.1 });
          if (ctx.stepIndex === 80) ctx.players.get(2).camera.set('chase', { fovY: 30 });
          if (ctx.stepIndex === 81) note(ctx, 'any', [ctx.camera.get('chase').distance, ctx.players.get(2).camera.get('chase').distance, ctx.camera.get('chase').target, ctx.players.get(2).camera.get('chase').target]);
          if (ctx.stepIndex === 120) ctx.camera.setTarget('chase', 'hero-1');
        },
      };`;
    const by = (id: string): Any => ({ behavior: { behaviorId: id, values: {} } });
    const entities = level([chase(), { id: 'tower', components: { transform: T([0, 3, -30]) } }, { id: 'world', components: { transform: T([0, -9, 0]), ...by('anybody') } }]).map((e) => (e.id.startsWith('hero') ? { ...e, components: { ...e.components, ...by('own') } } : e));
    const look = lookAt([60, 100, 140]);
    const run = await play('single', game({ entities, scripts: { own, anybody } }), 140, () => ({}), look.look);
    expect(run.errors).toEqual([]);
    expect(run.notes['own']).toEqual([[1, 'chase', 4], [2, 'chase', 5]]);
    // What one player's script named is followed as it is, in their view alone.
    expect([look.at[60]!.views['main']!.target, look.at[60]!.views['player-2']!.target]).toEqual(['hero-1', 'tower']);
    expect(apart(look.at[60]!.views['player-2'], 0)).toBeGreaterThan(20);
    expect(run.notes['any']).toEqual([[4, 5, 'hero-1', 'tower']]);
    const [a, b] = [look.at[100]!.views['main']!, look.at[100]!.views['player-2']!];
    expect([a.letterbox, b.letterbox]).toEqual([0.1, 0.1]);
    expect(b.fovY).toBe(30);
    expect(a.fovY).not.toBe(30);
    // Named by a script of nobody's: everybody's camera on their own character again.
    expect([look.at[140]!.views['main']!.target, look.at[140]!.views['player-2']!.target]).toEqual(['hero-1', 'hero-2']);
  }, 60_000);

  it('sees through what a script opened for everybody before it came, and not what another player\'s own script did', async () => {
    const opens = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent' || ctx.stepIndex !== 30) return;
          const own = ctx.players.of(ctx.entityId) !== null;
          ctx.camera.setSeeThrough(own ? { padding: 1.1 } : { enabled: true, depthMargin: 0.4 });
        },
      };`;
    const by: Any = { behavior: { behaviorId: 'opens', values: {} } };
    // (The first player's own script runs after nobody's, as its object comes later.)
    const entities = [{ id: 'world', components: { transform: T([0, -9, 0]), ...by } }, ...level([chase()]).map((e) => (e.id === 'hero-1' ? { ...e, components: { ...e.components, ...by } } : e))];
    const look = lookAt([80]);
    const run = await play('single', game({ entities, scripts: { opens }, players: { ...SPLIT, start: 1 } }), 80, (s) => (s === 50 ? { roster: [join(2)] } : {}), look.look);
    expect(run.errors).toEqual([]);
    const { main, 'player-2': second } = look.at[80]!.views;
    expect(main!.seeThrough).toMatchObject({ enabled: true, settings: { padding: 1.1, depthMargin: 0.4 } });
    expect(second!.seeThrough).toMatchObject({ enabled: true, settings: { depthMargin: 0.4 } });
    expect(second!.seeThrough!.settings.padding).not.toBe(1.1);
  }, 60_000);

  it('shows the camera on that player\'s character and what they hold, and nobody else\'s', async () => {
    // A first person camera and a thing in the hand, below every character.
    const hand = (of: string): Any[] => [
      { id: `eyes-${of}`, parentId: of, components: { transform: T([0, 0.7, 0]), virtualCamera: { rig: 'firstPerson', target: of, priority: 10, blend: 'cut' } } },
      { id: `tool-${of}`, parentId: of, components: { transform: T([0, 0, 0]), viewAttach: { camera: `eyes-${of}`, position: [0.2, -0.2, 0.6] } } },
    ];
    const look = lookAt([60]);
    const run = await play('single', game({ entities: level([...hand('hero-1'), ...hand('hero-2'), chase()]) }), 60, () => ({}), look.look);
    expect(run.errors).toEqual([]);
    const { views, hidden } = look.at[60]!;
    expect([views['main']!.live, views['player-2']!.live]).toEqual(['eyes-hero-1', 'eyes-hero-2']);
    expect([views['main']!.held!.map((o) => o.id), views['player-2']!.held!.map((o) => o.id)]).toEqual([['tool-hero-1'], ['tool-hero-2']]);
    expect(hidden).toEqual({ main: ['tool-hero-2'], 'player-2': ['tool-hero-1'] });
    const there = lookAt([60]);
    const worker = await play('worker', game({ entities: level([...hand('hero-1'), ...hand('hero-2'), chase()]) }), 60, () => ({}), there.look);
    expect(worker.errors).toEqual([]);
    expect(there.at[60]!.hidden).toEqual(hidden);
  }, 60_000);
});
