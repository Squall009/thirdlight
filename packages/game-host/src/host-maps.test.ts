/** Which input maps each player has while menus open and close, and the cursor that goes with them. */
import type { Runtime } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import { HostMaps } from './host-maps';

function maps() {
  const told: [string | null, number | undefined][] = [];
  const cursors: string[] = [];
  const now = { held: false, first: 1 as number | null };
  const m = new HostMaps({
    input: { setActiveMaps: (names, player) => void told.push([names === null ? null : names.join('+'), player]), applyCursor: (mode) => void cursors.push(mode) },
    config: { actions: [], cursor: { gameplay: 'locked', drive: 'locked', ui: 'free' } } as never,
    held: () => now.held,
    first: () => now.first,
  });
  /** What the input was told since the last look. */
  const heard = (): typeof told => told.splice(0);
  const cursor = (rt: Partial<Runtime> = {}): string | undefined => (m.cursor(rt as Runtime), cursors.at(-1));
  return { m, now, heard, cursor };
}

describe('the input maps in effect', () => {
  it('a document\'s wins over the game mode\'s, and only what changes is told', () => {
    const { m, heard, cursor } = maps();
    m.setMode(null);
    expect([heard(), cursor()]).toEqual([[], 'locked']);
    m.setMode(['drive', 'ui']);
    m.setMode(['drive', 'ui']);
    expect([heard(), m.mode, cursor()]).toEqual([[['drive+ui', undefined]], ['drive', 'ui'], 'locked']);
    m.setUi(['ui']);
    expect([heard(), cursor()]).toEqual([[['ui', undefined]], 'free']);
    m.setMode(['gameplay']);
    expect(heard()).toEqual([]);
    m.setUi(null);
    expect([heard(), cursor()]).toEqual([[['gameplay', undefined]], 'locked']);
    expect([cursor({ isPaused: true }), cursor({ cursorRequest: () => 'free' })]).toEqual(['free', 'free']);
    m.dispose();
    m.dispose();
    expect(heard()).toEqual([[null, undefined]]);
  });

  it('a player\'s own menu changes theirs alone; one over the whole screen everybody\'s', () => {
    const { m, now, heard, cursor } = maps();
    m.setMode(['gameplay']);
    m.setUi(['ui'], 2);
    expect(heard()).toEqual([['gameplay', undefined], ['ui', 2]]);
    // (The mouse is the first player's.)
    expect(cursor()).toBe('locked');
    m.setUi(['ui']);
    expect(heard()).toEqual([['ui', undefined], [null, 2]]);
    m.setUi(null);
    expect(heard()).toEqual([['gameplay', undefined], ['ui', 2]]);
    now.first = 2;
    expect(cursor()).toBe('free');
    m.setUi(null, 2);
    expect([heard(), cursor()]).toEqual([[[null, 2]], 'locked']);
    // A game that goes on under a menu hears nobody.
    m.setUi(['ui'], 2);
    now.held = true;
    m.apply();
    expect(heard()).toEqual([['ui', 2], ['', undefined], [null, 2]]);
    now.held = false;
    m.apply();
    expect(heard()).toEqual([['gameplay', undefined], ['ui', 2]]);
    m.dispose();
    expect(heard()).toEqual([[null, undefined], [null, 2]]);
  });
});
