import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { PLAYER_SCREEN_DEFAULTS, resolvePlayerScreen, screenPartPx, screenPartsOf, validatePlayerScreen, type ScreenPart } from './player-screens';
import { canonicalPlayers, resolvePlayers, validatePlayers } from './players';

const errorsOf = (v: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validatePlayerScreen(v, '/players/screen', errors);
  return errors.map((e) => `${e.path} ${e.code}`);
};
const area = (parts: readonly ScreenPart[]): number => parts.reduce((n, p) => n + p.width * p.height, 0);

describe('how the players of one machine share its screen', () => {
  it('is one picture for everybody unless the project says otherwise', () => {
    expect(resolvePlayers({ max: 2 }).screen).toEqual(PLAYER_SCREEN_DEFAULTS);
    expect(resolvePlayerScreen({ mode: 'split', line: 0 })).toEqual({ ...PLAYER_SCREEN_DEFAULTS, mode: 'split', line: 0 });
  });

  it('is part of the players block, field by field', () => {
    const errors: ModelErrorV2[] = [];
    validatePlayers({ max: 2, screen: { mode: 'diagonal' } }, '/players', errors);
    expect(errors.map((e) => e.path)).toEqual(['/players/screen/mode']);
    expect(canonicalPlayers({ screen: { lineColor: '#101010', mode: 'split' }, max: 2 })).toEqual({ max: 2, screen: { mode: 'split', lineColor: '#101010' } });
  });

  it('refuses what it does not know', () => {
    expect(errorsOf({ mode: 'split', two: 'stacked', three: 'quarters', four: 'sideBySide', line: 0, lineColor: '#ffffff' })).toEqual([]);
    expect(errorsOf({ two: 'quarters', line: 65, lineColor: 'black', gap: 1 })).toEqual(['/players/screen/gap field_unexpected', '/players/screen/two field_value', '/players/screen/line field_value', '/players/screen/lineColor field_value']);
    expect(errorsOf([])).toEqual(['/players/screen field_type']);
    expect(errorsOf({ mode: 'dynamic', backAway: 1, joinTime: 0, lineTurns: false })).toEqual([]);
    expect(errorsOf({ backAway: 0.5, joinTime: '1', lineTurns: 1 })).toEqual(['/players/screen/backAway field_value', '/players/screen/joinTime field_value', '/players/screen/lineTurns field_type']);
  });

  it('gives one player the whole screen and each of several an equal place in it', () => {
    const s = PLAYER_SCREEN_DEFAULTS;
    expect(screenPartsOf(s, 1)).toEqual([{ x: 0, y: 0, width: 1, height: 1 }]);
    expect(screenPartsOf(s, 2)).toEqual([{ x: 0, y: 0, width: 0.5, height: 1 }, { x: 0.5, y: 0, width: 0.5, height: 1 }]);
    expect(screenPartsOf({ ...s, two: 'stacked' }, 2)).toEqual([{ x: 0, y: 0, width: 1, height: 0.5 }, { x: 0, y: 0.5, width: 1, height: 0.5 }]);
    expect(screenPartsOf(s, 3)[0]).toEqual({ x: 0, y: 0, width: 1, height: 0.5 });
    expect(area(screenPartsOf(s, 3))).toBe(1);
    expect(area(screenPartsOf({ ...s, three: 'quarters' }, 3))).toBe(0.75);
    expect(screenPartsOf(s, 4).map((p) => [p.x, p.y])).toEqual([[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]]);
    expect(area(screenPartsOf({ ...s, four: 'stacked' }, 4))).toBe(1);
  });

  it('leaves exactly the line between two pictures, and none at the edges of the screen', () => {
    for (const line of [0, 1, 4, 5]) {
      const [a, b] = screenPartsOf(PLAYER_SCREEN_DEFAULTS, 2).map((p) => screenPartPx(p, 1281, 720, line));
      expect(a!.left).toBe(0);
      expect(b!.left - (a!.left + a!.width)).toBe(line);
      expect(b!.left + b!.width).toBe(1281);
      expect([a!.top, a!.height]).toEqual([0, 720]);
    }
    const [, , c] = screenPartsOf({ ...PLAYER_SCREEN_DEFAULTS, three: 'sideBySide' }, 3).map((p) => screenPartPx(p, 1000, 500, 4));
    expect(c).toEqual({ left: 669, top: 0, width: 331, height: 500 });
  });
});
