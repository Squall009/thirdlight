/**
 * What each player reads on the screen: a script on a player's character
 * publishes and shows for whoever plays it, every other script for everybody.
 * The page has the same of a simulation in its worker as of one in the page.
 */
import { describe, expect, it } from 'vitest';

import type { UiEventRecord, UiStateView } from '@thirdlight/runtime';

import { join, leave, level, play, pressed, T, type Any, type Happens, type Level } from './kit';

/** Says whose character it is, opens the bag at a press, closes it at its button, and notes what it hears of the UI. */
const HERO = `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    ctx.ui.set('hud.who', ctx.entityId);
    if (ctx.input.pressed('jump')) ctx.ui.show('bag');
    for (const e of ctx.ui.events()) note(ctx, ctx.entityId, [e.doc, e.name, e.player ?? null]);
    if (ctx.ui.event('close') !== null) ctx.ui.hide('bag');
  },
};
`;
const LEVEL = `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.stepIndex === 30) { ctx.ui.set('hud.note', 'go'); ctx.ui.show('hud'); ctx.ui.show('talk'); }
    if (ctx.stepIndex === 130) ctx.players.get(2)?.ui.set('hud.note', 'yours');
    for (const e of ctx.ui.events()) note(ctx, 'level', [e.doc, e.name, e.player ?? null]);
    if (ctx.stepIndex % 50 === 0) note(ctx, 'read', [ctx.ui.get('hud.who'), ...ctx.players.list.map((p) => p.ui.get('hud'))]);
  },
};
`;
const row = (uiDocumentId: string, more: Any = {}): Any => ({ uiDocumentId, layer: 0, modal: false, ...more });
const with_ = (id: string, at: number[], behaviorId: string, more: Any = {}): Any => ({ id, components: { transform: T(at), behavior: { behaviorId, values: {} }, ...more } });

const game: Level = {
  entities: [...level().map((e) => (e.components.controller !== undefined ? { ...e, components: { ...e.components, behavior: { behaviorId: 'hero', values: {} } } } : e)), with_('watcher', [0, -5, 0], 'level')],
  players: { max: 4, start: 2, screen: { mode: 'split' } },
  scripts: { hero: HERO, level: LEVEL },
  snapshot: { uiDocuments: [row('bag', { perPlayer: true }), row('hud', { perPlayer: true }), row('talk')] },
};
const click = (doc: string, name: string, player?: number): UiEventRecord => ({ kind: 'click', doc, widget: 'b', name, ...(player !== undefined ? { player, own: true as const } : {}) });

describe('the UI of several players', () => {
  it('is a character\'s script\'s for its player alone, any other script\'s for all; page and worker agree', async () => {
    const ui: Record<number, UiEventRecord[]> = { 90: [click('talk', 'next')], 110: [click('bag', 'close', 2)], 120: [{ kind: 'show', doc: 'bag', widget: '', name: '', player: 1, own: true }] };
    const at = (s: number): Happens =>
      s === 60 ? { others: { 2: { jump: pressed } } } : s === 150 ? { roster: [leave(2)] } : s === 180 ? { roster: [join(2)] } : ui[s] !== undefined ? { ui: ui[s] } : {};
    const looks = [50, 80, 115, 125, 140, 170, 200];
    const run = async (mode: 'single' | 'worker'): Promise<{ seen: Record<number, UiStateView>; digests: readonly string[]; notes: Record<string, Any[]>; errors: Any[] }> => {
      const seen: Record<number, UiStateView> = {};
      const r = await play(mode, game, 210, at, (h, step) => {
        if (looks.includes(step)) seen[step] = JSON.parse(JSON.stringify((h.rt as Any).uiView()));
      });
      return { seen, digests: r.digests, notes: r.notes, errors: r.errors };
    };
    const page = await run('single');
    expect(page.errors).toEqual([]);
    const shown = (step: number): Any => [page.seen[step]!.shown.map((d) => d.doc), ...(page.seen[step]!.players ?? []).map((p) => [p.slot, ...p.shown.map((d) => d.doc)])];
    // Everybody's HUD in each one's part, the conversation once for all.
    expect(page.seen[50]!.model).toEqual({ hud: { note: 'go' } });
    expect(page.seen[50]!.players!.map((p) => p.model)).toEqual([{ hud: { who: 'hero-1' } }, { hud: { who: 'hero-2' } }]);
    expect(shown(50)).toEqual([['hud', 'talk'], [1, 'hud'], [2, 'hud']]);
    // The second opens their bag and closes it; the first opened theirs with a button.
    expect(shown(80)).toEqual([['hud', 'talk'], [1, 'hud'], [2, 'hud', 'bag']]);
    expect(shown(115)).toEqual([['hud', 'talk'], [1, 'hud'], [2, 'hud']]);
    expect(shown(125)).toEqual([['hud', 'talk'], [1, 'hud', 'bag'], [2, 'hud']]);
    expect(page.notes['hero-2']).toEqual([['talk', 'next', 1], ['bag', 'close', 2]]);
    expect(page.notes['hero-1']).toEqual([['talk', 'next', 1], ['bag', '', 1]]);
    // (Who is nobody's character's script hears all of them.)
    expect(page.notes['level']).toEqual([['talk', 'next', 1], ['bag', 'close', 2], ['bag', '', 1]]);
    // One of them told something else than the rest; gone with them, and not there for who comes next.
    expect(page.seen[140]!.players!.map((p) => (p.model['hud'] as Any).note)).toEqual([undefined, 'yours']);
    expect(shown(170)).toEqual([['hud', 'talk'], [1, 'hud', 'bag']]);
    expect(page.seen[200]!.players!.map((p) => p.model)).toEqual([{ hud: { who: 'hero-1' } }, { hud: { who: 'hero-2' } }]);
    expect(page.notes['read']!.slice(-3)).toEqual([
      ['hero-1', { note: 'go', who: 'hero-1' }, { note: 'go', who: 'hero-2' }],
      ['hero-1', { note: 'go', who: 'hero-1' }, { note: 'yours', who: 'hero-2' }],
      ['hero-1', { note: 'go', who: 'hero-1' }, { note: 'go', who: 'hero-2' }],
    ]);

    const worker = await run('worker');
    expect(worker.errors).toEqual([]);
    expect(worker.digests).toEqual(page.digests.slice(0, worker.digests.length));
    expect(worker.notes).toEqual(page.notes);
    for (const step of looks) if (worker.seen[step] !== undefined) expect(worker.seen[step]).toEqual(page.seen[step]);
    expect(Object.keys(worker.seen).length).toBeGreaterThan(4);
  }, 60_000);
});
