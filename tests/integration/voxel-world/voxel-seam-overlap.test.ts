/**
 * Material seams with no winner rule, over HTTP against a real backend in
 * Node with a voxel world on disk: a wainscot wall (one wall material under
 * another) whose two materials' kits both fill the horizontal seam slot is
 * named in the project's Problems (`voxel_seam_overlap`: the two materials,
 * their kits and a place on the seam), the line withdrawn once a stroke
 * makes one material run on, named again when a stroke brings the seam back,
 * and withdrawn once one kit leaves the slot. Kits whose materials never
 * meet, or of which only one fills the slot, give no line. What each pass
 * reads is counted: the whole world (every chunk's palette) when the pairs
 * change, only the stroke's chunks and those round them after a stroke.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import type { VoxelKit } from '@thirdlight/project-model';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mustCommand, type CommandRoute } from '../../support/commands';
import { flatGround, putVoxel } from '../../../tools/voxel-bench/scenes';

const TOKEN = 'seam-overlap-token';
const PROJECT = 'seams';
const WORLD = 'town';
const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
/** The wainscot's materials (voxel ids) and a third the wall never holds. */
const LOW = 7;
const HIGH = 8;
const ELSEWHERE = 9;

let root = '';
let backend: Backend;
let close: () => Promise<void>;
const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };

const route: CommandRoute = {
  projectId: PROJECT,
  command: async (body) => (await (await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as Record<string, unknown>,
};
const apply = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(route, op, args, { clientId: null });
const stroke = async (command: Record<string, unknown>): Promise<void> => {
  const r = await route.command({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32)}`, args: { world: WORLD, command } });
  expect(r['ok'], JSON.stringify(r).slice(0, 300)).toBe(true);
};
const seamLines = async (): Promise<string[]> => ((await (await fetch(`${base()}/api/v1/projects/${PROJECT}/problems`, { headers: auth })).json()) as { problems: Array<{ code: string; message: string }> }).problems.filter((p) => p.code === 'voxel_seam_overlap').map((p) => p.message);

/** The seam lines once they read as `want` says (the check runs shortly after a change); the last read otherwise. */
async function settle(want: (lines: string[]) => boolean, tries = 200): Promise<string[]> {
  let lines = await seamLines();
  for (let i = 0; i < tries && !want(lines); i++) {
    await new Promise((r) => setTimeout(r, 25));
    lines = await seamLines();
  }
  return lines;
}

/** A kit bound to `material` (its test list) filling `slots` with a mesh the project lacks (a kit-check row, never a refusal). */
function kit(id: string, material: number, slots: readonly string[]): VoxelKit {
  const mesh = { assetId: `missing-${id}`, digest: '0'.repeat(64) };
  return { kitFormat: 1, voxelKitId: id, name: `Kit ${id.toUpperCase()}`, version: 1, materialType: id, materials: [material], slots: Object.fromEntries(slots.map((s) => [s, { meshes: [{ mesh }] }])) };
}

/** The wall's upper rows (y 4 … 7 of x 2 … 9 at z 4) set to `material`, one stroke. */
const upperRows = (material: number): Promise<void> => stroke({ v: 2, grid: 0, kind: 'fill', min: [2, 4, 4], max: [9, 7, 4], mode: 'paint', voxel: { material, role: VOXEL_ROLE.wall, wetness: 0 } });

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-seam-overlap-'));
  mkdirSync(join(root, 'exports'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), exportRoot: join(root, 'exports'), engineRoot: REPO, authoringOrigin: 'http://127.0.0.1:8501', previewOrigin: 'http://127.0.0.1:8502', authoringOrigins: ['http://127.0.0.1:8501'], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  close = () => tb.backend.close();
  expect(backend._test.service.createProject(PROJECT, 'Seams').ok).toBe(true);
  const store = createWorldStore(chunkGrid(32));
  // Ground over 12 × 12 chunks (three region files a side): what a pass over the whole world reads.
  flatGround(store, -192, 192, -192, 192, 3, 0);
  // A wainscot wall: LOW in rows 0 … 3, HIGH in rows 4 … 7, x 2 … 9, one cell thick at z 4.
  for (let x = 2; x < 10; x++) for (let y = 0; y < 8; y++) putVoxel(store, x, y, 4, y < 4 ? LOW : HIGH, VOXEL_ROLE.wall);
  writeVoxelWorld(join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD), { worldId: '0123456789abcdef0123456789abcdef', edge: 32, layout: 'stacked', footprint: 512 }, store);
}, 60_000);

afterAll(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a seam both materials\' kits dress', () => {
  it('is named in Problems with the two materials and a place on the seam until a stroke or a kit takes it away', async () => {
    // One kit fills the seam, the other does not: no line. A third material's kit fills it but never meets the wall.
    await apply('setVoxelKit', { kit: kit('a', LOW, ['seam-horizontal', 'edge-out-top']) });
    await apply('setVoxelKit', { kit: kit('b', HIGH, ['edge-out-top']) });
    await apply('setVoxelKit', { kit: kit('c', ELSEWHERE, ['seam-horizontal']) });
    // The check runs 250 ms after a change: wait past it.
    expect(await settle(() => false, 30)).toEqual([]);

    // Both kits fill it: the line names both kits, both materials and the anchor cell (the lower row, y 3, on the wall).
    await apply('setVoxelKit', { kit: kit('b', HIGH, ['edge-out-top', 'seam-horizontal']) });
    const lines = await settle((l) => l.length > 0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Kits "Kit A" and "Kit B" both dress the horizontal seam of "voxel material 7" \(7\) and "voxel material 8" \(8\): both draw, e\.g\. world "town" cell \(\d+, 3, 4\)\. Fill seam-horizontal in one kit only\.$/);
    const x = Number(/cell \((\d+),/.exec(lines[0]!)![1]);
    expect(x >= 2 && x <= 9).toBe(true);

    // The pairs changed: every chunk's palette was read (the ground's 144 chunks and the wall's).
    const seams = backend._test.seams;
    await seams.idle(PROJECT);
    const index = seams.index(PROJECT)!;
    const whole = index.chunksRead;
    expect(whole).toBeGreaterThanOrEqual(144);

    // A stroke makes LOW run on up the wall: no seam, the line withdrawn; the stroke back brings it again. Each reads
    // only the stroke's chunk (its palette) and the chunks round it (their seams, their cells): never the world again.
    await upperRows(LOW);
    expect(await settle((l) => l.length === 0)).toEqual([]);
    await seams.idle(PROJECT);
    const one = index.chunksRead - whole;
    expect(seams.index(PROJECT)).toBe(index);
    expect(one).toBeGreaterThan(0);
    expect(one).toBeLessThanOrEqual(1 + 27);
    await upperRows(HIGH);
    expect(await settle((l) => l.length > 0)).toEqual(lines);
    await seams.idle(PROJECT);
    expect(index.chunksRead - whole - one).toBeLessThanOrEqual(1 + 27);
    console.log(`[seam overlap] whole world ${whole} chunks read; strokes ${one}, ${index.chunksRead - whole - one}`);

    // One kit leaves the slot: withdrawn.
    await apply('setVoxelKit', { kit: kit('b', HIGH, ['edge-out-top']) });
    expect(await settle((l) => l.length === 0)).toEqual([]);
  }, 120_000);
});
