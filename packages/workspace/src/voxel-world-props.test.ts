/**
 * The prop overlay's files and their listing in the world manifest, with real
 * region files on disk: `props: { regions }` beside the world grid's regions
 * and in a structure grid's entry (added within format 3), the overlay's
 * region files in `props/` and `grid-<id>/props/` in that lattice's cells,
 * holding prop values only. A world written before (no `props`) reads, and
 * writes its manifest, byte for byte as before; a command's save keeps the
 * listing it does not write.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hexToBytes } from '@thirdlight/shared';
import { chunkGrid, createWorldStore, RegionIndex, SHAPE_FULL, VOXEL_ROLE, type PaletteStore } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { RegionWorld } from './voxel-world-files';
import { openPropOverlay, writePropOverlay } from './voxel-world-props';
import { gridFolder, manifestBytes, parseVoxelWorldManifest, propsFolder, readVoxelWorldManifest, VoxelWorlds, writeVoxelWorld, writeVoxelWorldManifest, type VoxelWorldManifest } from './voxel-worlds';

const grid = chunkGrid(32);
const WORLD = { worldId: 'c0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 } as const;
const root = join(tmpdir(), `tl-voxel-props-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const opts = (gridId: number) => ({ grid, worldId: hexToBytes(WORLD.worldId), layout: WORLD.layout, footprint: WORLD.footprint, gridId });
let count = 0;

function ground(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = -20; x < 20; x++) for (let z = -20; z < 20; z++) for (let y = -4; y < 0; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
  return s;
}

/** A tree's cells: a trunk five cells tall at (x, 0, z), a crown of partly covered cells over it. */
function tree(x: number, z: number): PaletteStore {
  const s = createWorldStore(grid);
  for (let y = 0; y < 5; y++) s.setVoxel(x, y, z, { material: 40, role: VOXEL_ROLE.prop, shape: SHAPE_FULL, wetness: 0 });
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) s.setVoxel(x + dx, 5, z + dz, { material: 41, role: VOXEL_ROLE.prop, shape: 6, wetness: 0 });
  return s;
}

/** A world folder: ground, grid 3 (a small wall), the world grid's overlay (a tree) and grid 3's (a tree in its cells). */
function withProps(): { projectDir: string; dir: string; manifest: VoxelWorldManifest } {
  const projectDir = join(root, `p${++count}`);
  const dir = join(projectDir, 'voxels', 'w');
  mkdirSync(dir, { recursive: true });
  const own = RegionWorld.create(join(dir, gridFolder(0)), opts(0), ground()).listedRegions();
  const wall = createWorldStore(grid);
  for (let x = 0; x < 4; x++) for (let y = 0; y < 3; y++) wall.setVoxel(x, y, 0, { material: 3, role: VOXEL_ROLE.wall, shape: SHAPE_FULL, wetness: 0 });
  const three = RegionWorld.create(join(dir, gridFolder(3)), opts(3), wall).listedRegions();
  const shape = parseVoxelWorldManifest({ format: 3, ...WORLD, regions: [], grids: [], revision: 0 });
  const worldProps = writePropOverlay(dir, shape, 0, tree(5, 6));
  const gridProps = writePropOverlay(dir, shape, 3, tree(2, 4));
  writeVoxelWorldManifest(dir, WORLD, own, [{ id: 3, regions: three, props: { regions: gridProps } }], { regions: worldProps });
  return { projectDir, dir, manifest: readVoxelWorldManifest(dir) };
}

describe('the prop overlay in the world manifest (props, within format 3)', () => {
  it('lists the world grid\'s and a grid\'s overlay, round-trips the manifest byte for byte, and reads each overlay in its own lattice', async () => {
    const { dir, manifest } = withProps();
    const bytes = readFileSync(join(dir, 'world.json'));
    expect(Object.keys(JSON.parse(bytes.toString('utf8')) as object)).toEqual(['format', 'worldId', 'edge', 'layout', 'footprint', 'regions', 'props', 'grids', 'revision']);
    expect(manifest.props).toEqual({ regions: ['r.0.0.0.vxr'] });
    expect(manifest.grids).toEqual([{ id: 3, regions: ['r.0.0.0.vxr'], props: { regions: ['r.0.0.0.vxr'] } }]);
    expect(Buffer.from(manifestBytes(manifest)).equals(bytes)).toBe(true);
    expect([propsFolder(0), propsFolder(3)]).toEqual(['props', 'grid-3/props']);
    // Each overlay's file carries its lattice's grid id, as every region file does.
    const expectTile = (gridId: number) => ({ expect: { worldId: hexToBytes(WORLD.worldId), gridId, layout: WORLD.layout, grid, footprint: WORLD.footprint, rx: 0, ry: 0, rz: 0 } });
    const gridFile = new Uint8Array(readFileSync(join(dir, 'grid-3', 'props', 'r.0.0.0.vxr')));
    expect(RegionIndex.parse(gridFile, expectTile(3)).header.gridId).toBe(3);
    expect(() => RegionIndex.parse(gridFile, expectTile(0))).toThrow(/grid id/);
    const world = (await openPropOverlay(dir, manifest, 0))!;
    const three = (await openPropOverlay(dir, manifest, 3))!;
    const v = { material: 0, role: 0, shape: 0, wetness: 0 };
    expect(world.store.voxelAt(5, 2, 6, v)).toEqual({ material: 40, role: VOXEL_ROLE.prop, shape: SHAPE_FULL, wetness: 0 });
    expect(world.store.voxelAt(6, 5, 7, v)).toEqual({ material: 41, role: VOXEL_ROLE.prop, shape: 6, wetness: 0 });
    expect(world.store.voxelAt(2, 2, 4, v).material).toBe(0);
    expect(three.store.voxelAt(2, 2, 4, v)).toEqual({ material: 40, role: VOXEL_ROLE.prop, shape: SHAPE_FULL, wetness: 0 });
    expect([world.damagedRegions.size, three.damagedRegions.size]).toEqual([0, 0]);
  });

  it('keeps the listing through a command\'s save, which writes the base cells only', async () => {
    const { projectDir, dir, manifest } = withProps();
    const overlay = readFileSync(join(dir, 'props', 'r.0.0.0.vxr'));
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
    const r = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: { v: 2, grid: 0, kind: 'set', cells: [1, -1, 1], voxel: { material: 0, role: 0, wetness: 0, shape: 0 } } } });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const after = readVoxelWorldManifest(dir);
    expect(after.revision).toBe(manifest.revision + 1);
    expect([after.props, after.grids]).toEqual([manifest.props, manifest.grids]);
    expect(readFileSync(join(dir, 'props', 'r.0.0.0.vxr')).equals(overlay)).toBe(true);
  });

  it('reads a world written before (no props) as one without an overlay, and writes its manifest as before', async () => {
    const dir = join(root, `old${++count}`);
    mkdirSync(dir, { recursive: true });
    writeVoxelWorld(dir, WORLD, ground());
    const bytes = readFileSync(join(dir, 'world.json'));
    expect(Object.keys(JSON.parse(bytes.toString('utf8')) as object)).toEqual(['format', 'worldId', 'edge', 'layout', 'footprint', 'regions', 'grids', 'revision']);
    const m = readVoxelWorldManifest(dir);
    expect('props' in m).toBe(false);
    expect(Buffer.from(manifestBytes(m)).equals(bytes)).toBe(true);
    expect(await openPropOverlay(dir, m, 0)).toBeNull();
    // Format 2 (no grids) lifts as before: no overlay either.
    const { grids: _g, ...two } = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    writeFileSync(join(dir, 'world.json'), `${JSON.stringify({ ...two, format: 2 }, null, 2)}\n`);
    expect('props' in readVoxelWorldManifest(dir)).toBe(false);
  });

  it('refuses an unknown field, a malformed listing, a cell that is no prop, and a file of another lattice', async () => {
    const base = { format: 3, ...WORLD, regions: [], grids: [], revision: 0 };
    const bad: Array<[unknown, RegExp]> = [
      [{ ...base, overlay: { regions: [] } }, /fields/],
      [{ ...base, props: { regions: [], extra: 1 } }, /props is \{ regions \}/],
      [{ ...base, props: ['r.0.0.0.vxr'] }, /props is \{ regions \}/],
      [{ ...base, props: { regions: ['r.1.0.0.vxr', 'r.0.0.0.vxr'] } }, /props\.regions is a sorted list/],
      [{ ...base, grids: [{ id: 2, regions: [], props: { regions: ['x'] } }] }, /grids\[0\]\.props\.regions/],
      [{ ...base, grids: [{ id: 2, regions: [], props: { regions: [] }, yaw: 1 }] }, /\{ id, regions \}/],
    ];
    for (const [m, why] of bad) expect(() => parseVoxelWorldManifest(m), JSON.stringify(m)).toThrow(why);
    const { dir, manifest } = withProps();
    // A store holding ground is not an overlay: refused before anything is written.
    expect(() => writePropOverlay(join(root, `bad${++count}`), manifest, 0, ground())).toThrow(/not a prop cell/);
    // The world grid's overlay file put in grid 3's folder carries grid 0: a damaged region, never read as grid 3's cells.
    copyFileSync(join(dir, 'props', 'r.0.0.0.vxr'), join(dir, 'grid-3', 'props', 'r.0.0.0.vxr'));
    const three = (await openPropOverlay(dir, manifest, 3))!;
    expect([...three.damagedRegions.keys()]).toEqual(['r.0.0.0.vxr']);
    // A listed overlay file holding ground (written past the check) is refused when read.
    rmSync(join(dir, 'props'), { recursive: true });
    const rock = createWorldStore(grid);
    rock.setVoxel(1, 1, 1, { material: 2, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    RegionWorld.create(join(dir, 'props'), opts(0), rock);
    await expect(openPropOverlay(dir, manifest, 0)).rejects.toThrow(/props: chunk .* not a prop cell/);
  });
});
