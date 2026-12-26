/**
 * Online play as project data: the block's shape and defaults, the options
 * whoever runs a server may choose, and that it is a game of several players.
 */
import { describe, expect, it } from 'vitest';
import type { ModelErrorV2 } from './errors';
import { canonicalOnline, gameOptionProblem, gameOptionValues, ONLINE_DEFAULTS, resolveOnline, validateOnline, validateOnlineReferences, type GameOption, type OnlineConfig } from './online';

const problems = (v: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateOnline(v, '', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
};
const option = (o: Record<string, unknown>): string[] => problems({ options: [o] }).map((p) => p.replace('/options/0', ''));

describe('content.online', () => {
  it('may be empty: everything has a default', () => {
    expect(problems({})).toEqual([]);
    expect(resolveOnline({})).toEqual({ port: ONLINE_DEFAULTS.port, rate: 30, menu: true, scene: null, mode: null, options: [] });
    expect(resolveOnline({ port: 4000, menu: false })).toMatchObject({ port: 4000, menu: false, rate: 30 });
  });

  it('refuses what does not fit, naming the field', () => {
    expect(problems([])).toEqual(['field_type ']);
    expect(problems({ port: 80, rate: 200, menu: 'yes', lobby: 1 })).toEqual(['field_unexpected /lobby', 'field_value /port', 'field_value /rate', 'field_type /menu']);
    expect(problems({ options: {} })).toEqual(['field_type /options']);
    expect(problems({ options: [{ id: 'rounds', type: 'number', default: 3 }, { id: 'rounds', type: 'switch', default: true }] })).toEqual(['id_duplicate /options/1/id']);
  });

  it('an option has a kind, and a default that fits it', () => {
    expect(option({ id: 'friendly_fire', type: 'switch', default: false, label: 'Friendly fire', help: 'Players can hurt each other.' })).toEqual([]);
    expect(option({ id: 'rounds', type: 'number', default: 3, min: 1, max: 9, whole: true })).toEqual([]);
    expect(option({ id: 'motd', type: 'text', default: '' })).toEqual([]);
    expect(option({ id: 'level', type: 'choice', default: 'hard', choices: ['easy', 'hard'] })).toEqual([]);
    expect(option({ id: 'Rounds', type: 'number', default: 3 })).toEqual(['field_value /id']);
    expect(option({ id: 'rounds', type: 'integer', default: 3 })).toEqual(['field_value /type']);
    expect(option({ id: 'rounds', type: 'number' })).toEqual(['field_missing /default']);
    expect(option({ id: 'rounds', type: 'number', default: 2.5, whole: true })).toEqual(['field_value /default']);
    expect(option({ id: 'rounds', type: 'number', default: 3, min: 5, max: 2 })).toEqual(['field_value /max']);
    expect(option({ id: 'fire', type: 'switch', default: 'yes' })).toEqual(['field_value /default']);
    expect(option({ id: 'fire', type: 'switch', default: true, min: 1, choices: ['a'] })).toEqual(['field_value /min', 'field_value /choices']);
    expect(option({ id: 'level', type: 'choice', default: 'hard', choices: ['easy', 'easy'] })).toEqual(['field_value /choices']);
    expect(option({ id: 'level', type: 'choice', default: 'hard', choices: ['easy'] })).toEqual(['field_value /default']);
    expect(option({ id: 'fire', type: 'switch', default: true, help: 'two\nlines' })).toEqual(['field_value /help']);
  });

  it('is of a game of several players', () => {
    const of = (content: Record<string, unknown>): string[] => {
      const errors: ModelErrorV2[] = [];
      validateOnlineReferences(content, errors);
      return errors.map((e) => `${e.code} ${e.path}`);
    };
    expect(of({ online: {}, players: { max: 4 } })).toEqual([]);
    expect(of({ online: {} })).toEqual(['reference_missing /online']);
    expect(of({ online: {}, players: { max: 1 } })).toEqual(['reference_missing /online']);
    expect(of({ players: { max: 1 } })).toEqual([]);
  });

  it('starts on a server with a scene and a mode of the project', () => {
    const of = (online: OnlineConfig): string[] => {
      const errors: ModelErrorV2[] = [];
      validateOnlineReferences({ online, players: { max: 4 }, scenes: [{ sceneId: 'title', name: 'Title' }, { sceneId: 'cave', name: 'Cave' }], modes: [{ modeId: 'menu' }, { modeId: 'play' }] }, errors);
      return errors.map((e) => `${e.code} ${e.path}`);
    };
    expect(of({ scene: 'cave', mode: 'play' })).toEqual([]);
    expect(of({ scene: 'attic', mode: 'edit' })).toEqual(['reference_missing /online/scene', 'reference_missing /online/mode']);
    expect(problems({ scene: '', mode: 3 })).toEqual(['field_value /scene', 'field_value /mode']);
    expect(canonicalOnline({ mode: 'play', scene: 'cave' })).toEqual({ scene: 'cave', mode: 'play' });
    expect(resolveOnline({ scene: 'cave' })).toMatchObject({ scene: 'cave', mode: null });
  });

  it('is rebuilt field by field in one order', () => {
    const block = { options: [{ default: 1, id: 'a', whole: true, type: 'number', min: 0 }], menu: false, port: 5000 } as unknown as OnlineConfig;
    expect(JSON.stringify(canonicalOnline(block))).toBe('{"port":5000,"menu":false,"options":[{"id":"a","type":"number","default":1,"min":0,"whole":true}]}');
  });
});

describe('the options of a server', () => {
  const rounds: GameOption = { id: 'rounds', type: 'number', default: 3, min: 1, max: 9, whole: true };
  const level: GameOption = { id: 'level', type: 'choice', default: 'hard', choices: ['easy', 'hard'] };

  it('says in words what a value has to be', () => {
    expect(gameOptionProblem(rounds, 4)).toBeNull();
    expect(gameOptionProblem(rounds, 10)).toBe('it is a whole number from 1 to 9');
    expect(gameOptionProblem({ type: 'number', min: 0 }, -1)).toBe('it is a number, 0 or more');
    expect(gameOptionProblem(level, 'medium')).toBe('it is one of easy, hard');
    expect(gameOptionProblem({ type: 'switch' }, 1)).toBe('it is true or false');
  });

  it('takes what was chosen where it fits, the default elsewhere, and nothing else', () => {
    expect(gameOptionValues([rounds, level])).toEqual({ rounds: 3, level: 'hard' });
    expect(gameOptionValues([rounds, level], { rounds: 5, level: 'medium', cheats: true })).toEqual({ rounds: 5, level: 'hard' });
  });
});
