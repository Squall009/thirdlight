import { describe, expect, it } from 'vitest';

import { kindsOfType, parseSearch, searchQuery, shownKind, typeOf, withType } from './project-search';

describe('the project window search', () => {
  it('reads t: kinds, l: labels and the words', () => {
    expect(parseSearch('t:audio l:voice hello')).toEqual({ kinds: ['audio'], labels: ['voice'], badges: [], text: 'hello' });
    expect(parseSearch('  crate  ')).toEqual({ kinds: null, labels: [], badges: [], text: 'crate' });
    expect(parseSearch('t:AudioClip t:Texture2D l:a l:b big red')).toEqual({ kinds: ['audio', 'texture'], labels: ['a', 'b'], badges: [], text: 'big red' });
    // A material's badges: f:voxel f:kit narrow it (any case).
    expect(parseSearch('f:Voxel f:kit stone')).toEqual({ kinds: null, labels: [], badges: ['voxel', 'kit'], text: 'stone' });
  });

  it('names kinds by kind, Unity type name or the start of a kind; an unknown type finds nothing', () => {
    expect(kindsOfType('material')).toEqual(['material']);
    expect(kindsOfType('Prefab')).toEqual(['prefab']);
    expect(kindsOfType('mat')).toEqual(['material']);
    expect(kindsOfType('script')).toEqual(['behavior', 'library']);
    expect(kindsOfType('asset')).toEqual(['model', 'audio', 'texture', 'font']);
    expect(kindsOfType('zzz')).toEqual(['none:zzz']);
  });

  it('the kind menu writes and reads the t: of the box', () => {
    expect(withType('l:voice t:model hello', 'audio')).toBe('t:audio l:voice hello');
    expect(withType('t:audio hello', null)).toBe('hello');
    expect(typeOf('t:audio hello')).toBe('audio');
    expect(typeOf('t:script')).toBeNull();
    expect(typeOf('hello')).toBeNull();
  });

  it('lists the asset files of the whole project, and looks through every kind once something is typed', () => {
    expect(searchQuery(parseSearch(''), null)).toEqual({ kinds: ['model', 'audio', 'texture', 'font'] });
    expect(searchQuery(parseSearch('stone'), null)).toEqual({ text: 'stone', sort: 'match' });
    expect(searchQuery(parseSearch('l:voice'), null)).toEqual({ labels: ['voice'] });
    expect(searchQuery(parseSearch('t:audio door'), null)).toEqual({ kinds: ['audio'], text: 'door', sort: 'match' });
    expect(searchQuery(parseSearch('f:voxel'), null)).toEqual({ kinds: ['material'], badges: ['voxel'] });
  });

  it('searches a folder with its subfolders, in the order chosen', () => {
    expect(searchQuery(parseSearch(''), 'assets')).toEqual({ folder: 'assets', recursive: false });
    expect(searchQuery(parseSearch('stone'), 'assets')).toEqual({ folder: 'assets', recursive: true, text: 'stone', sort: 'match' });
    expect(searchQuery(parseSearch('stone'), null, 'path')).toEqual({ text: 'stone', sort: 'path' });
  });

  it('shows the dressing kind as scatter, and t: takes either word', () => {
    expect(shownKind('dressing')).toBe('scatter');
    expect(shownKind('material')).toBe('material');
    expect(kindsOfType('scatter')).toEqual(['dressing']);
    expect(kindsOfType('dressing')).toEqual(['dressing']);
  });

  it('shows a sprite sheet in words, and t:sprite finds it', () => {
    expect(shownKind('spritesheet')).toBe('sprite sheet');
    expect(kindsOfType('sprite')).toEqual(['spritesheet']);
    expect(kindsOfType('SpriteAtlas')).toEqual(['spritesheet']);
  });
});
