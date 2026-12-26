import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { parseShellConfig, SHELL_VERSION, shellUserDataDir } from './shell-config';

const good = { projectId: 'my-game_2', name: 'My Game 2', revision: 14, buildId: 'b-1', debug: false, allowEval: false, online: null, shellVersion: SHELL_VERSION };

describe('shell-config: a build\'s app.json', () => {
  it('reads a good file', () => {
    expect(parseShellConfig(JSON.stringify(good))).toEqual({ ok: true, value: good });
    const withEval = { ...good, allowEval: true };
    expect(parseShellConfig(JSON.stringify(withEval))).toEqual({ ok: true, value: withEval });
  });

  it('refuses another shell version, unknown fields and malformed values', () => {
    const bad = [
      'nope',
      '[]',
      JSON.stringify({ ...good, shellVersion: SHELL_VERSION - 1 }),
      JSON.stringify({ ...good, shellVersion: SHELL_VERSION + 1 }),
      JSON.stringify({ ...good, extra: 1 }),
      JSON.stringify({ ...good, projectId: '../x' }),
      JSON.stringify({ ...good, name: 'a/b' }),
      JSON.stringify({ ...good, name: '' }),
      JSON.stringify({ ...good, revision: -1 }),
      JSON.stringify({ ...good, buildId: '' }),
      JSON.stringify({ ...good, debug: 1 }),
      JSON.stringify({ ...good, allowEval: 'yes' }),
      JSON.stringify(Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'allowEval'))),
    ];
    expect(bad.filter((t) => !parseShellConfig(t).ok)).toHaveLength(bad.length);
  });

  it('keeps one profile folder per project id under the app data folder', () => {
    expect(shellUserDataDir('/home/p/.config', 'my-game')).toBe(join('/home/p/.config', 'Thirdlight', 'my-game'));
  });
});
