import { describe, expect, it } from 'vitest';
import { canQuitFromOrigin, GAME_HOST, GAME_ORIGIN, GAME_SCHEME, GAME_URL } from './game-origin';

describe('game origin and canQuitFromOrigin', () => {
  it('defines the desktop shell origin constants once', () => {
    expect(GAME_SCHEME).toBe('tlgame');
    expect(GAME_HOST).toBe('game');
    expect(GAME_ORIGIN).toBe('tlgame://game');
    expect(GAME_URL).toBe('tlgame://game/index.html');
  });

  it('allows quitting only on the desktop shell origin outside Play', () => {
    expect(canQuitFromOrigin('tlgame://game', false)).toBe(true);
    expect(canQuitFromOrigin('tlgame://game')).toBe(true);
    expect(canQuitFromOrigin('tlgame://game', true)).toBe(false);
    expect(canQuitFromOrigin('https://example.com', false)).toBe(false);
    expect(canQuitFromOrigin('http://localhost:3000', false)).toBe(false);
    expect(canQuitFromOrigin('tlgame://other', false)).toBe(false);
    expect(canQuitFromOrigin('tlgame://game:8080', false)).toBe(false);
    expect(canQuitFromOrigin(undefined, false)).toBe(false);
  });
});
