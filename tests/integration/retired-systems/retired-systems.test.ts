/**
 * A project holding the formats the voxel world retired survives (format entry
 * H1), over HTTP against a real backend, on a copy of
 * tests/fixtures/retired-systems/ (made by its commands while they still made
 * them: retired-systems-make.ts): block layers with chunk files in both forms,
 * a prop's footprint, a terrain with its tile blobs, generated architecture, a
 * spline's terrain and scatter sections, block types, cell fields, a stamp, a
 * level kit, the four architecture graph kinds, a visual script reading block
 * layers and the two retired settings.
 *
 * It opens; Problems lists each kind with its objects (source
 * `retired-systems`); a save of an unrelated edit leaves every retired file
 * byte for byte as it was; an edit of a retired format is refused
 * `retired_format`, a removal is not, and deleting a block layer withdraws its
 * line; Play's build and an export succeed and hold none of it; the visual
 * script's compile names its node. Every removal of the retired code keeps it
 * green.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testTempBase } from '@thirdlight/backend/testing';
import { FakeEditor } from '../../../packages/backend/src/test-editor';
import { api, exportContentOf, mkSessionId, playContentOf, startBackend, upgrade, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { sendCommand, type CommandRoute } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const FIXTURE = join(REPO, 'tests', 'fixtures', 'retired-systems');
const PID = 'retired-0001';
const AUTH = 'auth-retired-systems';
type Json = Record<string, any>;

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
/** Every file under a folder, relative path → bytes digest. */
function filesOf(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const p = join(dir, name);
    if (statSync(p).isFile()) out.set(relative(dir, p), sha(readFileSync(p)));
  }
  return out;
}
/** The files only the retired formats use: chunk files, blobs, the kit's and the architecture graphs' resource files. */
const isRetiredFile = (rel: string): boolean => /\.blocks\//.test(rel) || rel.startsWith('sources/sha256/') || rel.startsWith('assets/kits/') || /^assets\/graphs\/fixture-/.test(rel);

describe('a project holding the retired level systems (real backend, a copy of the fixture)', () => {
  let tb: TestBackend;
  let exportRoot: string;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const captured = (): Json => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read as unknown as Json;
  };
  // The command route as the editor and MCP use it (tests/support/commands.ts builds the envelope).
  const route: CommandRoute = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Json };
  const ok = async (op: string, args: Json): Promise<Json> => {
    const r = await sendCommand(route, op, args, { clientId: 'retired-systems' });
    expect(r['ok'], `${op}: ${JSON.stringify(r).slice(0, 400)}`).toBe(true);
    return r as Json;
  };
  const refusal = async (op: string, args: Json): Promise<Json> => {
    const r = await sendCommand(route, op, args, { clientId: 'retired-systems' });
    expect(r['ok'], `${op}: ${JSON.stringify(r).slice(0, 400)}`).toBe(false);
    return r['error'] as Json;
  };
  const problems = async (): Promise<{ source: string; code: string; message: string }[]> => ((await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { problems: { source: string; code: string; message: string }[] }).problems;
  const retiredLines = async (): Promise<string[]> => (await problems()).filter((p) => p.code === 'retired_systems' && p.source === 'retired-systems').map((p) => p.message);
  const entity = (sceneId: string, name: string): Json => {
    const sc = (captured()['scenes'] as Json[]).find((s) => s['sceneId'] === sceneId)!;
    return (sc['entities'] as Json[]).find((e) => e['name'] === name)!;
  };
  /** Every retired value the project holds, by where it is. */
  const retiredValues = (): Json => {
    const r = captured();
    const out: Json = {};
    for (const sc of r['scenes'] as Json[]) {
      out[`${sc['sceneId']}/blocks`] = sc['blocks'];
      for (const e of sc['entities'] as Json[]) for (const k of ['blockLayer', 'blockFootprint', 'terrain', 'architecture']) if (e['components'][k] !== undefined) out[`${sc['sceneId']}/${e['id']}/${k}`] = e['components'][k];
      for (const e of sc['entities'] as Json[]) if (e['components']['spline'] !== undefined) out[`${sc['sceneId']}/${e['id']}/spline`] = [e['components']['spline']['terrain'], e['components']['spline']['scatter']];
    }
    const c = r['content'] as Json;
    for (const k of ['blockTypes', 'cellFields', 'blockStamps', 'kits']) out[k] = c[k];
    out['graphs'] = (c['graphs'] as Json[]).filter((g) => g['graphId'].startsWith('fixture-'));
    out['settings'] = [c['settings']['block_chunk_storage'], c['settings']['streaming_budget_mb']];
    return out;
  };

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-retired-export-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO, tokens: [{ token: AUTH, scope: `authoring:${PID}` }] });
    cpSync(FIXTURE, dir(), { recursive: true });
  }, 60_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('opens, with its chunk files in both forms and its retired data read as stored', async () => {
    const r = await api(`${tb.authUrl}/api/v1/sessions`, { body: { projectId: PID, sessionId: mkSessionId(), clientInfo: { kind: 'browser', label: 'retired-systems' } }, token: tb.adminToken });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const files = [...filesOf(dir()).keys()];
    expect(files.filter((f) => f.startsWith('scenes/scene-main.blocks/')).every((f) => f.endsWith('.json'))).toBe(true);
    expect(files.filter((f) => f.startsWith('scenes/scene-two.blocks/')).every((f) => f.endsWith('.bin'))).toBe(true);
    expect(files.filter((f) => /\.blocks\//.test(f))).toHaveLength(5);
    const scenes = captured()['scenes'] as Json[];
    const cells = (sid: string): number => ((scenes.find((s) => s['sceneId'] === sid)!['blocks'] as Json[])[0]!['chunks'] as unknown[]).length;
    expect([cells('scene-main'), cells('scene-two')]).toEqual([3, 2]);
    expect(entity('scene-main', 'Hills')['components']['terrain']['tiles'][0]['data']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('lists each retired kind in Problems, naming its objects, the voxel chapter and that its data is kept', async () => {
    const lines = await retiredLines();
    const blocks = entity('scene-main', 'Ground blocks')['id'];
    const upper = entity('scene-two', 'Upper blocks')['id'];
    const expected: [RegExp, string][] = [
      [/^Block layers were removed with the voxel world \(scene "scene-main", 1 object\)/, blocks],
      [/^Block layers were removed with the voxel world \(scene "scene-two", 1 object\)/, upper],
      [/^Block footprints were removed/, entity('scene-main', 'Hut')['id']],
      [/^Heightfield terrain was removed/, entity('scene-main', 'Hills')['id']],
      [/^Generated architecture was removed/, entity('scene-main', 'Walls')['id']],
      [/^Spline terrain and scatter sections were removed/, entity('scene-main', 'Road')['id']],
      [/^Block types were removed .*\(2 entries\)/, 'stone, wall'],
      [/^Block cell fields were removed/, 'marked'],
      [/^Block stamps were removed/, 'pillar'],
      [/^Level kits were removed/, 'fixture-kit'],
      [/^Generated architecture's architecture-style graphs/, 'fixture-style'],
      [/^Generated architecture's architecture-preset graphs/, 'fixture-preset'],
      [/^Generated architecture's room-program graphs/, 'fixture-program'],
      [/^Generated architecture's furnishing-set graphs/, 'fixture-furnishing'],
      [/^Settings of the removed block layers and world streaming/, 'block_chunk_storage, streaming_budget_mb'],
      [/^Visual scripts hold nodes of block layers/, 'grid-reader'],
    ];
    expect(lines, lines.join('\n')).toHaveLength(expected.length);
    for (const [head, names] of expected) {
      const line = lines.find((l) => head.test(l));
      expect(line, `${head} in\n${lines.join('\n')}`).toBeDefined();
      expect(line!.endsWith(names), line).toBe(true);
      expect(line).toContain('data kept as stored');
      expect(line).toContain('tl_docs "features/voxel/index"');
      expect(line!.length).toBeLessThanOrEqual(256);
    }
    for (const l of lines.slice(0, 6)) expect(l).toMatch(/nothing draws or collides|the footprints do nothing|the sections do nothing/);
  });

  it('a save of an unrelated edit leaves every retired file byte for byte, and the retired data as it was', async () => {
    const before = filesOf(dir());
    const values = retiredValues();
    // One edit in each scene (one with a footprint on it) and one in the content.
    await ok('updateEntity', { entityId: entity('scene-main', 'Hut')['id'], name: 'Hut renamed' });
    await ok('createEntity', { sceneId: 'scene-two', kind: 'box', name: 'Crate', transform: { position: [2, 2, 2] }, box: { size: [1, 1, 1] } });
    await ok('setMaterial', { material: { materialId: 'fixture-plain', name: 'Plain', shader: 'standard', params: {}, textures: {} } });
    // A spline edit that keeps its retired sections as they are.
    const road = entity('scene-main', 'Road');
    await ok('setComponent', { entityId: road['id'], component: 'spline', value: { ...road['components']['spline'], width: 5 } });
    const after = filesOf(dir());
    const retired = [...before.keys()].filter(isRetiredFile);
    expect(retired.length).toBeGreaterThanOrEqual(11);
    for (const f of retired) expect(after.get(f), f).toBe(before.get(f));
    // The scene files were written (the edit is on disk), their retired values the same.
    expect(after.get('scenes/scene-main.json')).not.toBe(before.get('scenes/scene-main.json'));
    expect(after.get('scenes/scene-two.json')).not.toBe(before.get('scenes/scene-two.json'));
    const now = retiredValues();
    for (const k of Object.keys(values)) expect(now[k], k).toEqual(values[k]);
  });

  it('refuses every edit of a retired format (retired_format), and allows its removal', async () => {
    const blocks = entity('scene-main', 'Ground blocks');
    const hills = entity('scene-main', 'Hills');
    const road = entity('scene-main', 'Road');
    const refusals: [string, Json][] = [
      ['setComponent', { entityId: hills['id'], component: 'terrain', value: { ...hills['components']['terrain'], heightRange: [-9, 9] } }],
      ['setComponent', { entityId: blocks['id'], component: 'blockLayer', value: { ...blocks['components']['blockLayer'], cellSize: [2, 1, 2] } }],
      ['editBlocks', { entityId: blocks['id'], edits: [{ kind: 'fill', box: [0, 1, 0, 1, 2, 1], cell: { block: 'stone' } }] }],
      ['editTerrain', { entityId: hills['id'], kind: 'raise', dabs: [[4, 24]], radius: 2, strength: 1 }],
      ['setComponent', { entityId: road['id'], component: 'spline', value: { ...road['components']['spline'], terrain: { falloff: 5 } } }],
      ['createEntity', { sceneId: 'scene-two', kind: 'group', name: 'New layer', components: { blockLayer: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [4, 4, 4] } } } }],
      ['setBlockType', { block: { blockId: 'moss', name: 'Moss', variants: [{ color: '#447744' }], shape: 'full' } }],
      ['setKit', { kit: { kitId: 'fixture-kit', name: 'Renamed kit', blockTypes: ['wall'] } }],
      ['setGraph', { graph: { graphId: 'fixture-style-2', kind: 'architecture-style', name: 'Another', graph: { nodes: [{ id: 'outline', type: 'outline', position: [0, 0] }, { id: 'output', type: 'output', position: [780, 0] }], edges: [] } } }],
      ['setSettings', { settings: { block_chunk_storage: 0 } }],
      ['graphEdit', { owner: { kind: 'behavior', id: 'grid-reader' }, ops: [{ op: 'addNodes', nodes: [{ id: 'layers', type: 'api.grid.layers', position: [0, 200] }] }] }],
    ];
    for (const [op, args] of refusals) {
      const e = await refusal(op, args);
      expect(e['code'], `${op} ${JSON.stringify(e).slice(0, 300)}`).toBe('retired_format');
      expect(e['message']).toContain('features/voxel/index');
    }
    // Removing is allowed: a footprint off its prop, a block type, a graph.
    await ok('setComponent', { entityId: entity('scene-main', 'Hut renamed')['id'], component: 'blockFootprint', value: null });
    await ok('deleteBlockType', { blockId: 'wall' });
    await ok('deleteGraph', { graphId: 'fixture-program' });
    const lines = await retiredLines();
    expect(lines.some((l) => l.startsWith('Block footprints'))).toBe(false);
    expect(lines.some((l) => l.startsWith("Generated architecture's room-program"))).toBe(false);
    expect(lines.find((l) => l.startsWith('Block types'))).toMatch(/\(1 entry\).*stone$/);
  });

  it('deleting a block-layer object withdraws its line', async () => {
    const id = entity('scene-two', 'Upper blocks')['id'];
    expect((await retiredLines()).some((l) => l.includes('scene "scene-two"'))).toBe(true);
    await ok('deleteEntity', { entityId: id });
    const lines = await retiredLines();
    expect(lines.some((l) => l.includes('scene "scene-two"'))).toBe(false);
    expect(lines.some((l) => l.startsWith('Block layers were removed with the voxel world (scene "scene-main"'))).toBe(true);
    // Its cells went with it: the scene holds no chunk files any more.
    expect([...filesOf(dir()).keys()].some((f) => f.startsWith('scenes/scene-two.blocks/'))).toBe(false);
  });

  it("Play's build and an export succeed and hold none of the retired formats", async () => {
    const tiles = [...filesOf(join(dir(), 'sources', 'sha256')).keys()];
    expect(tiles.length).toBeGreaterThan(0);
    const holdsNone = (text: string, where: string): void => {
      for (const word of ['"blockLayer"', '"blockFootprint"', '"terrain"', '"architecture"', '"blockTypes"', '"cellFields"', '"architectureStyles"', '"blocks"', 'block_chunk_storage', 'streaming_budget_mb', 'fixture-style', 'fixture-kit']) expect(text.includes(word), `${word} in ${where}`).toBe(false);
      for (const t of tiles) expect(text.includes(t), `tile ${t} in ${where}`).toBe(false);
    };
    // The export: every file it wrote.
    const r = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const out = join(exportRoot, String((r.json as Json)['outputDir']));
    const content = exportContentOf(out) as unknown as Json;
    expect(content['blockTypes']).toBeUndefined();
    expect(content['cellFields']).toBeUndefined();
    expect(content['architectureStyles']).toBeUndefined();
    for (const f of filesOf(out).keys()) if (!/\.(js|wasm|map)$/.test(f)) holdsNone(readFileSync(join(out, f), 'latin1'), `export ${f}`);
    for (const t of tiles) expect(filesOf(out).has(`content/sha256/${t}`)).toBe(false);
    // Its report lists what it left out.
    expect(((r.json as Json)['warnings'] as Json[]).filter((w) => w['code'] === 'retired_systems').length).toBeGreaterThan(5);

    // Play: an editor attached, its build read whole.
    const sid = mkSessionId();
    const est = await api(`${tb.authUrl}/api/v1/sessions`, { body: { projectId: PID, sessionId: sid, clientInfo: { kind: 'browser', label: 'retired-play' } }, token: AUTH });
    expect(est.status, JSON.stringify(est.json).slice(0, 400)).toBe(200);
    const ws = await upgrade(tb, sid, String((est.json as Json)['wsToken']));
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    const editor = new FakeEditor(ws);
    try {
      const p = await api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: AUTH });
      expect(p.status, JSON.stringify(p.json).slice(0, 400)).toBe(200);
      const psid = (p.json as { playSessionId: string }).playSessionId;
      const started = await editor.waitForEvent('play.started');
      holdsNone(JSON.stringify(started['snapshot']), 'the Play snapshot');
      const played = playContentOf(tb, psid) as unknown as Json;
      expect(played['blockTypes']).toBeUndefined();
      holdsNone(JSON.stringify(played), 'the Play content');
      const set = tb.backend._test.playContent.forPlay(psid)!;
      for (const [path, a] of set.artifacts) if ('bytes' in a && !path.endsWith('.js')) holdsNone(new TextDecoder('latin1').decode(a.bytes as Uint8Array), `Play ${path}`);
    } finally {
      editor.close();
    }
  }, 120_000);

  it("the visual script's compile fails, naming the node that read block layers", async () => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/behaviors/source`, { body: { check: true, graph: true, behaviorId: 'grid-reader' }, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const body = r.json as Json;
    expect(body['compiled']).toBe(false);
    const d = (body['diagnostics'] as Json[]).find((x) => x['nodeId'] === 'top');
    expect(d, JSON.stringify(body)).toBeDefined();
    expect(d!['message']).toContain('"api.grid.columnTop" reads block layers');
    // The script keeps the node.
    const kept = ((captured()['content'] as Json)['behaviors'] as Json[]).find((b) => b['behaviorId'] === 'grid-reader')!;
    expect((kept['graph']['nodes'] as Json[]).map((n) => n['type'])).toContain('api.grid.columnTop');
  });
});
