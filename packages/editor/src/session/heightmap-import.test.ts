/**
 * The Inspector's Import heightmap… with a fake host: the form read into the
 * one command MCP sends (a new world's heightmap start, then the object
 * pointed at it; or `importHeightmap` into the object's world), the two
 * height mappings, a raw image's size, the no-data choices; a form that
 * cannot be sent sends nothing; the preview's read and its lines.
 */
import { describe, expect, it } from 'vitest';
import { addColourRow, biomeReportLines, heightmapCommand, heightmapForm, previewArgs, previewLines, sendHeightmap, type BiomeMapView, type HeightmapForm, type HeightmapHost } from './heightmap-import';

function fakeHost(answers: Record<string, { ok: true; biomeMap?: BiomeMapView } | { ok: false; code?: string; message?: string }> = {}): HeightmapHost & { sent: Array<{ op: string; args: Record<string, unknown> }> } {
  const sent: Array<{ op: string; args: Record<string, unknown> }> = [];
  return {
    sent,
    command: (op, args) => {
      sent.push({ op, args });
      return Promise.resolve(answers[op] ?? { ok: true });
    },
    read: () => Promise.resolve({ ok: true, read: { format: 'png', width: 4, height: 2 } }),
  };
}

const COMPONENT = { world: 'old', bakeLevel: 1 };
const form = (patch: Partial<HeightmapForm> = {}): HeightmapForm => ({ ...heightmapForm([{ id: 9 }, { id: 4 }], ['world-1']), image: 'maps/vale.png', ...patch });

describe('Import heightmap… in the voxel world section', () => {
  it('opens on a new world named after the worlds taken, 1 m a pixel, black 0 and white 100 m, the first terrain material', () => {
    expect(heightmapForm([{ id: 9 }, { id: 4 }], ['world-1'])).toMatchObject({ target: 'new', name: 'world-2', image: '', metresPerPixel: 1, mapping: 'range', black: 0, white: 100, originX: 0, originZ: 0, noData: '', material: 4 });
  });

  it('a new world: one createVoxelWorld with the heightmap start, then one setComponent pointing the object at it', async () => {
    const host = fakeHost();
    const why = await sendHeightmap(host, 'ent-1', COMPONENT, 'old', form({ name: 'vale', metresPerPixel: 2, black: -5, white: 60, originX: -100, originZ: 50, noData: '0' }));
    expect(why).toBeNull();
    expect(host.sent).toEqual([
      { op: 'createVoxelWorld', args: { world: 'vale', start: { kind: 'heightmap', image: 'maps/vale.png', metresPerPixel: 2, heights: { black: -5, white: 60 }, origin: [-100, 50], noData: 0, material: 4 } } },
      { op: 'setComponent', args: { entityId: 'ent-1', component: 'voxelWorld', value: { world: 'vale', bakeLevel: 1 } } },
    ]);
  });

  it("into this world: one importHeightmap naming the object's world, metres a unit with an offset, no no-data at all; nothing else sent", async () => {
    const host = fakeHost();
    expect(await sendHeightmap(host, 'ent-1', COMPONENT, 'old', form({ target: 'this', mapping: 'units', metresPerUnit: 0.01, offset: -20, noData: 'none' }))).toBeNull();
    expect(host.sent).toEqual([{ op: 'importHeightmap', args: { world: 'old', image: 'maps/vale.png', metresPerPixel: 1, heights: { metresPerUnit: 0.01, offset: -20 }, origin: [0, 0], noData: null, material: 4 } }]);
  });

  it('a raw image sends its size and needs it; a form that cannot be sent sends nothing', async () => {
    expect(heightmapCommand(form({ image: 'maps/land.r16' }), 'old')).toMatchObject({ ok: false, why: expect.stringMatching(/raw image/) });
    expect(heightmapCommand(form({ image: 'maps/land.r16', rawWidth: 1025, rawHeight: 513 }), 'old')).toMatchObject({ ok: true, args: { start: { size: [1025, 513] } } });
    const host = fakeHost();
    for (const bad of [form({ image: '' }), form({ metresPerPixel: 0 }), form({ black: 5, white: 5 }), form({ material: null }), form({ name: 'Bad Name' }), form({ noData: 'x' })]) expect(await sendHeightmap(host, 'ent-1', COMPONENT, 'old', bad)).not.toBeNull();
    expect(host.sent).toEqual([]);
  });

  it('a refused create sends nothing more and says why', async () => {
    const host = fakeHost({ createVoxelWorld: { ok: false, code: 'heightmap_unreadable', message: 'maps/vale.png is a GIF image' } });
    expect(await sendHeightmap(host, 'ent-1', COMPONENT, 'old', form())).toBe('Heightmap: maps/vale.png is a GIF image');
    expect(host.sent.map((s) => s.op)).toEqual(['createVoxelWorld']);
  });

  it('the preview reads the image with the placement and heights (no material), and shows its extent and heights', () => {
    expect(previewArgs(form({ image: '' }))).toBeNull();
    expect(previewArgs(form({ image: 'maps/land.r16' }))).toBeNull();
    expect(previewArgs(form({ metresPerPixel: 2, originX: -10 }))).toEqual({ image: 'maps/vale.png', metresPerPixel: 2, heights: { black: 0, white: 100 }, origin: [-10, 0] });
    expect(previewLines({ format: 'tiff', width: 512, height: 256, extent: { min: [-10, 0], max: [1014, 512] }, heights: { min: -5, max: 60.25 } })).toEqual(['512 × 256 pixels (tiff)', 'covers 1024 × 512 m: x -10 … 1014, z 0 … 512', 'heights -5 … 60.25 m']);
  });

  it('a biome map makes a new world a stack in one createVoxelWorld; into this world it is importBiomeMap after the heightmap; its report goes to the form', async () => {
    const biomes = [
      { biomeId: 'meadow', name: 'Meadow', colour: '#FF0000' },
      { biomeId: 'desert', name: 'Desert', colour: '#0000ff' },
    ];
    const rows = addColourRow(addColourRow([], biomes)!, biomes)!;
    expect(rows).toEqual([{ colour: '#ff0000', biome: 'meadow' }, { colour: '#0000ff', biome: 'desert' }]);
    expect(addColourRow(rows, biomes)).toBeNull();
    const report: BiomeMapView = { colours: [{ colour: '#ff0000', biome: 'meadow', pixels: 8000, near: 5 }, { colour: '#0000ff', biome: 'desert', pixels: 0, near: 0 }], unmatched: { pixels: 900, colours: [{ colour: '#00ff00', pixels: 900 }] }, samples: 8005 };
    const host = fakeHost({ createVoxelWorld: { ok: true, biomeMap: report }, importBiomeMap: { ok: true, biomeMap: report } });
    const seen: BiomeMapView[] = [];
    expect(await sendHeightmap(host, 'ent-1', COMPONENT, 'old', form({ name: 'vale', biomeImage: 'maps/biomes.png', biomeColours: rows, tolerance: 16 }), (r) => seen.push(r))).toBeNull();
    expect(host.sent[0]).toEqual({ op: 'createVoxelWorld', args: { world: 'vale', start: { kind: 'layers', heightmap: { image: 'maps/vale.png', metresPerPixel: 1, heights: { black: 0, white: 100 }, origin: [0, 0], material: 4 }, biomes: { image: 'maps/biomes.png', colours: rows, tolerance: 16 } } } });
    expect(host.sent[1]!.op).toBe('setComponent');
    expect(seen).toEqual([report]);

    const into = fakeHost({ importBiomeMap: { ok: true, biomeMap: report } });
    expect(await sendHeightmap(into, 'ent-1', COMPONENT, 'old', form({ target: 'this', biomeImage: 'maps/biomes.png', biomeColours: rows }), (r) => seen.push(r))).toBeNull();
    expect(into.sent.map((x) => x.op)).toEqual(['importHeightmap', 'importBiomeMap']);
    expect(into.sent[1]!.args).toEqual({ world: 'old', image: 'maps/biomes.png', colours: rows, tolerance: 32 });
    expect(biomeReportLines(report, (id) => biomes.find((b) => b.biomeId === id)!.name)).toEqual(['#ff0000 → Meadow: 8,000 pixels, 5 more within the tolerance', '#0000ff → Desert: 0 pixels (the map holds none)', '900 pixels matched no row (no biome there): #00ff00 (900)']);

    // A map with no table, a colour twice or no biome picked sends nothing.
    const none = fakeHost();
    for (const bad of [form({ biomeImage: 'maps/b.png' }), form({ biomeImage: 'maps/b.png', biomeColours: [rows[0]!, { ...rows[1]!, colour: '#FF0000' }] }), form({ biomeImage: 'maps/b.png', biomeColours: [{ colour: '#123456', biome: '' }] })]) expect(await sendHeightmap(none, 'ent-1', COMPONENT, 'old', bad)).not.toBeNull();
    expect(none.sent).toEqual([]);
  });
});
