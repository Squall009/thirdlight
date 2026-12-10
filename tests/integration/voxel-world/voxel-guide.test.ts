/**
 * The agent's guide `features/voxel/agents.md` run as written: its steps
 * are read from the page itself (each fenced block `json <tool> <step>` or
 * `http <step>`, in order), so the page and this test share one list and
 * the page cannot drift. Each step goes through the real MCP adapter (an
 * in-memory MCP client, the adapter's tool schema and envelopes) into a real
 * backend over HTTP, with only the page's `$…` values filled in as the page
 * says (the project's revision and start scene, an imported file's asset id,
 * the play's id).
 *
 * What runs in Node and what does not:
 * - every `tl_command` and `tl_content_query` step: in full (files on disk,
 *   the far cache, the plant tiles, the queries' answers checked below);
 * - Play (`tl_play_start`, `tl_play_stop`): the backend's side, the play
 *   built from the project (its content closure naming the world) and
 *   served under its locator, the world's manifest and plants read there as
 *   Play's page reads them, then stopped. With no browser here a registered
 *   authoring session stands in for the editor (the page's headless editor
 *   is a browser): no frame is drawn, nothing is simulated;
 * - Export: the admin route writes the build; its files hold the world's
 *   region files and plant tiles. It is not served or run here (the boot
 *   check runs an export with the backend stopped, in a browser).
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { VoxelWorlds } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { BackendClient } from '../../../packages/mcp-adapter/src/backend-client';
import { createMcpServer } from '../../../packages/mcp-adapter/src/server';
import { rockGlb, testTreeGlb } from '../../../tools/voxel-bench/prop-stamp-models';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PAGE = join(REPO, 'docs', 'manual', 'features', 'voxel', 'agents.md');
const ORIGIN = 'http://127.0.0.1:8561';
const PREVIEW = 'http://127.0.0.1:8562';
const TOKEN = 'guide-token';
const ADMIN = 'guide-admin-token';
const PROJECT = 'guide';

/** One step of the page: the tool it calls (or `http`), its name, and its body as written. */
interface GuideStep {
  readonly tool: string;
  readonly id: string;
  readonly body: string;
}

/** The page's steps in order: every fenced block whose info is `json <tool> <step>` or `http <step>`. */
function guideSteps(page: string): GuideStep[] {
  const out: GuideStep[] = [];
  for (const m of page.matchAll(/^```(json|http) (\S+)(?: (\S+))?\n([\s\S]*?)\n```$/gm)) {
    out.push(m[1] === 'http' ? { tool: 'http', id: m[2]!, body: m[4]! } : { tool: m[2]!, id: m[3] ?? '', body: m[4]! });
  }
  return out;
}

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let mcp: Client;
const closers: Array<() => Promise<void>> = [];

type Answer = { isError: boolean; body: Record<string, unknown>; text?: string };
const call = async (name: string, args: Record<string, unknown>): Promise<Answer> => {
  const res = (await mcp.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ type: string; text: string }> };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown>, ...(res.content[1] !== undefined ? { text: res.content[1].text } : {}) };
};

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-guide-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), exportRoot: join(root, 'exports'), engineRoot: REPO, authoringOrigin: ORIGIN, previewOrigin: PREVIEW, authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Guide').ok).toBe(true);
  // What the page asks to have before it starts: two models in the game folder.
  const props = join(backend._test.service.projectDir(PROJECT)!, 'assets', 'props');
  mkdirSync(props, { recursive: true });
  writeFileSync(join(props, 'rock.glb'), rockGlb([-1.5, 0, -1.5], [1.5, 2, 1.5], false, { min: [-1.5, 0, -1.5], max: [1.5, 2, 1.5] }));
  writeFileSync(join(props, 'tree.glb'), testTreeGlb({ kind: 'dense' }));
  const server = createMcpServer({ client: new BackendClient({ authoringOrigin: `http://127.0.0.1:${backend.portAuthoring}`, token: TOKEN }), projectId: PROJECT, clientId: 'voxel-guide' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  mcp = new Client({ name: 'voxel-guide', version: '1' });
  await mcp.connect(ct);
  closers.push(() => ct.close(), () => server.close());
}, 120_000);

afterAll(async () => {
  for (const c of closers) await c();
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

/** Every file under a folder, by its path from it. */
function filesUnder(dir: string, rel = ''): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name), `${rel}${e.name}/`) : [`${rel}${e.name}`]));
}

describe('the agent\'s voxel world guide, run as written', () => {
  it('tl_docs serves the page', async () => {
    const page = await call('tl_docs', { topic: 'features/voxel/agents' });
    expect(page.isError, JSON.stringify(page.body)).toBe(false);
    expect(page.text?.startsWith('# Build a voxel world through MCP')).toBe(true);
  });

  it('every step of the page, in order, through MCP against a real backend', async () => {
    const steps = guideSteps(readFileSync(PAGE, 'utf8'));
    // The page's sections: materials, the world, sculpt and paint, the house, the pond, the fog, the road, the rock, the trees, the reads, Play, export.
    expect(steps.map((s) => s.id)).toEqual(['material-turf', 'material-gravel', 'material-stone', 'material-plank', 'material-water', 'material-mist', 'create-world', 'world-object', 'sculpt-hill', 'paint-hilltop', 'house', 'dig-hollow', 'pond', 'fog', 'road', 'import-models', 'rock', 'dressing', 'turf-grows-woods', 'list-worlds', 'read-points', 'read-heights', 'read-plants', 'play', 'stop', 'export']);
    const answers = new Map<string, Answer | { status: number; json: Record<string, unknown> }>();
    let playSessionId = '';
    const project = async (): Promise<Record<string, unknown>> => (await call('tl_inspect', { target: 'project' })).body;
    /** A `$…` value as the page says to fill it in. */
    const fill = async (v: string): Promise<unknown> => {
      if (v === '$revision') return (await project())['revision'];
      if (v === '$sceneId') return ((await project())['scenes'] as Array<{ sceneId: string }> | undefined)?.[0]?.sceneId ?? 'scene-main';
      if (v === '$playSessionId') return playSessionId;
      if (v === '$projectId') return PROJECT;
      if (v.startsWith('$asset:')) {
        const listed = (await call('tl_content_query', { target: 'assets', limit: 50 })).body['assets'] as Array<Record<string, unknown>>;
        const file = v.slice('$asset:'.length);
        const a = listed.find((x) => JSON.stringify(x).includes(`/${file}"`) || JSON.stringify(x).includes(`"${file}"`));
        expect(a, `an asset for ${file} in ${JSON.stringify(listed).slice(0, 600)}`).toBeDefined();
        return a!['assetId'];
      }
      throw new Error(`the page uses ${v}, which it does not say how to fill in`);
    };
    const filled = async (x: unknown): Promise<unknown> => {
      if (typeof x === 'string' && x.startsWith('$')) return fill(x);
      if (Array.isArray(x)) return Promise.all(x.map(filled));
      if (typeof x === 'object' && x !== null) return Object.fromEntries(await Promise.all(Object.entries(x).map(async ([k, v]) => [k, await filled(v)] as const)));
      return x;
    };
    for (const step of steps) {
      if (step.tool === 'http') {
        const [method, path] = step.body.trim().split(/\s+/) as [string, string];
        const url = `http://127.0.0.1:${backend.portAuthoring}${path.replace('$projectId', PROJECT)}`;
        const r = await fetch(url, { method, headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: '{}' });
        const json = (await r.json()) as Record<string, unknown>;
        expect(r.status, `${step.id}: ${JSON.stringify(json).slice(0, 600)}`).toBe(200);
        answers.set(step.id, { status: r.status, json });
        continue;
      }
      if (step.tool === 'tl_play_start') {
        // No browser here: a registered authoring session stands in for the editor (or the headless one).
        const sessionId = `sess-${randomBytes(16).toString('hex')}`;
        const est = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/sessions`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ projectId: PROJECT, sessionId, clientInfo: { kind: 'browser', label: 'voxel-guide' } }) });
        expect(est.status, await est.clone().text()).toBe(200);
        const { wsToken } = (await est.json()) as { wsToken: string };
        const ws = new WebSocket(`ws://127.0.0.1:${backend.portAuthoring}/api/v1/ws?sessionId=${sessionId}&wsToken=${wsToken}`, { headers: { Origin: ORIGIN } });
        await new Promise<void>((done, fail) => {
          ws.on('open', () => done());
          ws.on('error', fail);
        });
        closers.unshift(async () => ws.close());
      }
      const args = (await filled(JSON.parse(step.body))) as Record<string, unknown>;
      const a = await call(step.tool, args);
      expect(a.isError, `${step.id}: ${JSON.stringify(a.body).slice(0, 800)}`).toBe(false);
      answers.set(step.id, a);
      // As the page says: the trees are in once the project answers no plant tile pending.
      if (step.id === 'turf-grows-woods') {
        let follow = (await project())['followUps'] as { plants: { pending: number; reports: unknown[] } };
        for (let i = 0; i < 600 && follow.plants.pending > 0; i++) {
          await new Promise((r) => setTimeout(r, 100));
          follow = (await project())['followUps'] as typeof follow;
        }
        expect(follow.plants.pending).toBe(0);
        answers.set('trees-in', { status: 200, json: follow.plants as unknown as Record<string, unknown> });
      }
      if (step.tool === 'tl_play_start') {
        playSessionId = String(a.body['playSessionId']);
        // Play's side of the backend: the world served under the play's locator, as Play's page reads it.
        const play = await playReads(a.body);
        answers.set('play-reads', { status: 200, json: play });
      }
    }
    const body = (id: string): Record<string, unknown> => {
      const a = answers.get(id)!;
      return 'body' in a ? a.body : a.json;
    };

    // The world and what was built on it.
    expect(body('create-world')).toMatchObject({ ok: true, world: 'vale', revision: 0 });
    expect(body('house')['voxels']).toBeDefined();
    const water = (body('pond')['voxels'] as Array<{ water: { bodies: Array<{ status: string; cells: number }> } }>).flatMap((v) => v.water.bodies);
    expect(water.map((b) => b.status)).toEqual(['filled']);
    expect(water[0]!.cells).toBeGreaterThan(0);
    const grown = (body('trees-in')['reports'] as Array<{ plants: number }>)[0]!;
    expect(grown.plants).toBeGreaterThan(0);

    // The reads.
    const listed = (body('list-worlds')['worlds'] as Array<Record<string, unknown>>).find((w) => w['world'] === 'vale')!;
    expect((listed['grids'] as Array<{ place: unknown }>).length).toBe(1);
    expect((listed['grids'] as Array<{ place: unknown }>)[0]!.place).not.toBeNull();
    expect(listed['overlay']).toBeGreaterThan(0);
    const [floor, rock, pond, hilltop, road] = body('read-points')['points'] as Array<{ cell: Record<string, unknown> | null; surface: Record<string, unknown> | null }>;
    // The house's ground floor is its own grid's surface.
    const houseGrid = (listed['grids'] as Array<{ id: number }>)[0]!.id;
    expect(floor!.surface, JSON.stringify(floor)).toMatchObject({ grid: houseGrid });
    // The rock's middle: a stamped prop cell, composed over the world's air.
    expect(rock!.cell, JSON.stringify(rock)).toMatchObject({ grid: 0, roleName: 'prop' });
    // The pond: its bed with water standing on it, at the body's level.
    expect((pond!.surface!['water'] as { top: number }).top).toBeCloseTo(-1, 6);
    // The hilltop painted gravel, over 0 m; the road's surface gravel.
    expect(hilltop!.surface).toMatchObject({ material: 2, roleName: 'terrain' });
    expect(hilltop!.surface!['height'] as number).toBeGreaterThan(1);
    expect(road!.surface).toMatchObject({ material: 2 });
    const heights = body('read-heights')['heights'] as { nx: number; nz: number; heights: Array<number | null> };
    expect(heights.nx * heights.nz).toBe(heights.heights.length);
    expect(heights.heights.filter((h) => h !== null).length).toBeGreaterThan(heights.heights.length / 2);
    const plants = (body('read-plants')['plants'] as Array<{ plants: unknown[] }>).reduce((n, t) => n + t.plants.length, 0);
    expect(plants).toBe(grown.plants);

    // Play: the world and its plants served under the play's locator.
    const play = body('play-reads');
    expect(play['world']).toBe('vale');
    expect(play['plants']).toBe(grown.plants);
    expect(body('stop')).toMatchObject({ ok: true });

    // The export: every file the world ships (its region files with the overlay laid in, the house's grid, its far cache) is in the build byte for byte (content files are named by their hash), and its plants.
    const out = join(root, 'exports', String(body('export')['outputDir']));
    const inBuild = new Set(filesUnder(out).map((f) => f.split('/').pop()));
    const shipped = await (backend._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds.shippedFiles(PROJECT, 'vale');
    expect(shipped.ok).toBe(true);
    if (!shipped.ok) return;
    expect(shipped.files.length).toBeGreaterThan(1);
    expect(shipped.grids?.length).toBe(1);
    expect(shipped.plants?.length).toBe(grown.plants);
    for (const f of [...shipped.files, ...(shipped.grids ?? []).flatMap((g) => g.files), ...(shipped.far?.files ?? [])]) expect(inBuild.has(createHash('sha256').update(readFileSync(f.path)).digest('hex')), f.name).toBe(true);
  }, 300_000);
});

/**
 * What Play's page reads of the world from the play's locator: its manifest and its plants. The locator is a secret
 * the start answer never names (the play's page is handed it): it is taken from the backend's own play content.
 */
async function playReads(started: Record<string, unknown>): Promise<Record<string, unknown>> {
  const set = backend._test.playContent.forPlay(String(started['playSessionId']));
  expect(set, JSON.stringify(started).slice(0, 600)).toBeDefined();
  expect([...set!.voxelWorlds]).toContain('vale');
  const contentId = set!.contentId;
  const base = `http://127.0.0.1:${backend.portPreview}/play-content/${contentId}/voxels/vale`;
  const info = (await (await fetch(base)).json()) as { ok: boolean; world: string; files: unknown[] };
  expect(info.ok, JSON.stringify(info).slice(0, 400)).toBe(true);
  expect(info.files.length).toBeGreaterThan(0);
  const tiles = (await (await fetch(`${base}/plants`)).json()) as { tiles: Array<{ plants: unknown[] }> };
  return { world: info.world, plants: tiles.tiles.reduce((n, t) => n + t.plants.length, 0) };
}
