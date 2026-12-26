import { describe, expect, it } from 'vitest';

import { closestText, compareNames, hasEveryWord, NAME_RANKS, nameRank, searchText } from './text-match';

const rank = (typed: string, name: string): number => nameRank(searchText(typed)!, name);

describe('finding by typed text', () => {
  it('reads the words, and nothing from an empty text', () => {
    expect(searchText('  Old   Wall ')).toEqual({ whole: 'old wall', words: ['old', 'wall'] });
    expect(searchText('')).toBeNull();
    expect(searchText('   ')).toBeNull();
  });

  it('asks for every word, in any order', () => {
    const text = searchText('wall old')!;
    expect(hasEveryWord(text, 'assets/old/stone-wall.png')).toBe(true);
    expect(hasEveryWord(text, 'assets/new/stone-wall.png')).toBe(false);
  });

  it('ranks the name itself first, then its start, its words, and anywhere in it', () => {
    expect(rank('stone', 'Stone')).toBe(NAME_RANKS.same);
    expect(rank('stone', 'Stone floor')).toBe(NAME_RANKS.starts);
    expect(rank('floor', 'Stone floor')).toBe(NAME_RANKS.words);
    expect(rank('floor stone', 'Stone floor')).toBe(NAME_RANKS.words);
    expect(rank('tone', 'Stone floor')).toBe(NAME_RANKS.inside);
    expect(rank('floor png', 'Stone floor')).toBe(NAME_RANKS.elsewhere);
  });

  it('knows where a word begins in the names files and scripts have', () => {
    for (const name of ['SM_RockBig', 'sm-rock-big', 'smRock', 'sm.rock', 'sm2rock', 'sm (rock)']) expect(rank('rock', name), name).toBe(NAME_RANKS.words);
    for (const name of ['shamrock', 'bedrock 2', 'BEDROCK']) expect(rank('rock', name), name).toBe(NAME_RANKS.inside);
    // The first place the word is at need not be the one that begins a word.
    expect(rank('rock', 'bedrock rock')).toBe(NAME_RANKS.words);
    expect(rank('2', 'wall2')).toBe(NAME_RANKS.words);
  });

  it('orders names in any case, numbers by their value', () => {
    expect(['wall 10', 'Wall 9', 'arch'].sort(compareNames)).toEqual(['arch', 'Wall 9', 'wall 10']);
  });

  it('finds the word a misspelt one was meant to be, and none for a word of its own', () => {
    const words = ['password', 'port', 'max_players', 'name'];
    expect(['pasword', 'Password', 'max_player', 'maxplayers', 'prot', 'nmae'].map((w) => closestText(w, words))).toEqual(['password', 'password', 'max_players', 'max_players', 'port', 'name']);
    expect(['colour', 'x', ''].map((w) => closestText(w, words))).toEqual([null, null, null]);
    expect(closestText('port', [])).toBeNull();
  });

  it('ranks a name whose small letters are longer without reading the wrong place', () => {
    expect(rank('rock', 'İrock')).toBe(NAME_RANKS.inside);
    expect(rank('rock', 'İ rock')).toBe(NAME_RANKS.inside);
  });
});
