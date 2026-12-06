/**
 * A game observation's UI values asked for by name (`uiValues`): a bot reads
 * one screen of a UI view model far past the 4 KiB the whole model is
 * returned within, the rest of the observation trimmed round it, and is told
 * which keys it did not get and why. The request's keys are checked at the
 * HTTP body and at the bridge alike.
 */
import { describe, expect, it } from 'vitest';
import {
  GAME_OBSERVATION_HEADER,
  GAME_OBSERVATION_MAX_BYTES,
  GAME_OBSERVE_UI_VALUES_MAX,
  fitGameObservationUiValues,
  makeGameObserveRequest,
  parseGameObserveRequest,
  validateBridgeEditorToPreview,
  validateBridgePreviewToEditor,
  validateGameObservation,
} from './index';

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;
const PLAY = `play-${'a'.repeat(32)}`;
const RELAY = `relay-${'b'.repeat(32)}`;
const header = { ok: true, playSessionId: PLAY, snapshotId: 'snap', buildId: 'b', runId: 'snap@r1#0', revision: 1, observedAt: '2026-12-06T00:00:00Z', stepIndex: 9, simTime: 0.1, state: 'running', inputMode: 'physical', sound: { status: 'ready', unlocked: true, muted: false, voices: 0, gesture: 'none' } };
/** A UI-driven game's view model: five screens, about 10 KiB in all, the battle one about 2 KiB. */
const screen = (n: number, tag: string): Record<string, unknown> => ({ rows: Array.from({ length: n }, (_, i) => ({ id: `${tag}-${i}`, label: `${tag} row ${i} ${'·'.repeat(20)}` })) });
const model = { menu: screen(24, 'menu'), settings: screen(24, 'settings'), saves: screen(24, 'saves'), dialogue: screen(24, 'dialogue'), battle: { turn: 4, menu: ['move', 'attack', 'wait'], tiles: Array.from({ length: 24 }, (_, i) => ({ tile: [i % 6, i >> 2], screen: [0.1 + i / 50, 0.4] })) } };
const ui = { shown: true, screen: 'battle', focus: null, actionMap: 'ui', valueKeys: Object.keys(model), elements: [{ doc: 'hud', widget: 'end-turn', type: 'button', rect: [0.8, 0.9, 0.1, 0.05], hit: true }] };

describe('UI values by name in a game observation', () => {
  it('returns the asked key of a view model past 4 KiB whole, with the model\'s keys and nothing left out', () => {
    expect(bytes(model)).toBeGreaterThan(8_000);
    const fit = fitGameObservationUiValues({ ...header, player: { x: 1, y: 2, z: 3 }, ui }, model, ['battle']) as typeof header & { player: unknown; ui: Record<string, unknown>; trimmed?: unknown };
    expect(fit.ui['values']).toEqual({ battle: model.battle });
    expect(fit.ui['valueKeys']).toEqual(['menu', 'settings', 'saves', 'dialogue', 'battle']);
    expect(fit.ui['valuesLeftOut']).toBeUndefined();
    // The UI's other parts and the observation's stay as they were.
    expect(fit.ui['screen']).toBe('battle');
    expect(fit.ui['elements']).toEqual(ui.elements);
    expect(fit.player).toEqual({ x: 1, y: 2, z: 3 });
    expect(fit.trimmed).toBeUndefined();
    expect(validateGameObservation(fit)).toMatchObject({ ok: true });
  });

  it('keeps the asked values whole and trims the other parts round them, saying what went', () => {
    const big = { ...header, debug: { trace: Array.from({ length: 1200 }, (_, i) => `node-${i}`) }, ui };
    const all = { ...model, battle: { ...model.battle, tiles: Array.from({ length: 160 }, (_, i) => ({ tile: [i % 6, i >> 2], screen: [0.1 + i / 500, 0.4] })) } };
    const fit = fitGameObservationUiValues(big, all, ['battle', 'menu']) as Record<string, unknown> & { ui: { values: Record<string, unknown> }; trimmed: { lists: Record<string, number> } };
    expect(bytes(fit)).toBeLessThanOrEqual(GAME_OBSERVATION_MAX_BYTES);
    expect(fit.ui.values).toEqual({ battle: all.battle, menu: all.menu });
    expect(fit.trimmed.lists['debug.trace']).toBeGreaterThan(0);
    for (const k of GAME_OBSERVATION_HEADER) expect(fit[k]).toEqual((big as Record<string, unknown>)[k]);
    // The bridge passes the answer it would refuse untrimmed.
    const result = (r: unknown) => validateBridgePreviewToEditor({ v: 2, type: 'tl.game.observe.result', playSessionId: PLAY, relayId: RELAY, ok: true, result: r });
    expect(result(fit).ok).toBe(true);
  });

  it('names a key the model does not hold, and leaves out the largest asked value only when it alone passes the bound', () => {
    const huge = { ...model, log: { lines: Array.from({ length: 900 }, (_, i) => `line ${i} ${'x'.repeat(20)}`) } };
    const fit = fitGameObservationUiValues({ ...header, ui }, huge, ['battle', 'log', 'nope']) as { ui: { values: Record<string, unknown>; valuesLeftOut: { key: string; reason: string; bytes?: number }[] } };
    expect(bytes(fit)).toBeLessThanOrEqual(GAME_OBSERVATION_MAX_BYTES);
    expect(fit.ui.values).toEqual({ battle: model.battle });
    expect(fit.ui.valuesLeftOut).toEqual([{ key: 'nope', reason: 'absent' }, { key: 'log', reason: 'too_large', bytes: bytes(huge.log) }]);
  });

  it('answers the asked values when the game has no UI part, and when sections left the UI out', () => {
    const fit = fitGameObservationUiValues({ ...header }, {}, ['battle']) as { ui: Record<string, unknown> };
    expect(fit.ui).toEqual({ values: {}, valueKeys: [], valuesLeftOut: [{ key: 'battle', reason: 'absent' }] });
  });

  it('takes uiValues at the HTTP body and the bridge: 1-16 distinct keys of 1-64 characters, anything else refused at /uiValues', () => {
    expect(parseGameObserveRequest({ uiValues: ['battle', 'battle', 'menu'] })).toEqual({ ok: true, request: { timeoutMs: 5000, uiValues: ['battle', 'menu'] } });
    for (const uiValues of [[], ['x'.repeat(65)], Array.from({ length: GAME_OBSERVE_UI_VALUES_MAX + 1 }, (_, i) => `k${i}`), [3], 'battle']) {
      const r = parseGameObserveRequest({ uiValues });
      expect(r.ok, JSON.stringify(uiValues)).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ code: 'field_value', path: '/uiValues' });
      expect(validateBridgeEditorToPreview({ v: 2, type: 'tl.game.observe', playSessionId: PLAY, relayId: RELAY, uiValues }).ok).toBe(false);
    }
    expect(validateBridgeEditorToPreview({ v: 2, type: 'tl.game.observe', playSessionId: PLAY, relayId: RELAY, uiValues: ['battle'] }).ok).toBe(true);
    expect(JSON.parse(makeGameObserveRequest(RELAY, 5000, undefined, undefined, ['battle']))).toEqual({ type: 'game.observe.request', relayId: RELAY, timeoutMs: 5000, uiValues: ['battle'] });
  });
});
