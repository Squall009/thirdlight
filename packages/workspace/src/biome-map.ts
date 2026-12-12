/**
 * A biome map: a colour image of the game folder read into a biome layer's
 * grid (`BIOME_GRID`, a biome id per 1 m sample). Its placement is a
 * heightmap's (metres per pixel, the first pixel's outer corner), so a map
 * painted over the heightmap it was drawn on lines up with it; each sample
 * takes the pixel under its centre (no mixing: a colour names a biome, a mix
 * of two names none).
 *
 * The colour table maps colours (`#rrggbb`) to biome resources. A pixel of a
 * listed colour takes its biome; any other colour takes the nearest listed
 * one within `tolerance` (the distance between the two colours' red, green
 * and blue, 0 … 255 each), else no biome (the layer passes there). The
 * report counts, per listed colour, the pixels it held exactly and those
 * that came to it within the tolerance, and the colours that matched none
 * with their pixel counts, the commonest first.
 *
 * Read as an import reads its image (heightmap-source.ts): the image's rows
 * once for the counts, then a region tile row's rows at a time for the
 * grids, never whole by this module.
 */
import { ID_RE } from '@thirdlight/project-model';
import { BIOME_GRID, columnGridFileName, encodeColumnGrid, VOXEL_SIZE_M, type CellBox, type PlacedColumnTile } from '@thirdlight/voxel';
import { HEIGHTMAP_PASS_ROWS, projectPath, RowWindow, type HeightSource } from './heightmap-source';
import type { HeightmapGrid, HeightmapWriteCounts } from './heightmap-write';
import type { HeightmapLevelsPut } from './heightmap-layer';
import { refuse, type VoxelWorldError } from './voxel-world-answers';
import { zstdCompress } from './voxel-world-files';

/** A colour's distance a pixel may lie from a listed colour and still take its biome, when a map names none. */
export const BIOME_MAP_TOLERANCE_DEFAULT = 32;
/** The largest tolerance: the distance from black to white. */
export const BIOME_MAP_TOLERANCE_MAX = Math.ceil(Math.sqrt(3) * 255);
/** The most colours a map's table lists. */
export const BIOME_MAP_COLOURS_MAX = 256;
/** The unmatched colours a report names (the commonest first); the rest are counted in its total. */
export const BIOME_MAP_REPORT_COLOURS = 16;

/** One row of a map's colour table. */
export interface BiomeMapColour {
  /** `#rrggbb`, lower case. */
  readonly colour: string;
  /** A biome resource id of the project. */
  readonly biome: string;
}

/** A biome map's arguments: its image, its placement (a heightmap's), its colour table and tolerance. */
export interface BiomeMapSpec {
  readonly image: string;
  readonly metresPerPixel: number;
  readonly origin: readonly [number, number];
  readonly colours: readonly BiomeMapColour[];
  readonly tolerance: number;
}

/** What a map's read found. */
export interface BiomeMapReport {
  readonly format: string;
  readonly width: number;
  readonly height: number;
  /** Each listed colour: the pixels of exactly that colour, and the pixels of other colours that took it within the tolerance. */
  readonly colours: ReadonlyArray<{ readonly colour: string; readonly biome: string; readonly pixels: number; readonly near: number }>;
  /** Pixels of colours no listed colour lies within the tolerance of (no biome there), and the commonest of those colours. */
  readonly unmatched: { readonly pixels: number; readonly colours: ReadonlyArray<{ readonly colour: string; readonly pixels: number }> };
  /** The 1 m samples the grids hold a biome in. */
  readonly samples: number;
}

const COLOUR_RE = /^#[0-9a-fA-F]{6}$/;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;


/** The fields of a map (without a command's own). */
export const BIOME_MAP_FIELDS = ['image', 'metresPerPixel', 'origin', 'colours', 'tolerance'] as const;

/**
 * A map's fields read and checked (`at`: where they sit, for a refusal's path). `placement`: the heightmap's metres
 * per pixel and origin, taken where the map gives none (absent: both are the map's to give).
 */
export function parseBiomeMapSpec(o: Record<string, unknown>, at: string, extra: readonly string[], placement?: { readonly metresPerPixel: number; readonly origin: readonly [number, number] }): { ok: true; spec: BiomeMapSpec } | { ok: false; error: VoxelWorldError } {
  const more = Object.keys(o).find((k) => !(BIOME_MAP_FIELDS as readonly string[]).includes(k) && !extra.includes(k));
  if (more !== undefined) return refuse('invalid_request', 'validation', `unknown field ${more}`, `${at}/${more}`);
  if (!projectPath(o.image)) return refuse('invalid_request', 'validation', 'image is the path of a colour image in the game folder (relative, `/` between names, no `..` or hidden name)', `${at}/image`);
  const mpp = o.metresPerPixel ?? placement?.metresPerPixel;
  if (!finite(mpp) || mpp <= 0) return refuse('invalid_request', 'validation', `metresPerPixel is the metres a pixel covers (above 0)${placement === undefined ? ': the world has no heightmap layer to take it from' : ''}`, `${at}/metresPerPixel`);
  const origin = o.origin ?? placement?.origin ?? [0, 0];
  if (!Array.isArray(origin) || origin.length !== 2 || !origin.every(finite)) return refuse('invalid_request', 'validation', "origin is [x, z] metres: where the image's first pixel's outer corner lies", `${at}/origin`);
  const tolerance = o.tolerance ?? BIOME_MAP_TOLERANCE_DEFAULT;
  if (!finite(tolerance) || tolerance < 0 || tolerance > BIOME_MAP_TOLERANCE_MAX) return refuse('invalid_request', 'validation', `tolerance is the colour distance a pixel may lie from a listed colour (0 … ${BIOME_MAP_TOLERANCE_MAX})`, `${at}/tolerance`);
  if (!Array.isArray(o.colours) || o.colours.length === 0 || o.colours.length > BIOME_MAP_COLOURS_MAX) return refuse('invalid_request', 'validation', `colours is a list of 1 … ${BIOME_MAP_COLOURS_MAX} {colour: '#rrggbb', biome}`, `${at}/colours`);
  const seen = new Set<string>();
  const colours: BiomeMapColour[] = [];
  for (const [i, c] of (o.colours as unknown[]).entries()) {
    const p = `${at}/colours/${i}`;
    if (typeof c !== 'object' || c === null || Array.isArray(c)) return refuse('invalid_request', 'validation', "a colour row is {colour: '#rrggbb', biome}", p);
    const r = c as Record<string, unknown>;
    const k = Object.keys(r).find((x) => x !== 'colour' && x !== 'biome');
    if (k !== undefined) return refuse('invalid_request', 'validation', `unknown field ${k}`, `${p}/${k}`);
    if (typeof r.colour !== 'string' || !COLOUR_RE.test(r.colour)) return refuse('invalid_request', 'validation', 'colour is #rrggbb', `${p}/colour`);
    if (typeof r.biome !== 'string' || !ID_RE.test(r.biome)) return refuse('invalid_request', 'validation', 'biome is a biome resource id', `${p}/biome`);
    const colour = r.colour.toLowerCase();
    if (seen.has(colour)) return refuse('invalid_request', 'validation', `colour ${colour} is listed twice`, `${p}/colour`);
    seen.add(colour);
    colours.push({ colour, biome: r.biome });
  }
  return { ok: true, spec: { image: o.image, metresPerPixel: mpp, origin: [(origin as number[])[0]!, (origin as number[])[1]!], colours, tolerance } };
}

/** The 1 m samples (inclusive, x and z) a map covers: every sample whose centre lies inside the image. */
export function biomeMapSamples(spec: Pick<BiomeMapSpec, 'origin' | 'metresPerPixel'>, width: number, height: number): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const m = BIOME_GRID.sampleCells * VOXEL_SIZE_M;
  const lo = (o: number): number => Math.ceil(o / m - 0.5);
  const hi = (o: number, n: number): number => Math.ceil((o + n * spec.metresPerPixel) / m - 0.5) - 1;
  return { minX: lo(spec.origin[0]), maxX: hi(spec.origin[0], width), minZ: lo(spec.origin[1]), maxZ: hi(spec.origin[1], height) };
}

/** The cells (inclusive, every row) a map's samples cover. */
export function biomeMapBox(spec: Pick<BiomeMapSpec, 'origin' | 'metresPerPixel'>, width: number, height: number, rows: { readonly minY: number; readonly maxY: number }): CellBox {
  const s = biomeMapSamples(spec, width, height);
  const S = BIOME_GRID.sampleCells;
  return { minX: s.minX * S, maxX: s.maxX * S + S - 1, minY: rows.minY, maxY: rows.maxY, minZ: s.minZ * S, maxZ: s.maxZ * S + S - 1 };
}

/** The squared distance of two packed colours. */
function distance2(a: number, b: number): number {
  const dr = ((a >>> 16) & 255) - ((b >>> 16) & 255);
  const dg = ((a >>> 8) & 255) - ((b >>> 8) & 255);
  const db = (a & 255) - (b & 255);
  return dr * dr + dg * dg + db * db;
}

/**
 * Writes a map into the grids of biome layer `layerId` (`ids`: each biome resource's id in the layer's table): one
 * file a region column holding a biome (none where nothing matched), each handed to `put`. Returns the names written
 * and the colour report.
 */
export async function writeBiomeMapGrids(g: HeightmapGrid, layerId: number, source: HeightSource, spec: BiomeMapSpec, ids: ReadonlyMap<string, number>, put: HeightmapLevelsPut, counts: HeightmapWriteCounts): Promise<{ names: Set<string>; report: BiomeMapReport }> {
  // The image's colours counted, a strip at a time.
  const pixels = new Map<number, number>();
  for (let y = 0; y < source.height; y += HEIGHTMAP_PASS_ROWS) {
    const n = Math.min(HEIGHTMAP_PASS_ROWS, source.height - y);
    counts.rows.hold(n);
    const rows = await source.rows(y, n);
    for (let i = 0; i < rows.length; i++) pixels.set(rows[i]!, (pixels.get(rows[i]!) ?? 0) + 1);
    counts.rows.hold(0);
  }
  // Each colour found: the listed colour it takes (its index), or none.
  const listed = spec.colours.map((c) => parseInt(c.colour.slice(1), 16));
  const exact = spec.colours.map(() => 0);
  const near = spec.colours.map(() => 0);
  const unmatched: { colour: number; pixels: number }[] = [];
  const takes = new Map<number, number>();
  const tol2 = spec.tolerance * spec.tolerance;
  for (const [colour, n] of pixels) {
    let best = -1;
    let bestD = Infinity;
    listed.forEach((c, i) => {
      const d = distance2(colour, c);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    if (bestD === 0) exact[best] = exact[best]! + n;
    else if (bestD <= tol2) near[best] = near[best]! + n;
    else {
      unmatched.push({ colour, pixels: n });
      best = -1;
    }
    takes.set(colour, best < 0 ? 0 : (ids.get(spec.colours[best]!.biome) ?? 0));
  }
  unmatched.sort((a, b) => b.pixels - a.pixels || a.colour - b.colour);

  // The grids: a region tile row's image rows at a time.
  const E = g.grid.edge;
  const S = BIOME_GRID.sampleCells;
  const side = E / S;
  const regionSamples = g.footprint / S;
  const s = biomeMapSamples(spec, source.width, source.height);
  const window = new RowWindow(source, counts.rows);
  const names = new Set<string>();
  const sampleM = S * VOXEL_SIZE_M;
  const pixelOf = (sample: number, origin: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor(((sample + 0.5) * sampleM - origin) / spec.metresPerPixel)));
  let samples = 0;
  if (s.minX <= s.maxX && s.minZ <= s.maxZ) {
    for (let rz = Math.floor(s.minZ / regionSamples); rz <= Math.floor(s.maxZ / regionSamples); rz++) {
      const z0 = Math.max(s.minZ, rz * regionSamples);
      const z1 = Math.min(s.maxZ, rz * regionSamples + regionSamples - 1);
      await window.need(pixelOf(z0, spec.origin[1], source.height), pixelOf(z1, spec.origin[1], source.height));
      for (let rx = Math.floor(s.minX / regionSamples); rx <= Math.floor(s.maxX / regionSamples); rx++) {
        const x0 = Math.max(s.minX, rx * regionSamples);
        const x1 = Math.min(s.maxX, rx * regionSamples + regionSamples - 1);
        const tiles: PlacedColumnTile[] = [];
        for (let tz = Math.floor((z0 - rz * regionSamples) / side); tz <= Math.floor((z1 - rz * regionSamples) / side); tz++) {
          for (let tx = Math.floor((x0 - rx * regionSamples) / side); tx <= Math.floor((x1 - rx * regionSamples) / side); tx++) {
            const tile = new Uint16Array(side * side);
            const sx0 = rx * regionSamples + tx * side;
            const sz0 = rz * regionSamples + tz * side;
            let any = false;
            for (let z = Math.max(z0, sz0); z <= Math.min(z1, sz0 + side - 1); z++) {
              const j = pixelOf(z, spec.origin[1], source.height);
              for (let x = Math.max(x0, sx0); x <= Math.min(x1, sx0 + side - 1); x++) {
                const id = takes.get(window.at(pixelOf(x, spec.origin[0], source.width), j)) ?? 0;
                if (id === 0) continue;
                tile[(z - sz0) * side + (x - sx0)] = id;
                samples++;
                any = true;
              }
            }
            if (any) tiles.push({ tx, tz, tile: { kind: 'samples', channels: [tile] } });
          }
        }
        counts.tiles++;
        const bytes = tiles.length === 0 ? null : encodeColumnGrid({ worldId: g.worldId, layerId, rx, rz, edge: E, footprint: g.footprint, form: BIOME_GRID }, tiles, zstdCompress);
        if (bytes === null) continue;
        const name = columnGridFileName('c', rx, rz);
        put(name, bytes);
        names.add(name);
      }
    }
  }
  window.release();
  return {
    names,
    report: {
      format: source.format,
      width: source.width,
      height: source.height,
      colours: spec.colours.map((c, i) => ({ colour: c.colour, biome: c.biome, pixels: exact[i]!, near: near[i]! })),
      unmatched: { pixels: unmatched.reduce((n, u) => n + u.pixels, 0), colours: unmatched.slice(0, BIOME_MAP_REPORT_COLOURS).map((u) => ({ colour: hex(u.colour), pixels: u.pixels })) },
      samples,
    },
  };
}
