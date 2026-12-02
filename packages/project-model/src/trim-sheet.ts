/**
 * Trim sheets: one 2D texture set (albedo, normal, ORM) whose rows are
 * strips that tile along u, and the row table that says where each row is.
 *
 * Generated architecture draws every row as its own strip of geometry: u
 * runs along the strip in metres (times the row's texel density), v stays
 * inside the row's pixel bounds. A sheet is one texture of each kind, so it
 * costs a fraction of a texture array's memory, gives the strips the vertex
 * density that painted grime and wetness need, and lets rows differ in
 * height (a thin moulding beside a tall wall panel).
 *
 * Rows name semantic slots (`floor`, `lower_wall`, `baseboard`, …): a row
 * layout is the set of slots a generator asks for, and any sheet that has
 * those slots swaps in for another (`trimLayoutMissing`).
 *
 * Bleeding. A strip must show only its row, also where filtering reads
 * around the sample: bilinear reads a texel either side, mips average 2^L
 * pixels, and a floor seen at a grazing angle reaches deep into the chain.
 * Three rules keep each row's reads inside the row's own pixels:
 * - every row has `padding` pixels above and below that repeat its edge (or,
 *   for a row that tiles in v, continue its wrap) — the Texture Designer's
 *   gutter;
 * - the strip's v is inset by half a texel at the row's edges, so level 0
 *   reads only the row (`trimRowV`);
 * - the material caps the sampling footprint at the deepest mip level whose
 *   reads stay inside the padded row (`trimSheetSafeMipLevel`): past it a
 *   level-L texel would straddle the neighbour. Distant trims then alias a
 *   little rather than bleed; more padding (or rows aligned to 2^L) raises
 *   the cap.
 * The level bound assumes box-filtered mips (each level the mean of 2 × 2
 * texels, as the browsers' mip generation and the Texture Designer's
 * wrap-filtered mips are); a wider mip filter needs a pixel or two more
 * padding.
 *
 * Decal cells. A sheet may also hold square marks placed once (signs,
 * cracks, stains: the Texture Designer's `decals` layer): `cells` names
 * each one's pixel rectangle. Rows are strips; a cell is drawn by a decal
 * material that names the sheet and the cell (`decals.ts`), so a level
 * restyled by swapping its sheet swaps its decals too. Cells have their own
 * gutter in the image (the designer repeats their edges), not the rows'
 * padding.
 *
 * Trim data on trim meshes: R occlusion (0 open, 1 fully occluded), A
 * wetness; G and B are unused. It is an attribute of its own
 * (`TRIM_DATA_GLTF_ATTRIBUTE` in a model file), never COLOR_0: COLOR_0 always
 * means layer weights and wetness. Generated architecture writes it; a model
 * authored with the trim data in COLOR_0 (R occlusion, B wetness) has it
 * moved there when its file is checked. A mesh without it reads
 * (0, 0, 0, 0): dry and unoccluded. The material blends it with no texture
 * read of its own.
 *
 * Pure data rules, no I/O: the editor, the backend's padding check, the
 * renderer and the generator share them (`@thirdlight/project-model/trim-sheet`).
 */
import { MAX_TEXTURE_EDGE } from './content-limits';
import { ID_RE } from './validate';
import { isPlainObject } from '@thirdlight/shared';

/** A row's place on the sheet: pixel rows `top` (inclusive) to `bottom` (exclusive), counted from the image's top. */
export interface TrimRow {
  /** The semantic slot the row fills (an id: `floor`, `lower_wall`, …); unique on the sheet. */
  slot: string;
  top: number;
  bottom: number;
  /** Pixels per metre along u for this row (absent: the sheet's). */
  texelDensity?: number;
  /** The row tiles in v too (its padding continues its wrap, and strips may stack it up a wall). */
  tileV?: boolean;
}

/** A decal cell's place on the sheet: a named rectangle in pixels, [x, y] its top-left corner counted from the image's top-left. */
export interface TrimCell {
  /** The cell's name (an id), unique among the sheet's cells; decal materials name it. */
  name: string;
  /** [x, y, width, height] in pixels, inside the sheet. */
  rect: [number, number, number, number];
}

/** A trim sheet's row table (a trim material's `trim`). */
export interface TrimSheet {
  /** The sheet's size in pixels [width, height] (level 0 of its textures). */
  size: [number, number];
  /** Pixels per metre along u (each row may set its own). */
  texelDensity: number;
  /** Pixels above and below every row that repeat its edge (or continue its wrap). */
  padding: number;
  /** At least one row, or none on a decal page (a sheet with cells, used as a decal source): every reader takes none. */
  rows: TrimRow[];
  /** Decal cells (absent: none). */
  cells?: TrimCell[];
  /**
   * Rows are drawn at their real metre height (absent: the way sheets were
   * drawn before, each part fitted to a whole number of rows — stored sheets
   * keep their look until this is turned on). See `trimRunMapping`.
   */
  realHeight?: boolean;
}

/**
 * The largest sheet side (pixels): a sheet's textures are textures, so their
 * import limit is the sheet's (a larger table would validate and then name
 * pixels no texture of it can have).
 */
export const TRIM_SHEET_SIZE_MAX = MAX_TEXTURE_EDGE;
/** Texel density bounds (pixels per metre). */
export const TRIM_DENSITY_MIN = 1;
export const TRIM_DENSITY_MAX = 65536;
/** The most padding a row may declare (pixels). */
export const TRIM_PADDING_MAX = 256;
/** How far a kit piece's origin may sit from the bottom centre of its cells, and its size from whole cells (metres): the spec's piece placement rule, read by the piece checks and the kit preview. */
export const TRIM_PIECE_PLACE_TOLERANCE = 0.02;
/** A new sheet's values: 2048², 512 px/m (a 4 m wide strip), 8 px of padding — the trim sheet spec's and the Texture Designer's. */
export const TRIM_SHEET_DEFAULTS = { size: [2048, 2048] as [number, number], texelDensity: 512, padding: 8 } as const;
/**
 * The engine's neutral starter layout: the slots a generated room or
 * building asks for. A game's sheets may add slots of their own; a sheet
 * conforms to a layout when it has all of the layout's slots.
 */
export const TRIM_STARTER_LAYOUT: readonly string[] = ['floor', 'lower_wall', 'upper_wall', 'baseboard', 'crown', 'frame', 'column', 'bevel', 'emissive'];
/**
 * The starter layout's rows on a default sheet, as the trim sheet spec
 * (docs/manual/guides/trim-sheet-spec.md) lays them out: each row at its
 * real metre height (floor and upper wall 1 m, lower wall 0.5 m, baseboard
 * 0.156 m, …), bands of 8 px gutter + row + 8 px gutter starting on 16 px.
 * Fields (`tileV`) stack up a surface; trims are drawn once across a part.
 */
export const TRIM_STARTER_ROWS: readonly Readonly<TrimRow>[] = Object.freeze([
  { slot: 'floor', top: 8, bottom: 520, tileV: true },
  { slot: 'upper_wall', top: 536, bottom: 1048, tileV: true },
  { slot: 'lower_wall', top: 1064, bottom: 1320, tileV: true },
  { slot: 'baseboard', top: 1336, bottom: 1416 },
  { slot: 'crown', top: 1432, bottom: 1496 },
  { slot: 'frame', top: 1512, bottom: 1576 },
  { slot: 'column', top: 1592, bottom: 1720, tileV: true },
  { slot: 'bevel', top: 1736, bottom: 1768, tileV: true },
  { slot: 'emissive', top: 1784, bottom: 1848 },
]);
/**
 * How far a part may differ from its trim row's height and still have the
 * row fitted to it (a fraction of the row): within it the stretch does not
 * show (a 0.15 m baseboard on a 0.156 m row); past it the row is drawn at
 * its own height and a part tied to a style slider is a problem.
 */
export const TRIM_HEIGHT_TOLERANCE = 0.05;
/** Trim data channels (see the module comment). */
export const TRIM_DATA_OCCLUSION = 0;
export const TRIM_DATA_WETNESS = 3;
/**
 * The glTF attribute a model file keeps its trim data in (an application
 * attribute: the leading underscore); three's loader names it in lower case.
 */
export const TRIM_DATA_GLTF_ATTRIBUTE = '_TL_TRIM_DATA';

/** A problem with a row table: where (a JSON pointer below the table) and what. */
export interface TrimSheetError {
  path: string;
  message: string;
  /** An unknown field: the fields allowed there. */
  allowed?: readonly string[];
}

const SHEET_FIELDS = ['size', 'texelDensity', 'padding', 'rows', 'cells', 'realHeight'] as const;
const CELL_FIELDS = ['name', 'rect'] as const;
const ROW_FIELDS = ['slot', 'top', 'bottom', 'texelDensity', 'tileV'] as const;

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isNum = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/**
 * The table's shape problems (empty: valid): sizes and bounds in range,
 * slots unique, rows inside the sheet and not overlapping. Padding that is
 * too thin is a warning (`trimSheetProblems`), not an error: an
 * off-the-shelf sheet still draws.
 */
export function trimSheetErrors(v: unknown): TrimSheetError[] {
  const out: TrimSheetError[] = [];
  if (!isPlainObject(v)) return [{ path: '', message: 'a trim sheet is an object {size, texelDensity, padding, rows}' }];
  for (const k of Object.keys(v)) if (!(SHEET_FIELDS as readonly string[]).includes(k)) out.push({ path: `/${k}`, message: `unknown trim sheet field "${k}"`, allowed: SHEET_FIELDS });
  const size = v['size'];
  const sized = Array.isArray(size) && size.length === 2 && isInt(size[0], 1, TRIM_SHEET_SIZE_MAX) && isInt(size[1], 1, TRIM_SHEET_SIZE_MAX);
  if (!sized) out.push({ path: '/size', message: `size is [width, height] in pixels, 1-${TRIM_SHEET_SIZE_MAX} each` });
  if (!isNum(v['texelDensity'], TRIM_DENSITY_MIN, TRIM_DENSITY_MAX)) out.push({ path: '/texelDensity', message: `texelDensity is pixels per metre, ${TRIM_DENSITY_MIN}-${TRIM_DENSITY_MAX}` });
  if (!isInt(v['padding'], 0, TRIM_PADDING_MAX)) out.push({ path: '/padding', message: `padding is whole pixels, 0-${TRIM_PADDING_MAX}` });
  if (v['realHeight'] !== undefined && typeof v['realHeight'] !== 'boolean') out.push({ path: '/realHeight', message: 'realHeight is true or false' });
  const rows = v['rows'];
  // A decal page (the Texture Designer's: decal layers, no strips) is a sheet of cells with no row.
  const decalPage = Array.isArray(v['cells']) && v['cells'].length > 0;
  if (!Array.isArray(rows) || (rows.length === 0 && !decalPage)) {
    out.push({ path: '/rows', message: 'rows lists at least one row {slot, top, bottom} (none only on a decal page: a sheet with cells)' });
    return out;
  }
  const height = sized ? (size as number[])[1]! : TRIM_SHEET_SIZE_MAX;
  const slots = new Set<string>();
  const spans: [number, number, number][] = [];
  rows.forEach((r, i) => {
    const p = `/rows/${i}`;
    if (!isPlainObject(r)) {
      out.push({ path: p, message: 'a row is an object {slot, top, bottom, texelDensity?, tileV?}' });
      return;
    }
    for (const k of Object.keys(r)) if (!(ROW_FIELDS as readonly string[]).includes(k)) out.push({ path: `${p}/${k}`, message: `unknown row field "${k}"`, allowed: ROW_FIELDS });
    const slot = r['slot'];
    if (typeof slot !== 'string' || !ID_RE.test(slot)) out.push({ path: `${p}/slot`, message: 'a slot uses the id syntax [a-z0-9][a-z0-9_-]{0,63}' });
    else if (slots.has(slot)) out.push({ path: `${p}/slot`, message: `slot "${slot}" is used by two rows` });
    else slots.add(slot);
    const top = r['top'];
    const bottom = r['bottom'];
    if (!isInt(top, 0, height - 1)) out.push({ path: `${p}/top`, message: `top is a pixel row inside the sheet (0-${height - 1})` });
    if (!isInt(bottom, 1, height)) out.push({ path: `${p}/bottom`, message: `bottom is a pixel row inside the sheet (1-${height}), exclusive` });
    else if (isInt(top, 0, height - 1)) {
      if (bottom <= top) out.push({ path: `${p}/bottom`, message: 'bottom is below top (a row is at least one pixel tall)' });
      else spans.push([top, bottom, i]);
    }
    if (r['texelDensity'] !== undefined && !isNum(r['texelDensity'], TRIM_DENSITY_MIN, TRIM_DENSITY_MAX)) out.push({ path: `${p}/texelDensity`, message: `texelDensity is pixels per metre, ${TRIM_DENSITY_MIN}-${TRIM_DENSITY_MAX}` });
    if (r['tileV'] !== undefined && typeof r['tileV'] !== 'boolean') out.push({ path: `${p}/tileV`, message: 'tileV is true or false' });
  });
  spans.sort((a, b) => a[0] - b[0]);
  for (let k = 1; k < spans.length; k++) {
    const [top, , i] = spans[k]!;
    const [, prevBottom, j] = spans[k - 1]!;
    if (top < prevBottom) out.push({ path: `/rows/${i}/top`, message: `row ${i} overlaps row ${j}` });
  }
  if (v['cells'] !== undefined) cellErrors(v['cells'], sized ? (size as number[])[0]! : TRIM_SHEET_SIZE_MAX, height, out);
  return out;
}

/** The decal cells' problems: names unique, rectangles at least a pixel and inside the sheet. */
function cellErrors(cells: unknown, width: number, height: number, out: TrimSheetError[]): void {
  if (!Array.isArray(cells)) {
    out.push({ path: '/cells', message: 'cells lists decal cells {name, rect: [x, y, width, height]}' });
    return;
  }
  const names = new Set<string>();
  cells.forEach((c, i) => {
    const p = `/cells/${i}`;
    if (!isPlainObject(c)) {
      out.push({ path: p, message: 'a cell is an object {name, rect: [x, y, width, height]}' });
      return;
    }
    for (const k of Object.keys(c)) if (!(CELL_FIELDS as readonly string[]).includes(k)) out.push({ path: `${p}/${k}`, message: `unknown cell field "${k}"`, allowed: CELL_FIELDS });
    const name = c['name'];
    if (typeof name !== 'string' || !ID_RE.test(name)) out.push({ path: `${p}/name`, message: 'a cell name uses the id syntax [a-z0-9][a-z0-9_-]{0,63}' });
    else if (names.has(name)) out.push({ path: `${p}/name`, message: `cell "${name}" is listed twice` });
    else names.add(name);
    const r = c['rect'];
    const ok = Array.isArray(r) && r.length === 4 && isInt(r[0], 0, width - 1) && isInt(r[1], 0, height - 1) && isInt(r[2], 1, width) && isInt(r[3], 1, height);
    if (!ok) out.push({ path: `${p}/rect`, message: `rect is [x, y, width, height] in whole pixels inside the ${width} × ${height} sheet` });
    else if ((r[0] as number) + (r[2] as number) > width || (r[1] as number) + (r[3] as number) > height) out.push({ path: `${p}/rect`, message: `the cell runs off the ${width} × ${height} sheet` });
  });
}

/** The table in canonical form: rows by top, optional fields only when set. */
export function canonicalTrimSheet(s: TrimSheet): TrimSheet {
  return {
    size: [s.size[0], s.size[1]],
    texelDensity: s.texelDensity,
    padding: s.padding,
    rows: [...s.rows]
      .sort((a, b) => a.top - b.top)
      .map((r) => ({ slot: r.slot, top: r.top, bottom: r.bottom, ...(r.texelDensity !== undefined ? { texelDensity: r.texelDensity } : {}), ...(r.tileV === true ? { tileV: true } : {}) })),
    // Cells keep their order (the order a picker lists them in); an empty list is no list, so a sheet without cells keeps its bytes.
    ...(s.cells !== undefined && s.cells.length > 0 ? { cells: s.cells.map((c) => ({ name: c.name, rect: [c.rect[0], c.rect[1], c.rect[2], c.rect[3]] as TrimCell['rect'] })) } : {}),
    // Off is no field, so a sheet stored before the flag keeps its bytes.
    ...(s.realHeight === true ? { realHeight: true } : {}),
  };
}

/** The decal cell named `name`, or null. */
export function trimCellOf(sheet: TrimSheet, name: string): TrimCell | null {
  return sheet.cells?.find((c) => c.name === name) ?? null;
}

/** A cell's size in metres at the sheet's texel density (the size a decal shows it at without stretching). */
export function trimCellMetres(sheet: TrimSheet, cell: TrimCell): [number, number] {
  return [cell.rect[2] / sheet.texelDensity, cell.rect[3] / sheet.texelDensity];
}

/**
 * Equal rows, one per slot, down the sheet: each band is height / count
 * pixels rounded down to the alignment below, the row its middle with
 * `padding` pixels left above and below (the default layout; rows may then
 * be moved to unequal heights).
 */
export function equalTrimRows(height: number, slots: readonly string[], padding: number): TrimRow[] {
  const n = Math.max(1, slots.length);
  // Bands start on multiples of the power of two nearest twice the padding (at most), so mip texels that deep
  // never straddle two bands (the Texture Designer aligns its bands the same way); the rest of the height is left over.
  const align = padding > 0 ? 2 ** Math.floor(Math.log2(2 * padding)) : 1;
  const band = Math.max(1, Math.floor(height / n / align) * align) || Math.floor(height / n);
  const pad = Math.max(0, Math.min(padding, Math.floor((band - 1) / 2)));
  return slots.map((slot, i) => ({ slot, top: i * band + pad, bottom: (i + 1) * band - pad }));
}

/** A new sheet: the starter rows at their real heights on the default sheet (the spec's layout). */
export function defaultTrimSheet(): TrimSheet {
  const { size, texelDensity, padding } = TRIM_SHEET_DEFAULTS;
  return { size: [size[0], size[1]], texelDensity, padding, rows: TRIM_STARTER_ROWS.map((r) => ({ ...r })), realHeight: true };
}

/** The row filling `slot`, or null. */
export function trimRowOf(sheet: TrimSheet, slot: string): TrimRow | null {
  return sheet.rows.find((r) => r.slot === slot) ?? null;
}

/** The layout's slots the sheet lacks (empty: the sheet conforms and swaps in for any other that does). */
export function trimLayoutMissing(sheet: TrimSheet, slots: readonly string[]): string[] {
  const have = new Set(sheet.rows.map((r) => r.slot));
  return slots.filter((s) => !have.has(s));
}

/** A row's pixels per metre along u. */
export function trimRowDensity(sheet: TrimSheet, row: TrimRow): number {
  return row.texelDensity ?? sheet.texelDensity;
}

/** A row's height in metres at its density: how tall a strip is with square texels. */
export function trimRowMetres(sheet: TrimSheet, row: TrimRow): number {
  return (row.bottom - row.top) / trimRowDensity(sheet, row);
}

/**
 * How a strip of `row` covers a run of a part `length` metres long (a
 * profile segment, or several of a smooth profile wearing one row), as the
 * row is drawn there. Positions along the run are metres from its start;
 * `topAtStart` says which end the row's top pixels go at (the higher one).
 *
 * - `stacks`: how many times the row repeats; `at` gives, for a position,
 *   which repeat holds it and where across the row it lies (0 the row's top
 *   edge, 1 its bottom). `boundaries` are the positions where one repeat
 *   gives way to the next (or where the row's edge starts to repeat), which
 *   need a vertex of their own.
 *
 * A sheet without `realHeight` fits every part to a whole number of rows,
 * stretched to the run (the way stored sheets have always drawn). With it:
 * - a field (`tileV`) repeats at its own height from the run's lower end,
 *   the last repeat cut where the run ends (the row tiles in v, so the cut
 *   repeat continues the one below it seamlessly; nothing is stretched);
 * - a trim is drawn once: fitted when the run is within
 *   `TRIM_HEIGHT_TOLERANCE` of the row (or `curved`: a moulding's row is
 *   painted to wrap its curve), else at its own height from the run's top —
 *   a shorter part shows the row's top, a taller one the row's bottom edge
 *   carried on below it (the padding repeats that edge, so nothing of the
 *   neighbour is read).
 */
export interface TrimRunMapping {
  stacks: number;
  boundaries: number[];
  /** Which repeat holds position `d` (metres from the run's start; ask at a cell's middle, a boundary is ambiguous). */
  stackAt(d: number): number;
  /** Where across the row position `d` lies for repeat `stack` (0 its top edge, 1 its bottom; clamped). */
  acrossAt(d: number, stack: number): number;
}

export function trimRunMapping(sheet: TrimSheet, row: TrimRow, length: number, topAtStart: boolean, curved = false): TrimRunMapping {
  const rowMetres = trimRowMetres(sheet, row);
  const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
  const L = Math.max(length, 1e-9);
  const fitted = (stacks: number): TrimRunMapping => {
    const step = L / stacks;
    const boundaries: number[] = [];
    for (let q = 1; q < stacks; q++) boundaries.push(q * step);
    return {
      stacks,
      boundaries,
      stackAt: (d) => Math.max(0, Math.min(stacks - 1, Math.floor(d / step))),
      acrossAt: (d, stack) => {
        const local = d / step - stack;
        return clamp01(topAtStart ? local : 1 - local);
      },
    };
  };
  if (sheet.realHeight !== true) return fitted(Math.max(1, Math.round(L / rowMetres)));
  // From the run's lower end (fields) or its top (trims): where the row's repeats are counted from.
  const fromLow = (d: number): number => (topAtStart ? L - d : d);
  const ofLow = (x: number): number => (topAtStart ? L - x : x);
  if (row.tileV === true) {
    const stacks = Math.max(1, Math.ceil(L / rowMetres - 1e-6));
    const boundaries: number[] = [];
    for (let q = 1; q < stacks; q++) boundaries.push(ofLow(q * rowMetres));
    boundaries.sort((a, b) => a - b);
    const stackOf = (x: number): number => Math.max(0, Math.min(stacks - 1, Math.floor(x / rowMetres + 1e-9)));
    return {
      stacks,
      boundaries,
      stackAt: (d) => stackOf(fromLow(d)),
      acrossAt: (d, stack) => clamp01(1 - (fromLow(d) / rowMetres - stack)),
    };
  }
  if (curved || Math.abs(L - rowMetres) <= TRIM_HEIGHT_TOLERANCE * rowMetres) return fitted(1);
  // Once, at its own height from the top: the top's distance down the run is the place across the row.
  const fromTop = (d: number): number => (topAtStart ? d : L - d);
  return {
    stacks: 1,
    boundaries: rowMetres < L ? [topAtStart ? rowMetres : L - rowMetres] : [],
    stackAt: () => 0,
    acrossAt: (d) => clamp01(fromTop(d) / rowMetres),
  };
}

/**
 * The v range a strip of `row` spans, [at its top edge, at its bottom edge]:
 * the row's pixel bounds inset by half a texel, so bilinear filtering at
 * level 0 reads only the row's pixels. v counts from the image's top (glTF's
 * convention, the engine's textures are not flipped).
 */
export function trimRowV(sheet: TrimSheet, row: TrimRow): [number, number] {
  const h = sheet.size[1];
  const top = row.top + 0.5;
  const bottom = Math.max(top, row.bottom - 0.5);
  return [top / h, bottom / h];
}

/** u at `metres` along a strip of `row` (the sampler repeats u: a strip runs on past the sheet's width). */
export function trimU(sheet: TrimSheet, row: TrimRow, metres: number): number {
  return (metres * trimRowDensity(sheet, row)) / sheet.size[0];
}

/** v at `t` across a strip of `row` (0 its top edge, 1 its bottom edge; inset, see `trimRowV`). */
export function trimV(sheet: TrimSheet, row: TrimRow, t: number): number {
  const [v0, v1] = trimRowV(sheet, row);
  return v0 + (v1 - v0) * Math.max(0, Math.min(1, t));
}

/**
 * A strip's texture coordinates into `out` (xy pairs from `offset`): vertex
 * i is `along[i]` metres along the strip and `across[i]` (0 top edge, 1
 * bottom edge) across it. Flat arrays, no allocation per vertex: the
 * generator writes whole chunks with it.
 */
export function writeTrimStripUvs(sheet: TrimSheet, row: TrimRow, along: ArrayLike<number>, across: ArrayLike<number>, out: Float32Array, offset = 0): void {
  const su = trimRowDensity(sheet, row) / sheet.size[0];
  const [v0, v1] = trimRowV(sheet, row);
  const n = Math.min(along.length, across.length);
  for (let i = 0; i < n; i++) {
    const t = across[i]!;
    out[offset + i * 2] = along[i]! * su;
    out[offset + i * 2 + 1] = v0 + (v1 - v0) * (t < 0 ? 0 : t > 1 ? 1 : t);
  }
}

/** A vertex's trim data into `out` at vertex `i` (RGBA floats; each value clamped to 0–1). */
export function writeTrimVertexColour(out: Float32Array, i: number, occlusion: number, wetness: number): void {
  const c = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0);
  out[i * 4 + TRIM_DATA_OCCLUSION] = c(occlusion);
  out[i * 4 + 1] = 0;
  out[i * 4 + 2] = 0;
  out[i * 4 + TRIM_DATA_WETNESS] = c(wetness);
}

/** The mip levels a sheet's textures have (a full chain down to 1 × 1). */
export function trimSheetMipLevels(sheet: TrimSheet): number {
  return Math.floor(Math.log2(Math.max(sheet.size[0], sheet.size[1]))) + 1;
}

/**
 * Whether every pixel bilinear filtering reads at mip level `level` for the
 * level-0 pixel coordinate `y` (along an axis `size` pixels long) lies in
 * [lo, hi). A read past the image's end is outside, unless `clampEdges`:
 * then it reads the edge texel (a clamping sampler), which must lie inside
 * too. Trim rows wrap (no clamp); decal pages clamp.
 */
export function bilinearReadsInside(size: number, level: number, y: number, lo: number, hi: number, clampEdges = false): boolean {
  const texels = Math.max(1, Math.floor(size / 2 ** level));
  const s = size / texels;
  const yl = y / s - 0.5;
  const i0 = Math.floor(yl);
  const f = yl - i0;
  const used = f < 1e-9 ? [i0] : f > 1 - 1e-9 ? [i0 + 1] : [i0, i0 + 1];
  return used.every((i0) => {
    const i = clampEdges ? Math.max(0, Math.min(texels - 1, i0)) : i0;
    return i >= 0 && i < texels && i * s >= lo - 1e-9 && (i + 1) * s <= hi + 1e-9;
  });
}

/**
 * The deepest mip level at which a strip of `row` reads only the row and its
 * padding (bilinear, at both inset edges; trilinear blends two levels at
 * most this deep): every level up to it is safe. The padded band ends at the
 * sheet's edges (the wrap there reads the other side's row) and where a
 * neighbour's padding begins.
 */
export function trimSafeMipLevel(sheet: TrimSheet, row: TrimRow): number {
  const h = sheet.size[1];
  // The padded band, less any pixels a neighbour's padding claims too (whose they hold is not known).
  let lo = Math.max(0, row.top - sheet.padding);
  let hi = Math.min(h, row.bottom + sheet.padding);
  for (const o of sheet.rows) {
    if (o === row) continue;
    if (o.top >= row.bottom) hi = Math.max(row.bottom, Math.min(hi, o.top - sheet.padding));
    else if (o.bottom <= row.top) lo = Math.min(row.top, Math.max(lo, o.bottom + sheet.padding));
  }
  const [v0, v1] = trimRowV(sheet, row);
  const levels = trimSheetMipLevels(sheet);
  let safe = 0;
  for (let l = 1; l < levels; l++) {
    if (!bilinearReadsInside(h, l, v0 * h, lo, hi) || !bilinearReadsInside(h, l, v1 * h, lo, hi)) break;
    safe = l;
  }
  return safe;
}

/** The deepest mip level safe for every row (`trimSafeMipLevel`): the material's sampling cap. */
export function trimSheetSafeMipLevel(sheet: TrimSheet): number {
  let safe = trimSheetMipLevels(sheet) - 1;
  for (const r of sheet.rows) safe = Math.min(safe, trimSafeMipLevel(sheet, r));
  return safe;
}

/**
 * The longest a pixel's texture footprint may be (in level-0 texels) before
 * the sampler would read past the safe mip level: the material shortens the
 * screen-space derivatives it samples with to this.
 */
export function trimMaxFootprint(sheet: TrimSheet): number {
  return 2 ** trimSheetSafeMipLevel(sheet);
}

/** A warning about a sheet (it draws, but may bleed or blur). */
export interface TrimSheetProblem {
  /** The row's slot, or null for the sheet. */
  slot: string | null;
  message: string;
}

/**
 * What to fix in a valid table: padding of 0 (rows bleed into each other
 * once mips are read), padded rows that overlap a neighbour's padding or run
 * off the sheet (the padding there is not the row's), a sheet whose sides
 * are not powers of two (mips no longer halve evenly: the bounds above are
 * approximate), and the safe mip level when it is shallow.
 */
export function trimSheetProblems(sheet: TrimSheet): TrimSheetProblem[] {
  const out: TrimSheetProblem[] = [];
  const [w, h] = sheet.size;
  const pow2 = (n: number): boolean => (n & (n - 1)) === 0;
  if (!pow2(w) || !pow2(h)) out.push({ slot: null, message: `the sheet is ${w} × ${h}: sides that are powers of two keep every mip level aligned with the rows` });
  if (sheet.padding === 0) out.push({ slot: null, message: 'no padding: filtering reads the next row as soon as the sheet is drawn smaller than its size (8 px is usual)' });
  const rows = [...sheet.rows].sort((a, b) => a.top - b.top);
  rows.forEach((r, i) => {
    const next = rows[i + 1];
    if (r.top - sheet.padding < 0) out.push({ slot: r.slot, message: `its padding above runs off the sheet (top ${r.top} < padding ${sheet.padding})` });
    if (r.bottom + sheet.padding > h) out.push({ slot: r.slot, message: `its padding below runs off the sheet (bottom ${r.bottom} + padding ${sheet.padding} > ${h})` });
    if (next !== undefined && r.bottom + sheet.padding > next.top - sheet.padding) out.push({ slot: r.slot, message: `${next.top - r.bottom} px to "${next.slot}" below: two paddings need ${2 * sheet.padding}` });
  });
  const safe = trimSheetSafeMipLevel(sheet);
  const levels = trimSheetMipLevels(sheet);
  if (safe < levels - 1 && safe < 3) {
    const worst = rows.filter((r) => trimSafeMipLevel(sheet, r) === safe).map((r) => r.slot);
    out.push({ slot: null, message: `mip levels past ${safe} would bleed (${worst.join(', ')}): sampling stops there, so trims alias when drawn at under 1/${2 ** safe} of their size; more padding raises it` });
  }
  return out;
}

/** The padding pixels that differ from what the row repeats there (a sheet's image checked against its table). */
export interface TrimPaddingProblem {
  slot: string;
  side: 'above' | 'below';
  /** The worst pixel row (sheet pixels) and its largest channel difference (0–255). */
  y: number;
  difference: number;
}

/**
 * Check a sheet image (8-bit RGBA, rows top first) against its table: each
 * row's padding should repeat its edge row (a row that tiles in v: continue
 * its wrap — padding row k above holds the row's k-th row from the bottom).
 * Differences up to `tolerance` (a channel, 0–255) pass: lossy compression
 * moves pixels a little. Padding off the sheet is not read (the problems
 * list says so).
 */
export function trimPaddingProblems(rgba: Uint8Array, width: number, height: number, sheet: TrimSheet, tolerance = 8): TrimPaddingProblem[] {
  const out: TrimPaddingProblem[] = [];
  if (width !== sheet.size[0] || height !== sheet.size[1]) return out;
  const rowDiff = (a: number, b: number): number => {
    let worst = 0;
    const oa = a * width * 4;
    const ob = b * width * 4;
    for (let x = 0; x < width * 4; x++) {
      if ((x & 3) === 3) continue;
      const d = Math.abs(rgba[oa + x]! - rgba[ob + x]!);
      if (d > worst) worst = d;
    }
    return worst;
  };
  for (const r of sheet.rows) {
    const rowsTall = r.bottom - r.top;
    for (const side of ['above', 'below'] as const) {
      let worst = 0;
      let at = -1;
      for (let k = 1; k <= sheet.padding; k++) {
        const y = side === 'above' ? r.top - k : r.bottom - 1 + k;
        if (y < 0 || y >= height) break;
        // The pixel row the padding should repeat: the edge, or (tiling in v) the wrap's continuation.
        const src = r.tileV === true ? (side === 'above' ? r.bottom - 1 - ((k - 1) % rowsTall) : r.top + ((k - 1) % rowsTall)) : side === 'above' ? r.top : r.bottom - 1;
        const d = rowDiff(y, src);
        if (d > worst) {
          worst = d;
          at = y;
        }
      }
      if (worst > tolerance) out.push({ slot: r.slot, side, y: at, difference: worst });
    }
  }
  return out;
}

/** A Texture Designer trim export's layout (`layout.json`, format trim/1) read as a row table. */
export type TrimLayoutImport = { ok: true; sheet: TrimSheet; skipped: string[] } | { ok: false; message: string };

/**
 * A row table from the Texture Designer's `layout.json` (format `trim/1`):
 * the sheet's size, texel density and gutter (the padding), one row per
 * strip layer (`tile_u` / `tile_uv`, by its pixel bounds; `tile_uv` tiles in
 * v), and the cells of its decal layers (`cells`, each by its `px_rect`).
 * A layer that is neither is listed in `skipped`.
 */
export function trimSheetFromLayout(json: unknown): TrimLayoutImport {
  if (!isPlainObject(json) || json['format'] !== 'trim/1') return { ok: false, message: 'not a trim sheet layout (layout.json, format "trim/1")' };
  const size = json['size'];
  const density = json['texel_density_px_per_m'];
  const gutter = json['gutter_px'];
  const layers = json['layers'];
  if (!Array.isArray(size) || size.length !== 2 || !isInt(size[0], 1, TRIM_SHEET_SIZE_MAX) || !isInt(size[1], 1, TRIM_SHEET_SIZE_MAX)) return { ok: false, message: 'layout.json: size is not [width, height]' };
  if (!isNum(density, TRIM_DENSITY_MIN, TRIM_DENSITY_MAX)) return { ok: false, message: 'layout.json: texel_density_px_per_m is missing' };
  if (!Array.isArray(layers)) return { ok: false, message: 'layout.json: layers is missing' };
  const rows: TrimRow[] = [];
  const cells: TrimCell[] = [];
  const skipped: string[] = [];
  for (const l of layers) {
    if (!isPlainObject(l) || typeof l['name'] !== 'string') continue;
    if (l['kind'] === 'decals') {
      for (const c of Array.isArray(l['cells']) ? (l['cells'] as unknown[]) : []) {
        const r = isPlainObject(c) ? c['px_rect'] : undefined;
        if (isPlainObject(c) && typeof c['name'] === 'string' && Array.isArray(r) && r.length === 4) cells.push({ name: c['name'], rect: [r[0], r[1], r[2], r[3]] });
      }
      continue;
    }
    const px = l['px'];
    if (!Array.isArray(px) || px.length !== 2 || typeof px[0] !== 'number' || typeof px[1] !== 'number') {
      skipped.push(l['name']);
      continue;
    }
    rows.push({ slot: l['name'], top: px[0], bottom: px[1], ...(l['kind'] === 'tile_uv' ? { tileV: true } : {}) });
  }
  // The Texture Designer paints every row at its real height (one density for the sheet): an imported table draws them so.
  const sheet: TrimSheet = { size: [size[0], size[1]], texelDensity: density, padding: isInt(gutter, 0, TRIM_PADDING_MAX) ? gutter : 0, rows, ...(cells.length > 0 ? { cells } : {}), realHeight: true };
  const errors = trimSheetErrors(sheet);
  if (errors.length > 0) return { ok: false, message: `layout.json: ${errors[0]!.path} ${errors[0]!.message}` };
  return { ok: true, sheet: canonicalTrimSheet(sheet), skipped };
}
