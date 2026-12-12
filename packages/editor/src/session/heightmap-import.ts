/**
 * The Inspector's **Import heightmap…** for a voxel world object: the form
 * (an image of the game folder, its metres per pixel, how its samples
 * become heights, where it lies, a no-data value, the terrain material, and
 * whether it makes a new world or writes into the world the object names)
 * read into the command MCP sends too: `createVoxelWorld {start: {kind:
 * 'heightmap'}}` (then the object pointed at the new world), or
 * `importHeightmap` into the object's world. The preview is the backend's own
 * read of the image (`queryVoxels {heightmap}`): its size and format, and the
 * extent and heights the form would write.
 *
 * An optional biome map (a colour image placed as the heightmap is, a colour
 * table naming a biome a colour, a tolerance) makes it one import of a whole
 * world: a new world starts as a stack (`{kind: 'layers', heightmap,
 * biomes}`), this world takes `importBiomeMap` after its heightmap. The
 * import's colour report (which colour took which biome, counts, the colours
 * no row matched) is put into lines for the form.
 *
 * Pure but for the host it is given.
 */
import { VOXEL_WORLD_NAME_RE } from '@thirdlight/voxel';

/** What the form holds. */
export interface HeightmapForm {
  /** A new world (named `name`), or the world the object names. */
  readonly target: 'new' | 'this';
  readonly name: string;
  /** The image: its path in the game folder. */
  readonly image: string;
  readonly metresPerPixel: number;
  /** Heights from black and white (metres), or metres a unit with an offset. */
  readonly mapping: 'range' | 'units';
  readonly black: number;
  readonly white: number;
  readonly metresPerUnit: number;
  readonly offset: number;
  /** Metres: where the image's first pixel's outer corner lies. */
  readonly originX: number;
  readonly originZ: number;
  /** '' the file's own no-data value; 'none' none; else a sample value. */
  readonly noData: string;
  readonly material: number | null;
  /** A raw image's size in pixels (a raw file says neither). */
  readonly rawWidth: number;
  readonly rawHeight: number;
  /** The biome map: a colour image's path in the game folder ('' none), its colour table and tolerance. */
  readonly biomeImage: string;
  readonly biomeColours: readonly BiomeColourRow[];
  readonly tolerance: number;
}

/** A row of the biome map's colour table: a colour (`#rrggbb`) and the biome it names (a biome resource id). */
export interface BiomeColourRow {
  readonly colour: string;
  readonly biome: string;
}

/** The colour distance a pixel may lie from a row's colour and still take its biome, as the form opens (the engine's default). */
export const BIOME_MAP_TOLERANCE_FORM = 32;

/** A biome as the form offers it: its id, name and key colour. */
export interface BiomeChoice {
  readonly biomeId: string;
  readonly name: string;
  readonly colour: string;
}

/** The table with one more row: the first biome it does not list yet, in its key colour (null: every biome is listed). */
export function addColourRow(rows: readonly BiomeColourRow[], biomes: readonly BiomeChoice[]): readonly BiomeColourRow[] | null {
  const next = biomes.find((b) => !rows.some((r) => r.biome === b.biomeId));
  return next === undefined ? null : [...rows, { colour: next.colour.toLowerCase(), biome: next.biomeId }];
}

/** Whether a path names a raw image (`.r16`, `.raw`): its size is the form's to give. */
export const isRawImage = (image: string): boolean => /\.(r16|raw)$/i.test(image);

/**
 * The form as it opens: a new world named after the worlds taken, 1 m a pixel, black 0 m and white 100 m (a range
 * of hills; the author sets the survey's own), from the world's origin, in the first terrain material.
 */
export function heightmapForm(terrain: readonly { readonly id: number }[], taken: readonly string[] = []): HeightmapForm {
  let n = 1;
  while (taken.includes(`world-${n}`)) n++;
  const first = [...terrain].sort((a, b) => a.id - b.id)[0];
  return { target: 'new', name: `world-${n}`, image: '', metresPerPixel: 1, mapping: 'range', black: 0, white: 100, metresPerUnit: 1, offset: 0, originX: 0, originZ: 0, noData: '', material: first?.id ?? null, rawWidth: 0, rawHeight: 0, biomeImage: '', biomeColours: [], tolerance: BIOME_MAP_TOLERANCE_FORM };
}

/** The heightmap's fields of the command (a start's or an import's), or why the form cannot be sent. */
export function heightmapFields(f: HeightmapForm): { ok: true; fields: Record<string, unknown> } | { ok: false; why: string } {
  if (f.image.trim() === '') return { ok: false, why: 'Pick an image of the game folder.' };
  if (!(Number.isFinite(f.metresPerPixel) && f.metresPerPixel > 0)) return { ok: false, why: 'Metres per pixel is above 0.' };
  if (f.material === null) return { ok: false, why: 'The ground needs a terrain voxel material: give a material a voxel part with use "terrain" first.' };
  let heights: Record<string, number>;
  if (f.mapping === 'range') {
    if (!Number.isFinite(f.black) || !Number.isFinite(f.white) || f.black === f.white) return { ok: false, why: 'Black and white are two different heights in metres.' };
    heights = { black: f.black, white: f.white };
  } else {
    if (!Number.isFinite(f.metresPerUnit) || f.metresPerUnit === 0 || !Number.isFinite(f.offset)) return { ok: false, why: 'Metres per unit is not 0, and the offset is metres.' };
    heights = { metresPerUnit: f.metresPerUnit, offset: f.offset };
  }
  if (!Number.isFinite(f.originX) || !Number.isFinite(f.originZ)) return { ok: false, why: 'The origin is metres.' };
  const noData = f.noData.trim();
  if (noData !== '' && noData !== 'none' && !Number.isFinite(Number(noData))) return { ok: false, why: 'No data is a sample value, "none", or empty for the file\'s own.' };
  const raw = isRawImage(f.image);
  if (raw && !(Number.isInteger(f.rawWidth) && f.rawWidth > 0 && Number.isInteger(f.rawHeight) && f.rawHeight > 0)) return { ok: false, why: 'A raw image (.r16, .raw) says no size: give its width and height in pixels.' };
  return {
    ok: true,
    fields: {
      image: f.image.trim(),
      metresPerPixel: f.metresPerPixel,
      heights,
      origin: [f.originX, f.originZ],
      ...(noData === '' ? {} : { noData: noData === 'none' ? null : Number(noData) }),
      material: f.material,
      ...(raw ? { size: [f.rawWidth, f.rawHeight] } : {}),
    },
  };
}

/** The biome map's fields (placed as the heightmap is, so no placement of its own), null when the form names no map, or why it cannot be sent. */
export function biomeMapFields(f: HeightmapForm): { ok: true; fields: Record<string, unknown> | null } | { ok: false; why: string } {
  if (f.biomeImage.trim() === '') return { ok: true, fields: null };
  if (f.biomeColours.length === 0) return { ok: false, why: 'The biome map needs a colour table: add a row naming the biome each colour is.' };
  const seen = new Set<string>();
  for (const r of f.biomeColours) {
    if (!/^#[0-9a-fA-F]{6}$/.test(r.colour)) return { ok: false, why: `${r.colour} is no colour (#rrggbb).` };
    if (seen.has(r.colour.toLowerCase())) return { ok: false, why: `${r.colour.toLowerCase()} is listed twice in the colour table.` };
    seen.add(r.colour.toLowerCase());
    if (r.biome === '') return { ok: false, why: `Pick the biome ${r.colour.toLowerCase()} is.` };
  }
  if (!(Number.isFinite(f.tolerance) && f.tolerance >= 0)) return { ok: false, why: 'The tolerance is a colour distance, 0 or more.' };
  return { ok: true, fields: { image: f.biomeImage.trim(), colours: f.biomeColours.map((r) => ({ colour: r.colour.toLowerCase(), biome: r.biome })), tolerance: f.tolerance } };
}

/** A command the form sends. */
export interface HeightmapStep {
  readonly op: 'createVoxelWorld' | 'importHeightmap' | 'importBiomeMap';
  readonly args: Record<string, unknown>;
}

/**
 * The command the form sends: a new world from the heightmap (a stack with its biome map when it names one), or an
 * import into `world` (the object's), its biome map's import after it (`then`).
 */
export function heightmapCommand(f: HeightmapForm, world: string): ({ ok: true; then?: HeightmapStep } & HeightmapStep) | { ok: false; why: string } {
  if (f.target === 'new' && !VOXEL_WORLD_NAME_RE.test(f.name)) return { ok: false, why: 'A world name is lower-case letters, digits, - and _ (up to 64), starting with a letter or digit.' };
  const h = heightmapFields(f);
  if (!h.ok) return h;
  const b = biomeMapFields(f);
  if (!b.ok) return b;
  if (f.target === 'new') return { ok: true, op: 'createVoxelWorld', args: { world: f.name, start: b.fields === null ? { kind: 'heightmap', ...h.fields } : { kind: 'layers', heightmap: h.fields, biomes: b.fields } } };
  return { ok: true, op: 'importHeightmap', args: { world, ...h.fields }, ...(b.fields === null ? {} : { then: { op: 'importBiomeMap', args: { world, ...b.fields } } }) };
}

/** A biome map's colour report as the import answers it (`biomeMap`). */
export interface BiomeMapView {
  readonly colours: ReadonlyArray<{ readonly colour: string; readonly biome: string; readonly pixels: number; readonly near: number }>;
  readonly unmatched: { readonly pixels: number; readonly colours: ReadonlyArray<{ readonly colour: string; readonly pixels: number }> };
  readonly samples: number;
}

/** The colour report's lines: each row's pixels (and those taken within the tolerance), then the colours no row matched. */
export function biomeReportLines(r: BiomeMapView, biomeName: (id: string) => string = (id) => id): string[] {
  const n = (v: number): string => v.toLocaleString('en');
  const lines = r.colours.map((c) => `${c.colour} → ${biomeName(c.biome)}: ${n(c.pixels)} pixels${c.near > 0 ? `, ${n(c.near)} more within the tolerance` : ''}${c.pixels + c.near === 0 ? ' (the map holds none)' : ''}`);
  if (r.unmatched.pixels === 0) lines.push('every pixel matched a row');
  else {
    const shown = r.unmatched.colours.map((c) => `${c.colour} (${n(c.pixels)})`).join(', ');
    lines.push(`${n(r.unmatched.pixels)} pixels matched no row (no biome there): ${shown}${r.unmatched.colours.reduce((t, c) => t + c.pixels, 0) < r.unmatched.pixels ? ', …' : ''}`);
  }
  return lines;
}

/** The backend's read of the image (`queryVoxels {heightmap}`). */
export interface HeightmapRead {
  readonly format: string;
  readonly width: number;
  readonly height: number;
  readonly extent?: { readonly min: readonly [number, number]; readonly max: readonly [number, number] };
  readonly heights?: { readonly min: number; readonly max: number };
}

/** The read's args from the form (the image, and the placement and heights when the form gives them). */
export function previewArgs(f: HeightmapForm): Record<string, unknown> | null {
  const h = heightmapFields(f);
  if (!h.ok) return f.image.trim() === '' || (isRawImage(f.image) && !(f.rawWidth > 0 && f.rawHeight > 0)) ? null : { image: f.image.trim(), ...(isRawImage(f.image) ? { size: [f.rawWidth, f.rawHeight] } : {}) };
  const { material: _material, ...read } = h.fields;
  return read;
}

const m = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(2));

/** The preview's lines: the image, the ground's extent on x and z, its heights. */
export function previewLines(r: HeightmapRead): string[] {
  const lines = [`${r.width} × ${r.height} pixels (${r.format})`];
  if (r.extent !== undefined) {
    const [w, d] = [r.extent.max[0] - r.extent.min[0], r.extent.max[1] - r.extent.min[1]];
    lines.push(`covers ${m(w)} × ${m(d)} m: x ${m(r.extent.min[0])} … ${m(r.extent.max[0])}, z ${m(r.extent.min[1])} … ${m(r.extent.max[1])}`);
  }
  if (r.heights !== undefined) lines.push(`heights ${m(r.heights.min)} … ${m(r.heights.max)} m`);
  return lines;
}

/** What sending takes: one command at a time, and the image's read. */
export interface HeightmapHost {
  command(op: string, args: Record<string, unknown>): Promise<{ ok: true; biomeMap?: BiomeMapView } | { ok: false; code?: string; message?: string }>;
  read(args: Record<string, unknown>): Promise<{ ok: true; read: HeightmapRead } | { ok: false; message: string }>;
}

/**
 * Sends the form: a new world made from the heightmap and the object's `voxelWorld.world` set to it (its other
 * settings kept), or the heightmap imported into the object's world (`world`), then its biome map. Answers why not
 * (null: applied); a biome map's colour report goes to `report`.
 */
export async function sendHeightmap(host: HeightmapHost, entityId: string, component: Readonly<Record<string, unknown>>, world: string, form: HeightmapForm, report?: (r: BiomeMapView) => void): Promise<string | null> {
  const c = heightmapCommand(form, world);
  if (!c.ok) return c.why;
  const done = await host.command(c.op, c.args);
  if (!done.ok) return done.code === 'world_exists' ? `A world named ${form.name} is there already: choose another name.` : `Heightmap: ${done.message ?? done.code ?? 'refused'}`;
  if (done.biomeMap !== undefined) report?.(done.biomeMap);
  if (c.then !== undefined) {
    const map = await host.command(c.then.op, c.then.args);
    if (!map.ok) return `Heightmap imported, but not the biome map: ${map.message ?? map.code ?? 'refused'}`;
    if (map.biomeMap !== undefined) report?.(map.biomeMap);
  }
  if (form.target === 'this') return null;
  const set = await host.command('setComponent', { entityId, component: 'voxelWorld', value: { ...component, world: form.name } });
  return set.ok ? null : `World ${form.name} made, but the object was not pointed at it: ${set.message ?? set.code ?? 'refused'}`;
}
