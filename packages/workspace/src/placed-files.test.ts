/**
 * Files another program made, put in the places of a game folder's (real
 * files in a temporary folder): all of them or none, never over somebody's
 * work since, and back again with the list turned round.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { holdFile, placeGameFiles, type ImportPlace, type PlacedFile } from './import-files';
import { takenBack } from './placed-files';

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('files placed together', () => {
  let game: string;
  let place: ImportPlace;
  const at = (path: string): string => join(game, ...path.split('/'));
  const put = (path: string, text: string): void => {
    mkdirSync(join(at(path), '..'), { recursive: true });
    writeFileSync(at(path), text);
  };
  const read = (path: string): string | null => (existsSync(at(path)) ? readFileSync(at(path), 'utf8') : null);
  const hold = (text: string): string => {
    expect(holdFile(place, new TextEncoder().encode(text), digestOf(text))).toEqual({ ok: true });
    return digestOf(text);
  };

  beforeEach(() => {
    game = mkdtempSync(join(tmpdir(), 'tl-placed-'));
    mkdirSync(join(game, 'thirdlight', '.thirdlight'), { recursive: true });
    place = { projectId: 'demo', dir: join(game, 'thirdlight'), thirdlightDir: join(game, 'thirdlight', '.thirdlight'), gameFolder: game, spaceReserveBytes: 0 };
  });
  afterEach(() => rmSync(game, { recursive: true, force: true }));

  it('replace, add and take away in one, and all of it comes back', () => {
    put('a/crate.glb', 'old model');
    put('a/crate.studio.json', 'old receipt');
    put('a/left.png', 'gone with it');
    const files: PlacedFile[] = [
      { path: 'a/crate.glb', had: digestOf('old model'), want: hold('new model') },
      { path: 'a/more/lid.glb', had: null, want: hold('lid') },
      { path: 'a/more/lid-again.glb', had: null, want: digestOf('lid') },
      { path: 'a/left.png', had: digestOf('gone with it'), want: null },
      { path: 'a/crate.studio.json', had: digestOf('old receipt'), want: hold('new receipt') },
    ];
    const all = (): (string | null)[] => files.map((f) => read(f.path));
    const placed = placeGameFiles(place, files);
    expect(placed.ok && placed.files.map((f) => f.digest)).toEqual(files.flatMap((f) => f.want ?? []));
    expect(all()).toEqual(['new model', 'lid', 'lid', null, 'new receipt']);
    // Placed twice (another program brought the same meanwhile): nothing to do.
    expect(placeGameFiles(place, files).ok).toBe(true);

    expect(placeGameFiles(place, takenBack(files)).ok).toBe(true);
    expect(all()).toEqual(['old model', null, null, 'gone with it', 'old receipt']);
    // The folder that was there for them alone went with them.
    expect(readdirSync(at('a')).sort()).toEqual(['crate.glb', 'crate.studio.json', 'left.png']);
    expect(placeGameFiles(place, files).ok).toBe(true);
    expect(all()).toEqual(['new model', 'lid', 'lid', null, 'new receipt']);
  });

  it('touch nothing when one of them is not as it was looked at', () => {
    put('a/one.glb', 'one');
    put('a/two.glb', 'somebody saved this since');
    put('a/new.glb', 'somebody else put this here');
    const one = { path: 'a/one.glb', had: digestOf('one'), want: hold('one, new') };
    const refusals: [PlacedFile, RegExp][] = [
      [{ path: 'a/two.glb', had: digestOf('two'), want: hold('two, new') }, /changed since/],
      [{ path: 'a/new.glb', had: null, want: hold('new') }, /something else is at/],
      [{ path: 'a/three.glb', had: null, want: digestOf('never held') }, /no longer held/],
      [{ path: 'thirdlight/content.json', had: null, want: hold('not there') }, /project's own/],
      [{ path: '../outside.glb', had: null, want: hold('outside') }, /relative to the game folder/],
    ];
    for (const [other, why] of refusals) {
      const r = placeGameFiles(place, [one, other]);
      expect(r.ok ? '' : r.error.message).toMatch(why);
      expect(read('a/one.glb')).toBe('one');
    }
    expect(read('a/two.glb')).toBe('somebody saved this since');
  });

  it('put the first ones back when a later one cannot be written', () => {
    put('a/one.glb', 'one');
    put('b', 'a file where a folder would have to be');
    const r = placeGameFiles(place, [
      { path: 'a/one.glb', had: digestOf('one'), want: hold('one, new') },
      { path: 'a/new/two.glb', had: null, want: hold('two') },
      { path: 'b/three.glb', had: null, want: hold('three') },
    ]);
    expect(r.ok).toBe(false);
    expect([read('a/one.glb'), read('a/new/two.glb')]).toEqual(['one', null]);
    expect(readdirSync(join(game, 'a')).filter((n) => n.startsWith('.'))).toEqual([]);
  });

  it('never go through a link, and a damaged download is not held', () => {
    put('elsewhere.glb', 'linked');
    mkdirSync(join(game, 'a'));
    symlinkSync(at('elsewhere.glb'), at('a/link.glb'));
    const r = placeGameFiles(place, [{ path: 'a/link.glb', had: digestOf('linked'), want: hold('new') }]);
    expect(r.ok ? '' : r.error.message).toMatch(/symlink/);
    expect(read('elsewhere.glb')).toBe('linked');
    expect(holdFile(place, new TextEncoder().encode('cut sho'), digestOf('cut short')).ok).toBe(false);
  });
});
