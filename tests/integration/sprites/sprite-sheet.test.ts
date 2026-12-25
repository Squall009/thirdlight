/**
 * Sprite sheets over HTTP against a real backend, from an image to a build:
 *
 * - a sheet is made of an imported image and cut into frames by one command,
 *   stands in its own file, and is read back from the project index;
 * - an edit of one step is undone and redone, and its change is only what
 *   differs; the command sent again after a crash answers what it did and does
 *   nothing twice;
 * - a sheet file put into the game folder comes in whole, as one undo step;
 * - Problems names an image the project lacks and one drawn in another
 *   shape, and lets go of both once they are mended;
 * - an object shows it by its `sprite` component; a sheet an object shows or
 *   a script names is not deleted;
 * - an animator's states play its animations on an object that shows it (and
 *   on no model), its graph is edited like a model's, and what the states and
 *   a timeline's keys name and the sheet lacks is a line in Problems;
 * - a build holds the sheet a script may load, with its image as it was
 *   imported, and leaves one nothing uses at home.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import { createBehaviorCompiler } from '@thirdlight/behavior-build';
import { buildContentClosureM3 } from '@thirdlight/exporter';
import { canonicalSpriteSheet, readRuntimeContentSync, shippedSpriteSheets, type SpriteSheet } from '@thirdlight/project-model';
import { openWorkspaceService } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { newAnimatorController, spriteMotions } from '../../../packages/editor/src/ui/animator/parts';
import { commandEnvelope } from '../../support/commands';
import { makePng } from '../../support/png-make';

const PID = 'demo-0001';
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** What the sheet check reports (a refused command has its own rows in the same log). */
const SHEET_CODES = ['sprite_texture_missing', 'sprite_page_changed', 'sprite_map_size', 'sprite_frames_close', 'sprite_picture_missing'];

/** Four figures of 16 × 16 pixels in a row, each another colour. */
const HERO = makePng(64, 16, (x, y) => [40 * (x >> 4), 200, 90, y > 1 && (x & 15) > 2 && (x & 15) < 13 ? 255 : 0]);

/** The sheet as a hand would write it: the page without a size, the frames still to be cut. */
const bare = { spriteSheetFormat: 1, sheetId: 'hero', name: 'Hero', pixelsPerMetre: 16, pages: [{ color: 'hero-image' }], frames: [], animations: [] };
const walk = (ms: number) => ({ name: 'walk', loop: true, steps: [[ms, 'step'], [90]], directions: { right: ['f-0-0', 'f-0-1'], left: { mirror: 'right' } } });

describe('sprite sheets over HTTP', () => {
  let tb: TestBackend;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const captured = () => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read;
  };
  const post = async (path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> =>
    (await api(`${tb.authUrl}/api/v1/projects/${PID}/${path}`, { body, token: tb.adminToken, origin: null })) as { status: number; json: Record<string, unknown> };
  const send = (op: string, args: Record<string, unknown>, revision = captured().revision) => post('commands', commandEnvelope(op, PID, revision, args, 'sprites-test'));
  const ok = async (op: string, args: Record<string, unknown>, revision?: number): Promise<Record<string, unknown>> => {
    const r = await send(op, args, revision);
    expect(r.status, `${op}: ${JSON.stringify(r.json).slice(0, 800)}`).toBe(200);
    return r.json;
  };
  const sheets = async (): Promise<Record<string, SpriteSheet>> => {
    const r = await post('commands', { op: 'queryIndex', projectId: PID, args: { kind: 'spritesheet', records: true, refs: false } });
    return Object.fromEntries((r.json['entries'] as { id: string; record: SpriteSheet }[]).map((e) => [e.id, e.record]));
  };
  const put = (rel: string, bytes: Uint8Array | string): void => {
    const file = join(dir(), ...rel.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    // Older than the file check's settling time: it is not still being written.
    const then = (Date.now() - 60_000) / 1000;
    utimesSync(file, then, then);
  };
  /** The sheet check's rows, once `settled` holds of them (it runs a moment after a change). */
  const problems = async (settled: (rows: string[]) => boolean, codes: readonly string[] = SHEET_CODES): Promise<string[]> => {
    let rows: string[] = [];
    for (let i = 0; i < 200; i++) {
      const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null });
      rows = (r.json as { problems: { code: string; message: string }[] }).problems.filter((p) => codes.includes(p.code)).map((p) => `${p.code}: ${p.message}`);
      if (settled(rows)) return rows;
      await new Promise((res) => setTimeout(res, 25));
    }
    return rows;
  };

  beforeAll(async () => {
    tb = await startBackend();
    put('assets/figures/hero-image.png', HERO);
    await ok('importAssets', { folder: 'assets/figures' });
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('is made of an image, cut by a grid in one command, and stands in a file of its own', async () => {
    await ok('setSpriteSheet', { sheet: bare });
    // The page took its image's size.
    expect((await sheets())['hero']!.pages).toEqual([{ color: 'hero-image', size: [64, 16] }]);
    await ok('editSpriteSheet', { sheetId: 'hero', grid: { cell: [16, 16], name: 'f' }, animations: [walk(120)] });
    const sheet = (await sheets())['hero']!;
    expect(sheet.frames).toEqual([['f-0-0', 0, 0, 0, 16, 16], ['f-0-1', 0, 16, 0, 16, 16], ['f-0-2', 0, 32, 0, 16, 16], ['f-0-3', 0, 48, 0, 16, 16]]);
    expect(canonicalSpriteSheet(sheet)).toEqual(sheet);
    const file = join(dir(), 'assets', 'sprites', 'hero.spritesheet.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ tlresource: 1, kind: 'spritesheet', id: 'hero', data: sheet });
    // What it needs is refused by name, with the project as it was.
    const past = await send('editSpriteSheet', { sheetId: 'hero', frames: [['wide', 0, 56, 0, 16, 16]] });
    expect(past.json).toMatchObject({ ok: false, error: { code: 'field_value', message: expect.stringContaining('frame "wide" reaches past page 0') } });
    const newer = await send('setSpriteSheet', { sheet: { ...bare, spriteSheetFormat: 2 } });
    expect(newer.json).toMatchObject({ ok: false, error: { code: 'sprite_sheet_format_unsupported' } });
    expect((await sheets())['hero']).toEqual(sheet);
  });

  it('undoes and redoes an edit of one step by what it changed; sent again after a crash it does nothing twice', async () => {
    const before = (await sheets())['hero']!;
    await ok('editSpriteSheet', { sheetId: 'hero', animations: [walk(75)] });
    const after = (await sheets())['hero']!;
    expect(after.animations[0]!.steps).toEqual([[75, 'step'], [90]]);
    expect(after.frames).toEqual(before.frames);
    const undone = await ok('undo', {});
    // The way back carries the one animation, not the sheet.
    expect(undone['change']).toEqual({ type: 'editSpriteSheet', sheetId: 'hero', patch: { animations: before.animations } });
    expect((await sheets())['hero']).toEqual(before);
    await ok('redo', {});
    expect((await sheets())['hero']).toEqual(after);

    // As after a crash: the files as they stand, opened by another backend, and the command sent again.
    const again = commandEnvelope('editSpriteSheet', PID, captured().revision, { sheetId: 'hero', name: 'The hero' }, 'sprites-test');
    const first = await post('commands', again);
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    await tb.backend._test.service.flushed();
    const root = mkdtempSync(join(testTempBase(), 'tl-sprites-'));
    cpSync(dir(), join(root, 'projects', PID), { recursive: true, filter: (f) => !f.includes('.thirdlight') });
    const other = openWorkspaceService({ root, backendId: `tb-${'cd'.repeat(16)}` });
    expect(other.runCommand(again)).toMatchObject({ ok: true, duplicated: true, revision: first.json['revision'], change: { type: 'editSpriteSheet', sheetId: 'hero', patch: { name: 'The hero' } } });
    other.close();
    rmSync(root, { recursive: true, force: true });
    expect((await sheets())['hero']).toEqual({ ...after, name: 'The hero' });
  });

  it('takes in a whole sheet file put into the game folder, as one undo step', async () => {
    const villain = canonicalSpriteSheet({ ...(await sheets())['hero']!, sheetId: 'villain', name: 'Villain' });
    put('figures/villain.spritesheet.json', JSON.stringify({ tlresource: 1, kind: 'spritesheet', id: 'villain', data: villain }));
    put('figures/torn.spritesheet.json', JSON.stringify({ tlresource: 1, kind: 'spritesheet', id: 'torn', data: { ...villain, sheetId: 'torn', animations: [{ ...walk(1), directions: { front: ['f-0-0', 'gone'] } }] } }));
    const check = await post('content/files/check', {});
    const found = (check.json['check'] as { resources: { adopted: unknown[]; problems: { path: string; message?: string }[] } }).resources;
    expect(found.adopted).toEqual([{ kind: 'spritesheet', id: 'villain', path: 'figures/villain.spritesheet.json' }]);
    expect(found.problems.map((p) => p.path)).toEqual(['figures/torn.spritesheet.json']);
    expect((await sheets())['villain']).toEqual(villain);
    await ok('undo', {});
    expect(Object.keys(await sheets())).toEqual(['hero']);
    expect(existsSync(join(dir(), 'figures', 'villain.spritesheet.json'))).toBe(false);
    await ok('redo', {});
    expect((await sheets())['villain']).toEqual(villain);
  });

  it('lists an image the project lacks, and one of another shape, until they are mended', async () => {
    expect(await problems((r) => r.length === 0)).toEqual([]);
    await ok('editSpriteSheet', { sheetId: 'villain', pages: [{ color: 'gone', size: [64, 16] }] });
    const missing = await problems((r) => r.length > 0);
    expect(missing).toEqual([expect.stringMatching(/^sprite_texture_missing: .*Villain.*gone/)]);
    // Cut for a page of another shape than the image has.
    await ok('editSpriteSheet', { sheetId: 'villain', pages: [{ color: 'hero-image', size: [64, 32] }] });
    const changed = await problems((r) => r.some((m) => m.startsWith('sprite_page_changed')));
    expect(changed).toEqual([expect.stringMatching(/^sprite_page_changed: .*Villain.*64 × 32.*64 × 16/)]);
    // A line goes with its sheet, also with one that is deleted among many things at once.
    await ok('deleteResources', { items: [{ kind: 'spritesheet', id: 'villain' }] });
    expect(await problems((r) => r.length === 0)).toEqual([]);
    await ok('undo', {});
    expect(await problems((r) => r.length > 0)).toEqual(changed);
    await ok('undo', {});
    await ok('undo', {});
    expect(await problems((r) => r.length === 0)).toEqual([]);
    // Nobody takes the image from under its sheets.
    expect((await send('deleteAsset', { assetId: 'hero-image' })).json).toMatchObject({ ok: false, error: { code: 'reference_in_use', assetId: 'hero-image', message: expect.stringContaining('2 references') } });
  });

  it('is shown by an object: its sprite is refused by what is wrong, a picture the sheet lacks is a line in Problems, and a sheet in use stays', async () => {
    const place = (sprite: Record<string, unknown>, more: Record<string, unknown> = {}) => send('createEntity', { kind: 'group', name: 'Guard', sceneId: captured().scene.sceneId, components: { sprite, ...more } });
    const refused = async (sprite: Record<string, unknown>, more?: Record<string, unknown>) => ((await place(sprite, more)).json['error'] as { code: string; path?: string; message: string }) ?? {};
    expect(await refused({ sheet: 'nobody' })).toMatchObject({ message: expect.stringContaining('sprite sheet') });
    expect(await refused({ sheet: 'hero', animation: 'walk', frame: 'f-0-0' })).toMatchObject({ message: expect.stringContaining('plays an animation or shows one frame') });
    expect(await refused({ sheet: 'hero', speed: 11 })).toMatchObject({ message: 'speed is from 0 to 10' });
    expect(await refused({ sheet: 'hero' }, { box: { size: [1, 1, 1], material: { color: '#ffffff' } } })).toHaveProperty('code');

    const made = await place({ sheet: 'hero', animation: 'walk', direction: 'movement', tint: '#FF8800' });
    expect(made.status, JSON.stringify(made.json).slice(0, 600)).toBe(200);
    const guard = () => captured().scene.entities.find((e) => e.name === 'Guard')!;
    const sprite = () => (guard().components as { sprite?: unknown }).sprite;
    expect(sprite()).toEqual({ sheet: 'hero', animation: 'walk', direction: 'movement', tint: '#ff8800' });

    // A picture the sheet does not have opens and saves: it is said once, however many objects ask for it.
    await ok('setComponent', { entityId: guard().id, component: 'sprite', value: { sheet: 'hero', animation: 'dance' } });
    expect((await place({ sheet: 'hero', animation: 'dance' })).status).toBe(200);
    const lacks = await problems((r) => r.some((m) => m.includes('1 more object')));
    expect(lacks).toEqual([expect.stringMatching(/^sprite_picture_missing: .*The hero.*no animation "dance".*"Guard".*1 more object/)]);
    await ok('undo', {});
    await ok('undo', {});
    expect(await problems((r) => r.length === 0)).toEqual([]);
    expect(sprite()).toEqual({ sheet: 'hero', animation: 'walk', direction: 'movement', tint: '#ff8800' });

    const kept = await send('deleteSpriteSheet', { sheetId: 'hero' });
    expect(kept.json).toMatchObject({ ok: false, error: { code: 'reference_in_use', sheetId: 'hero', message: expect.stringContaining('sprite sheet "hero" is still used (1 reference') } });
    await ok('deleteEntity', { entityId: guard().id });
    await ok('deleteSpriteSheet', { sheetId: 'hero' });
    await ok('undo', {});
    await ok('undo', {});
    expect(sprite()).toMatchObject({ sheet: 'hero' });
    expect(Object.keys(await sheets())).toEqual(['hero', 'villain']);
    // The object is what ships it (below, an address does).
    expect(shippedSpriteSheets(captured().content, captured().scene.entities).map((s) => s.sheetId)).toEqual(['hero']);
    await ok('deleteEntity', { entityId: guard().id });
  });

  it('is played by an animator and by a timeline: each on the objects it fits, their names checked against the sheet', async () => {
    const plays = (id: string, animation: string) => ({ id, name: id, motion: { kind: 'sprite', animation }, speed: 1, loop: true });
    const moves = { controllerId: 'moves', name: 'Moves', parameters: [{ name: 'speed', type: 'float', default: 0 }], states: [plays('go', 'walk'), plays('rest', 'sleep')], transitions: [{ from: 'go', to: 'rest', conditions: [{ parameter: 'speed', op: 'less', value: 0.1 }], duration: 0 }], entry: 'go', events: [] };
    const faded = await send('setAnimator', { controller: { ...moves, transitions: [{ ...moves.transitions[0]!, duration: 0.2 }] } });
    expect(faded.json).toMatchObject({ ok: false, error: { message: expect.stringContaining('duration') } });
    // What the editor's Create makes of the sheet, too.
    const made = newAnimatorController(false, 'made', 'Made', spriteMotions((await sheets())['hero']!));
    await ok('setAnimator', { controller: made as unknown as Record<string, unknown> });
    await ok('deleteAnimator', { controllerId: 'made' });
    await ok('setAnimator', { controller: moves });
    const place = (name: string, components: Record<string, unknown>) => send('createEntity', { kind: 'group', name, sceneId: captured().scene.sceneId, components });
    const animator = { controller: 'moves' };
    expect((await place('Guard', { sprite: { sheet: 'hero' }, animator })).status).toBe(200);
    const guard = captured().scene.entities.find((e) => e.name === 'Guard')!.id;
    // A controller of a sprite has nothing to play on an object without one, and a model's none on a sprite.
    expect((await place('Bare', { animator })).json).toMatchObject({ ok: false, error: { code: 'component_missing' } });
    const clip = { ...moves, states: [{ ...plays('go', ''), motion: { kind: 'clip', clip: { assetId: 'hero-image', clip: 'run', duration: 1 } } }], transitions: [] };
    expect((await send('setAnimator', { controller: clip })).json).toMatchObject({ ok: false });

    // The graph: a new state and a wire to it, one undo.
    const kinds = (await post('commands', { op: 'queryGameConfig', projectId: PID, args: { descriptors: true } })).json['graphKinds'] as Record<string, unknown>;
    expect(kinds).toHaveProperty('animator-sprite');
    await ok('graphEdit', { owner: { kind: 'animator', id: 'moves' }, ops: [{ op: 'addNodes', nodes: [{ id: 'dance', type: 'sprite', position: [600, 0], data: { animation: 'dance', loop: false } }] }, { op: 'connect', edges: [{ id: 'e1', from: { node: 'go', port: 'out' }, to: { node: 'dance', port: 'in' } }] }] });
    const stored = () => captured().content!.animators!.find((c) => c.controllerId === 'moves')!;
    expect(stored().states.map((s) => s.motion)).toContainEqual({ kind: 'sprite', animation: 'dance' });
    expect(stored().transitions).toContainEqual({ from: 'go', to: 'dance', conditions: [], duration: 0, exitTime: 1 });

    // What the sheet lacks: the states' animations at once, a timeline's when it is made.
    const lacks = await problems((r) => r.length >= 2);
    expect(lacks).toEqual([expect.stringMatching(/no animation "sleep", which the animator "Moves" of "Guard"/), expect.stringMatching(/no animation "dance", which the animator "Moves" of "Guard"/)]);
    await ok('setTimeline', { timeline: { timelineId: 'intro', name: 'Intro', duration: 2, slots: [{ name: 'hero', entity: guard }], tracks: [{ trackId: 'figure', type: 'sprite', target: 'hero', keys: [{ time: 0, direction: 'left' }, { time: 1, animation: 'bow' }] }] } });
    expect((await problems((r) => r.length >= 3)).filter((m) => m.includes('timeline'))).toEqual([expect.stringMatching(/no animation "bow", which the timeline "Intro" with "Guard"/)]);
    for (const back of ['setTimeline', 'graphEdit']) await ok('undo', { }).then((r) => expect(r, back).toHaveProperty('change'));
    await ok('setAnimator', { controller: { ...moves, states: [plays('go', 'walk'), plays('rest', 'walk')] } });
    expect(await problems((r) => r.length === 0)).toEqual([]);
    await ok('deleteEntity', { entityId: guard });
    await ok('deleteAnimator', { controllerId: 'moves' });
  });

  it('is not deleted while a script names it, and a script naming one that would not ship is a line in Problems', async () => {
    await ok('setScriptLibrary', { libraryId: 'costumes', name: 'Costumes', files: [{ path: 'src/index.ts', text: 'export const RED = "villain";\n' }] });
    const named = await problems((r) => r.length > 0, ['script_names_unloadable_asset']);
    expect(named).toEqual([expect.stringMatching(/A script names a sprite sheet that isn't loadable: "villain" \(library costumes/)]);
    expect((await send('deleteSpriteSheet', { sheetId: 'villain' })).json).toMatchObject({ ok: false, error: { code: 'reference_in_use', message: expect.stringContaining('library costumes') } });
    await ok('undo', {});
    await ok('deleteSpriteSheet', { sheetId: 'villain' });
    await ok('undo', {});
  });

  it('ships the sheet a script may load, its image untouched, and leaves out one nothing uses', async () => {
    const build = async () => {
      const c = captured();
      const built = await buildContentClosureM3({ service: tb.backend._test.service, compiler: createBehaviorCompiler() as never, projectId: PID, revision: c.revision, capturedAt: '2026-09-30T00:00:00Z', scene: c.scene, content: c.content, ...(c.scenes !== undefined ? { scenes: c.scenes, startScenes: c.startScenes ?? [] } : {}) });
      if (!built.ok) throw new Error(JSON.stringify(built.error));
      const files = new Map(built.closure.contentFileArtifacts.map((a) => [a.path, a.bytes]));
      const content = readRuntimeContentSync(JSON.parse(new TextDecoder().decode(built.closure.manifestBytes)), (p) => files.get(p) ?? null) as unknown as { spriteSheets?: SpriteSheet[]; loadable?: { kind: string; id: string }[] };
      return { content, images: built.closure.assetArtifacts.map((a) => sha(a.bytes)) };
    };
    const none = await build();
    expect(none.content.spriteSheets).toBeUndefined();
    expect(none.images).toEqual([]);
    await ok('setAddress', { kind: 'spritesheet', id: 'hero', address: 'figures/hero' });
    const one = await build();
    expect(one.content.spriteSheets).toEqual([(await sheets())['hero']]);
    expect(one.content.loadable).toContainEqual(expect.objectContaining({ kind: 'spritesheet', id: 'hero', address: 'figures/hero' }));
    // The very bytes imported: a sprite's image is not made into a compressed one.
    expect(one.images).toEqual([sha(HERO)]);
  }, 60_000);
});
