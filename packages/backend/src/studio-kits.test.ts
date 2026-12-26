/**
 * A building kit whose files come new from Thirdlight Studio, at the HTTP
 * boundary: the project's own records of it (which piece goes where, a
 * material for each wall) follow the set-up delivered with the files, what
 * was changed in the project since stays, and one undo takes it all back.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checker, packGlb } from './glb-fixtures';
import { sha256, startStudioStandIn, type StudioStandIn } from './studio-stand-in';
import { studioProject, type StudioProject } from './studio-test-project';
import { startBackend, type TestBackend } from './test-helpers';

const RECEIPT = 'art/inn.studio.json';
const COLOUR = checker(64, [120, 90, 40], [100, 80, 60]);
type Command = { op: string; args: Record<string, unknown> };
type Slot = { meshes: { mesh: { assetId: string; digest: string; node: string }; rotation?: number }[] };

/** The set-up Studio delivers with a kit of these pieces (slot → node), its walls this deep. */
function setup(glb: Uint8Array, slots: Record<string, string>, depth: number, more: Command[] = []): Command[] {
  const kit = { kitFormat: 2, voxelKitId: 'inn', name: 'Inn', version: 1, materialType: 'timber', slots: Object.fromEntries(Object.entries(slots).map(([slot, node]) => [slot, { meshes: [{ mesh: { assetId: 'inn', digest: sha256(glb), node } }] }])), material: 'inn_trim' };
  const wall = { materialId: 'inn_wall', name: 'Inn: wall', shader: 'standard', params: { color: '#ffffff' }, textures: {}, voxel: { use: 'construction', kit: 'inn', tileMetres: 2, heightDepth: depth, surfaces: { wall: { albedo: 'inn_wall_colour' } } } };
  return [
    { op: 'importAssets', args: { folder: '<the folder these files are in>' } },
    { op: 'setMaterial', args: { material: { materialId: 'inn_trim', name: 'Inn: pieces', shader: 'standard', params: { color: '#ffffff' }, textures: { map: 'inn_wall_colour' } } } },
    { op: 'setVoxelKit', args: { kit } },
    { op: 'setMaterial', args: { material: wall } },
    ...more,
  ];
}

describe('a building kit from Thirdlight Studio', () => {
  let studio: StudioStandIn;
  let tb: TestBackend;
  let project: StudioProject;
  const file = (commands: Command[]): Uint8Array => new TextEncoder().encode(JSON.stringify({ about: 'Commands for the engine, in this order.', commands }));
  const records = () => {
    const { materials = [], voxelKits = [] } = project.read().content;
    return structuredClone({ kit: voxelKits.find((k) => k['voxelKitId'] === 'inn'), materials: Object.fromEntries(materials.map((m) => [m['materialId'], m])) }) as unknown as { kit: { jitter?: number; slots: Record<string, Slot> } | undefined; materials: Record<string, { voxel?: { id?: number; heightDepth?: number; tileMetres?: number } }> };
  };
  const [oldGlb, newGlb] = [packGlb(['post_a', 'beam_a'], {}, 'inn'), packGlb(['post_b', 'ridge_b'], {}, 'inn-2')];
  const oldSetup = setup(oldGlb, { 'edge-out-vertical': 'post_a', 'edge-out-top': 'beam_a' }, 0.1);
  const newSetup = setup(newGlb, { 'edge-out-vertical': 'post_b', 'roof-ridge': 'ridge_b' }, 0.2, [{ op: 'setMaterial', args: { material: { materialId: 'inn_roof', name: 'Inn: roof', shader: 'standard', params: { color: '#ffffff' }, textures: { map: 'inn_wall_colour' } } } }]);

  beforeEach(async () => {
    studio = await startStudioStandIn();
    tb = await startBackend({ studioUrl: studio.url });
    project = studioProject(tb);
    project.deliver('inn', { 'inn.glb': oldGlb, 'inn_wall_colour.png': COLOUR, 'inn_setup.json': file(oldSetup) });
    await project.command('importAssets', { folder: 'art', ktx2: 'color' });
    studio.makes.set(RECEIPT, { files: { 'inn.glb': newGlb, 'inn_wall_colour.png': COLOUR, 'inn_setup.json': file(newSetup) } });
  });
  afterEach(async () => {
    await tb.teardown();
    await studio.stop();
  });

  it('follows its new files, keeps what was changed here, and goes back with one undo', async () => {
    for (const { op, args } of oldSetup.slice(1)) await project.command(op, args);
    const made = records();
    // Changed here since: how far the pieces stagger, one more piece in a slot, how large the wall's pattern is.
    const kit = structuredClone(made.kit!);
    kit.jitter = 0.5;
    kit.slots['edge-out-top']!.meshes.push({ mesh: { assetId: 'inn', digest: sha256(oldGlb), node: 'post_a' }, rotation: 3 });
    await project.command('setVoxelKit', { kit });
    const wall = structuredClone(made.materials['inn_wall']!);
    wall.voxel!.tileMetres = 3;
    await project.command('setMaterial', { material: wall });
    const before = records();

    await project.look();
    const report = await project.update(['inn']);
    expect(report).toMatchObject({ refused: [], confirm: [], updated: [{ path: RECEIPT, assetIds: ['inn'] }] });
    const after = records();
    const digest = sha256(newGlb);
    expect(after.kit).toMatchObject({ jitter: 0.5, slots: { 'edge-out-vertical': { meshes: [{ mesh: { assetId: 'inn', digest, node: 'post_b' } }] }, 'roof-ridge': { meshes: [{ mesh: { assetId: 'inn', digest, node: 'ridge_b' } }] } } });
    // The slot that was changed by hand stays; what it names is no longer made, and that is said.
    expect(after.kit!.slots['edge-out-top']!.meshes.map((m) => [m.mesh.node, m.mesh.digest])).toEqual([['beam_a', digest], ['post_a', digest]]);
    expect(report.updated[0]!.notes).toEqual([expect.stringMatching(/slots changed by hand name pieces it no longer has: edge-out-top/)]);
    expect(after.materials['inn_wall']!.voxel).toMatchObject({ tileMetres: 3, heightDepth: 0.2, id: before.materials['inn_wall']!.voxel!.id });
    expect(after.materials['inn_trim']).toEqual(before.materials['inn_trim']);
    expect(Object.keys(after.materials).sort()).toEqual(['inn_roof', 'inn_trim', 'inn_wall']);

    await project.command('undo');
    expect(records()).toEqual(before);
    expect([project.digestAt('art/inn.glb'), project.digestAt('art/inn_setup.json')]).toEqual([sha256(oldGlb), sha256(file(oldSetup))]);
    await project.command('redo');
    expect(records()).toEqual(after);
  });

  it('that was never set up here gets its files, and that is said', async () => {
    await project.look();
    const report = await project.update(['inn']);
    expect(report.updated).toEqual([{ path: RECEIPT, assetIds: ['inn'], notes: [expect.stringContaining('is not set up in this project')] }]);
    expect(records()).toEqual({ kit: undefined, materials: {} });
  });
});
