/**
 * Sprite sheets in a project's content block, through the validator every
 * load and command takes: kept as written, refused by name when they are
 * wrong, open with their textures gone; and which of them a build ships.
 */
import { describe, expect, it } from 'vitest';

import { collectAssetRefsV3 } from './capture';
import { validateContentV4 } from './content';
import { assetUsers, startDrawSet } from './missing-files';
import { canonicalSpriteSheet, type SpriteSheet } from './sprite-sheet';
import { shippedSpriteSheets } from './sprite-sheet-use';

type Obj = Record<string, unknown>;

// A real project's records (the starter fixture's), so the block passes the checks of a load.
const SAMPLE = JSON.parse(
  Object.values(import.meta.glob('../../../fixtures/upgrade/starter-v3.json', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>)[0] as string,
) as { content: { assets: Obj[]; settings: Obj } };
const MODEL = SAMPLE.content.assets.find((a) => a['kind'] === 'model')!;
const VERSION = (MODEL['versions'] as Obj[])[0]!;
const texture = (assetId: string, width = 64, height = 64): Obj => ({
  ...MODEL,
  assetId,
  kind: 'texture',
  displayName: assetId,
  versions: [{ ...VERSION, importRecipe: { profile: 'image', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } }, metrics: { format: 'png', width, height, decodedBytes: width * height * 4 } }],
});

const sheet = (sheetId: string, color: string, more: Partial<SpriteSheet> = {}): SpriteSheet => ({
  spriteSheetFormat: 1,
  sheetId,
  name: sheetId,
  pixelsPerMetre: 32,
  pages: [{ color, size: [64, 64] }],
  frames: [['idle-0', 0, 0, 0, 32, 48]],
  animations: [{ name: 'idle', loop: true, steps: [[400]], directions: { front: ['idle-0'] } }],
  ...more,
});

function content(extra: Obj): Obj {
  return { assets: [], prefabs: [], behaviors: [], settings: {}, behaviorTrust: { entries: [] }, scenes: [{ sceneId: 'main', name: 'Main' }], startScenes: ['main'], ...extra };
}
function loaded(extra: Obj): Obj {
  const r = validateContentV4(content(extra));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.normalized as unknown as Obj;
}

const HERO = sheet('hero', 'hero-image', { palette: 'hero-colours', pages: [{ color: 'hero-image', size: [64, 64], normal: 'hero-normal' }] });
const GHOST = sheet('ghost', 'ghost-image');
const SPARE = sheet('spare', 'spare-image');
const IMAGES = ['ghost-image', 'hero-colours', 'hero-image', 'hero-normal', 'spare-image'].map((id) => texture(id));
const scene = (...sheets: string[]) => ({ sceneId: 'main', entities: sheets.map((s, i) => ({ id: `figure-${i}`, components: { sprite: { sheet: s, animation: 'idle' } } })) }) as never;

describe('sprite sheets in the content block', () => {
  it('are kept, by id, in canonical form', () => {
    const c = loaded({ spriteSheets: [HERO, GHOST], assets: IMAGES });
    expect(c['spriteSheets']).toEqual([canonicalSpriteSheet(GHOST), canonicalSpriteSheet(HERO)]);
    expect(loaded({ spriteSheets: [] })).not.toHaveProperty('spriteSheets');
  });

  it('a project opens with a sheet whose images are gone, and is refused one whose frames are wrong', () => {
    expect(loaded({ spriteSheets: [HERO] })['spriteSheets']).toHaveLength(1);
    const r = validateContentV4(content({ spriteSheets: [{ ...HERO, frames: [['idle-0', 0, 40, 0, 32, 48]] }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => `${e.path}: ${e.message}`)).toEqual(['/spriteSheets/0/frames/0: frame "idle-0" reaches past page 0: 40, 0 with 32 × 48 pixels, the page is 64 × 64']);
  });

  it('may have an address and labels: scripts load a sheet by them', () => {
    const c = loaded({ spriteSheets: [HERO], loadable: [{ kind: 'spritesheet', id: 'hero', address: 'figures/hero' }] });
    expect(c['loadable']).toEqual([{ kind: 'spritesheet', id: 'hero', address: 'figures/hero' }]);
  });
});

describe('which sheets a build ships', () => {
  const ids = (c: Obj, ...shown: string[]): string[] => shippedSpriteSheets(c, (scene(...shown) as { entities: [] }).entities).map((s) => s.sheetId);

  it('those a scene or a prefab shows, and those scripts may load', () => {
    const all = { spriteSheets: [GHOST, HERO, SPARE], assets: IMAGES };
    expect(ids(loaded(all))).toEqual([]);
    expect(ids(loaded(all), 'hero')).toEqual(['hero']);
    expect(ids(loaded({ ...all, loadable: [{ kind: 'spritesheet', id: 'ghost', labels: ['night'] }] }), 'hero')).toEqual(['ghost', 'hero']);
    const prefab = { ...all, prefabs: [{ prefabId: 'walker', entities: [{ components: { sprite: { sheet: 'spare' } } }] }] };
    expect(ids(prefab as Obj, 'hero')).toEqual(['hero', 'spare']);
  });

  it('with every image they name, and none of the others', () => {
    const c = loaded({ spriteSheets: [GHOST, HERO, SPARE], assets: IMAGES, loadable: [{ kind: 'spritesheet', id: 'ghost', labels: ['night'] }] });
    expect(collectAssetRefsV3(scene('hero'), c as never).map((r) => r.assetId)).toEqual(['ghost-image', 'hero-colours', 'hero-image', 'hero-normal']);
    // An image the project lacks ships nothing and stops no build.
    const gone = loaded({ spriteSheets: [HERO], assets: IMAGES.filter((a) => a['assetId'] !== 'hero-image') });
    expect(collectAssetRefsV3(scene('hero'), gone as never).map((r) => r.assetId)).toEqual(['hero-colours', 'hero-normal']);
  });

  it('a start scene draws its figures\' images, and a missing one names the sheet', () => {
    const c = loaded({ spriteSheets: [GHOST, HERO], assets: IMAGES });
    expect([...startDrawSet(c, [scene('hero')], ['main'])].sort()).toEqual(['hero-colours', 'hero-image', 'hero-normal']);
    expect(assetUsers(c, [scene('hero')], new Set(['hero-image', 'ghost-image']))).toEqual(
      new Map([
        ['hero-image', [{ kind: 'scene', id: 'main' }, { kind: 'spritesheet', id: 'hero' }]],
        ['ghost-image', [{ kind: 'spritesheet', id: 'ghost' }]],
      ]),
    );
  });
});
