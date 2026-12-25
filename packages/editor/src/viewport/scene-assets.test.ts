/** What the Scene view knows of the project's sprite sheets: read when an object shows one, another one once edited. */
import type { SpriteSheet } from '@thirdlight/project-model';
import { afterEach, describe, expect, it } from 'vitest';

import type { SessionClient } from '../session/client';
import { createSceneViewAssets, type SceneViewAssets } from './scene-assets';

const HERO: SpriteSheet = { spriteSheetFormat: 1, sheetId: 'hero', name: 'Hero', pixelsPerMetre: 16, pages: [{ color: 'page', normal: 'gone', size: [16, 16] }], frames: [], animations: [] };

/** A session that holds what `sheets` and `versions` say, and notes what is asked of it. */
function session() {
  const sheets = new Map<string, SpriteSheet>();
  const versions = new Map<string, number>();
  const absent = new Set<string>();
  const asked: string[] = [];
  const ask = async (ids: Iterable<string>): Promise<void> => void asked.push(...ids);
  const client = {
    catalog: { spriteSheet: (id: string) => sheets.get(id), ensureResources: (_: string, ids: Iterable<string>) => ask(ids), ensureAssets: ask, assetAbsent: (id: string) => absent.has(id) },
    content: { getAsset: (id: string) => (versions.has(id) ? { assetId: id } : undefined), resolveVersion: (id: string) => (versions.has(id) ? { version: versions.get(id) } : null) },
    assetByteResolver: () => async () => new Uint8Array(),
  } as unknown as SessionClient;
  return { client, sheets, versions, absent, asked };
}

let assets: SceneViewAssets | null = null;
afterEach(() => {
  assets?.dispose();
  assets = null;
});

describe("the Scene view's sprite sheets", () => {
  it('are read when a sprite shows one, then what its images are, and handed over once both are here', () => {
    const s = session();
    assets = createSceneViewAssets({ client: s.client, changed: () => undefined });
    expect([assets.sheetKey('hero'), assets.sprites.sheet('hero'), s.asked]).toEqual(['', undefined, ['hero', 'hero']]);
    s.sheets.set('hero', HERO);
    s.asked.length = 0;
    expect([assets.sheetKey('hero'), s.asked]).toEqual(['', ['gone', 'page']]);
    s.versions.set('page', 1);
    expect(assets.sheetKey('hero')).toBe('');
    // An image nobody has any more is known to be missing: the rest is drawn.
    s.absent.add('gone');
    expect(assets.sprites.sheet('hero')).toBe(HERO);
    expect(assets.sheetKey('hero')).not.toBe('');
  });

  it('are other ones once a sheet was edited or an image of it imported again', () => {
    const s = session();
    s.sheets.set('hero', HERO);
    s.versions.set('page', 1).set('gone', 1);
    assets = createSceneViewAssets({ client: s.client, changed: () => undefined });
    const first = assets.sheetKey('hero');
    expect(assets.sheetKey('hero')).toBe(first);
    s.versions.set('page', 2);
    const imported = assets.sheetKey('hero');
    expect(assets.sprites.textureKey!('page')).toBe('page@2');
    s.sheets.set('hero', { ...HERO, pixelsPerMetre: 32 });
    expect(new Set([first, imported, assets.sheetKey('hero')]).size).toBe(3);
  });
});
