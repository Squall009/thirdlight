/**
 * The streaming jobs a worker runs (stream-job.ts has the contract): the
 * per-cell work of streaming done off the main thread, which then only
 * adopts the returned arrays.
 *
 * Each job works in a private scratch store holding just the chunks it was
 * sent, emptied again when it ends, so a worker keeps no world state: any
 * worker can run any job, and a worker that is replaced loses nothing.
 * The decompressor is passed in (fzstd in browser workers; any zstd frame
 * decoder in Node), keeping this module free of codecs and Node built-ins.
 */
import { decodeFarLiquidChannel } from './far-liquid';
import { farLiquidBankRects, farLiquidRects } from './far-liquid-build';
import { decodeFarGasChannel } from './far-gas';
import { farGasBoxes } from './far-gas-build';
import { apronVoxelAt, checkApron, checkRadius } from './apron';
import { jobRadius } from './assembly';
import { assemblyRules } from './rule-registry';
import { deriveSectionCollisionsWithApron, deriveSectionPartsWithApron, deriveSectionsWithApron, deriveWithApron, SURFACE_KEEPING_PARTS, type ChunkFlow, type ChunkPieces, type SectionResult } from './derive-assembly';
import type { ReliefOptions } from './relief-mesh';
import { pieceTableOf } from './piece-table';
import { collisionPartTransfer, derivedTransfer, encodeDerived } from './derived-data';
import { liquidBuffers } from './derived-liquid';
import { SEA_COMPOSE_JOB, seaComposeJob } from './sea';
import { crc32 } from '@thirdlight/shared';
import { CellDelta } from './cell-delta';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import { payloadTransfer } from './chunk-wire';
import { CHUNK_EDGES, chunkGrid, chunkOfKey, type ChunkEdge } from './coords';
import { applyEdit } from './edit-apply';
import { canonicalEditCommand } from './edit-command';
import type { JobHandlers, JobResult } from './job-worker';
import { createWorldStore, type PaletteStore } from './palette-store';
import { ALL_DERIVED_PARTS, DERIVED_PART, MATERIAL_AIR, valueMaterial, type VoxelRecord } from './record';
import { regionChunkCodecBytes, type RegionChunkRead } from './region-file';
import { applySaveChunk, baseChunkHash, sameHash, saveContentFromPayload } from './save-file';
import { stampShapeHash, type StampResolver } from './stamp-shape';
import { encodeUndoRecord } from './undo-store';
import { downsampleMip } from './voxel-mips';
import { buildFaceSeam, type SeamFaceInput } from './lod-seam';
import { farBricksInside, farBricksTransfer, type FarBricks } from './far-bricks';
import { bakedFarBricks } from './far-bricks-baked';
import { brickFarNodeBy } from './far-bricks-faces';
import { farMeshTransfer, meshFarNode, type FarMeshInput } from './far-mesh';
import { farGroundFields, farGroundTops, type FarGroundFieldsInput, type FarGroundInput } from './far-ground';
import { surfaceFieldsTransfer, type SurfaceFieldColumns } from './surface-fields';
import { surfaceFieldsOfColumn, type SurfaceFieldsInput } from './surface-fields-job';
import type { ApplySaveInput, ApplySaveOutput, ChunkRef, DeriveInput, DeriveOutput, EditInput, EditOutput, LoadInput, LoadOutput, MipInput, MipOutput, StoredChunk } from './stream-job';

export interface StreamHandlerOptions {
  /** Decompresses one stored chunk's zstd frame. */
  decompress(bytes: Uint8Array): Uint8Array;
}

const scratch = new Map<number, PaletteStore>();

/** The worker's scratch store for an edge (empty between jobs). */
function storeFor(edge: ChunkEdge): PaletteStore {
  if (!CHUNK_EDGES.includes(edge)) throw new RangeError(`chunk edge ${String(edge)}`);
  let s = scratch.get(edge);
  if (s === undefined) {
    s = createWorldStore(chunkGrid(edge), 'worker');
    scratch.set(edge, s);
  }
  return s;
}

/** Empties a scratch store (whatever a job left in it). */
function clear(store: PaletteStore): void {
  const c = { cx: 0, cy: 0, cz: 0 };
  for (const key of [...store.chunkKeys()]) {
    chunkOfKey(store.grid, key, c);
    store.dropChunk(c.cx, c.cy, c.cz);
  }
}

function checkRef(c: ChunkRef): void {
  for (const v of [c.grid, c.cx, c.cy, c.cz]) if (!Number.isInteger(v)) throw new RangeError('chunk reference is not integers');
}

/** A stored chunk as a region read, for the shared decompress-and-check path. */
function readOf(c: ChunkRef, b: StoredChunk): RegionChunkRead {
  if ('uniform' in b) return b.uniform === 0 ? { cx: c.cx, cy: c.cy, cz: c.cz, kind: 'air' } : { cx: c.cx, cy: c.cy, cz: c.cz, kind: 'uniform', value: b.uniform };
  return { cx: c.cx, cy: c.cy, cz: c.cz, kind: 'stored', bytes: b.stored, raw: b.raw };
}

/** Puts a chunk's codec bytes (null: air) into the store. */
function put(store: PaletteStore, c: ChunkRef, codec: Uint8Array | null): void {
  if (codec === null) store.dropChunk(c.cx, c.cy, c.cz);
  else store.decodeChunk(c.cx, c.cy, c.cz, codec);
}

function load(opts: StreamHandlerOptions, raw: unknown): JobResult {
  const input = raw as LoadInput;
  checkRef(input.chunk);
  const store = storeFor(input.edge);
  const c = input.chunk;
  try {
    const t0 = performance.now();
    const read = readOf(c, input.bytes);
    const codec = regionChunkCodecBytes(store.grid, read, opts.decompress);
    const t1 = performance.now();
    put(store, c, codec);
    const payload = store.chunkPayload(c.cx, c.cy, c.cz, false);
    const t2 = performance.now();
    const output: LoadOutput = { payload, hash: input.hash ? baseChunkHash(store.grid, codec) : null, decompressUs: (t1 - t0) * 1000, decodeUs: (t2 - t1) * 1000 };
    return { output, transfer: payloadTransfer(payload, output.hash === null ? [] : [output.hash.buffer as ArrayBuffer]) };
  } finally {
    clear(store);
  }
}

function applySave(opts: StreamHandlerOptions, raw: unknown): JobResult {
  const input = raw as ApplySaveInput;
  checkRef(input.chunk);
  const store = storeFor(input.edge);
  const c = input.chunk;
  try {
    const codec = input.base === null ? null : regionChunkCodecBytes(store.grid, readOf(c, input.base), opts.decompress);
    const baseNow = baseChunkHash(store.grid, codec);
    const mismatch = !sameHash(baseNow, input.expect);
    const applied = !mismatch || input.onMismatch === 'save';
    put(store, c, codec);
    if (applied) applySaveChunk(store, { grid: c.grid, cx: c.cx, cy: c.cy, cz: c.cz, base: input.expect, content: saveContentFromPayload(store.grid, input.content.kind, input.content.payload) }, !mismatch);
    const payload = store.chunkPayload(c.cx, c.cy, c.cz, false);
    const output: ApplySaveOutput = { payload, mismatch, applied, baseNow };
    return { output, transfer: payloadTransfer(payload, [baseNow.buffer as ArrayBuffer]) };
  } finally {
    clear(store);
  }
}

function edit(raw: unknown): JobResult {
  const input = raw as EditInput;
  const store = storeFor(input.edge);
  try {
    const cmd = canonicalEditCommand(input.command);
    const held = new Set<string>();
    for (const { chunk, payload } of input.chunks) {
      checkRef(chunk);
      if (chunk.grid !== cmd.grid) throw new RangeError(`edit job: chunk of grid ${chunk.grid} for a command on grid ${cmd.grid}`);
      store.adoptPayload(chunk.cx, chunk.cy, chunk.cz, payload);
      held.add(`${chunk.cx},${chunk.cy},${chunk.cz}`);
    }
    const shapes = new Map((input.stamps ?? []).map((s) => [s.id, { shape: s.shape, hash: stampShapeHash(s.shape) }]));
    const stamps: StampResolver = (id) => shapes.get(id);
    const outcome = applyEdit({ store: (g) => (g === cmd.grid ? store : undefined) }, cmd, { stamps, loaded: (_g, cx, cy, cz) => held.has(`${cx},${cy},${cz}`) });
    const undo = encodeUndoRecord(store.grid, outcome.chunks);
    const chunks = outcome.chunks.map((u) => ({ chunk: { grid: u.grid, cx: u.cx, cy: u.cy, cz: u.cz }, payload: store.chunkPayload(u.cx, u.cy, u.cz, false) }));
    const output: EditOutput = { cells: outcome.cells, chunks, undo, fields: outcome.fields, parts: outcome.parts, materialSwaps: outcome.materialSwaps };
    const transfer: ArrayBuffer[] = [undo.buffer as ArrayBuffer];
    for (const ch of chunks) payloadTransfer(ch.payload, transfer);
    return { output, transfer };
  } finally {
    clear(store);
  }
}

/** FNV-1a over 32-bit words. */
function fnv(words: Uint32Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < words.length; i++) {
    let w = words[i]!;
    for (let b = 0; b < 4; b++) {
      h ^= w & 0xff;
      h = Math.imul(h, 0x01000193);
      w >>>= 8;
    }
  }
  return h >>> 0;
}

/**
 * Grows the set cells of `a` (a cube of side s, index (x·s + z)·s + y) by r
 * along one axis (stride: 1 for y, s for z, s² for x), into `out`: a cell
 * is set when any cell within r of it along that axis is. Running counts
 * make it O(cells) whatever r is.
 */
function dilate(a: Uint8Array, out: Uint8Array, s: number, r: number, stride: number): void {
  const lines = s * s;
  for (let line = 0; line < lines; line++) {
    // The first cell of the line: lines run over the two other axes.
    const hi = Math.floor(line / s);
    const lo = line % s;
    const base = stride === 1 ? line * s : stride === s ? hi * s * s + lo : hi * s + lo;
    let count = 0;
    for (let k = 0; k < Math.min(r, s); k++) count += a[base + k * stride]!;
    for (let i = 0; i < s; i++) {
      if (i + r < s) count += a[base + (i + r) * stride]!;
      if (i - r - 1 >= 0) count -= a[base + (i - r - 1) * stride]!;
      out[base + i * stride] = count > 0 ? 1 : 0;
    }
  }
}

function derive(raw: unknown): JobResult {
  const input = raw as DeriveInput;
  checkRef(input.chunk);
  const store = storeFor(input.edge);
  const g = store.grid;
  const e = g.edge;
  const r = input.radius;
  checkRadius(e, r);
  checkApron(input.apron);
  if (input.apron.edge !== e || input.apron.radius !== r) throw new RangeError('derive job: apron of another edge or radius');
  const c = input.chunk;
  try {
    store.adoptPayload(c.cx, c.cy, c.cz, input.payload);
    const parts = input.parts ?? ALL_DERIVED_PARTS;
    if ((parts & ALL_DERIVED_PARTS) !== parts || parts === 0) throw new RangeError(`derive job: parts ${parts}`);
    const level = input.level ?? 0;
    if (!Number.isInteger(level) || level < 0) throw new RangeError(`derive job: level ${String(level)}`);
    if (level > 0 && (input.rules === undefined || input.sections !== undefined || parts !== ALL_DERIVED_PARTS)) throw new RangeError('derive job: a chunk-tree node derives whole, with rules');
    const propCellsLevel = input.propCellsLevel ?? 1;
    if (!Number.isInteger(propCellsLevel) || propCellsLevel < 1) throw new RangeError(`derive job: prop cells from level ${String(propCellsLevel)}`);
    if (input.sections !== undefined) return deriveSections(store, input, parts);
    if (parts === DERIVED_PART.collision) throw new RangeError('derive job: collision alone is derived by sections');
    if ((parts & ~SURFACE_KEEPING_PARTS) === 0) {
      // Material and wetness feed only the shader data, a change between air and a medium only that medium's part:
      // each reads the chunk and a border one cell deep, no assembly evaluation.
      const [one] = deriveSectionPartsWithApron(g, input.apron, (out) => store.exportChunk(c.cx, c.cy, c.cz, out), e, [0], parts, jobFlow(input));
      const output: DeriveOutput = { solid: 0, exposed: 0, mask: null, hash: one!.hash, assembly: null, shader: one!.shader, ...(one!.liquid === undefined ? {} : { liquid: one!.liquid }), ...(one!.gas === undefined ? {} : { gas: one!.gas }) };
      return { output, transfer: partsTransfer(one!, []) };
    }
    if (input.rules !== undefined) {
      const rules = assemblyRules(input.rules);
      if (jobRadius(rules) !== r) throw new RangeError(`derive job: radius ${r} for rules ${rules.id} v${rules.version} (needs ${jobRadius(rules)})`);
      const assembly = deriveWithApron(g, rules, input.apron, (out) => store.exportChunk(c.cx, c.cy, c.cz, out), undefined, level, jobPieces(input), level === 0 ? jobRelief(input, 0) : null, level === 0 ? jobFlow(input) : null, propCellsLevel);
      const output: DeriveOutput = { solid: 0, exposed: 0, mask: null, hash: crc32(encodeDerived(assembly)), assembly, shader: null };
      return { output, transfer: derivedTransfer(assembly) };
    }
    const output = exposure(store, c, input);
    return { output, transfer: output.mask === null ? [] : [output.mask.buffer as ArrayBuffer] };
  } finally {
    clear(store);
  }
}

/** The relief a job asks of one of its units (a section id; 0 for a whole chunk): null when it names none for it. */
export function jobRelief(input: Pick<DeriveInput, 'relief'>, id: number): ReliefOptions | null {
  const r = input.relief;
  if (r === undefined) return null;
  const k = r.ids.indexOf(id);
  return k < 0 ? null : { n: r.n, plainNeighbours: r.plain[k] ?? 0 };
}

/** A derive job's flow records and its chunk. */
function jobFlow(input: DeriveInput): ChunkFlow {
  return { field: input.flow ?? null, chunk: [input.chunk.cx, input.chunk.cy, input.chunk.cz] };
}

/** A derive job's kit pieces: its table (decoded once a thread), its chunk and the passing boxes that reach it. */
function jobPieces(input: DeriveInput): ChunkPieces {
  return { table: input.pieces === undefined ? null : pieceTableOf(input.pieces), chunk: [input.chunk.cx, input.chunk.cy, input.chunk.cz], ...(input.pass === undefined ? {} : { pass: input.pass }) };
}

/** A derive job naming sections: each section's derived data (or its shader data alone), one result a section. */
function deriveSections(store: PaletteStore, input: DeriveInput, parts: number): JobResult {
  const g = store.grid;
  const c = input.chunk;
  const { edge, ids } = input.sections!;
  const exportChunk = (out: DenseChunk): boolean => store.exportChunk(c.cx, c.cy, c.cz, out);
  let results: SectionResult[];
  if ((parts & ~SURFACE_KEEPING_PARTS) === 0) {
    results = deriveSectionPartsWithApron(g, input.apron, exportChunk, edge, ids, parts, jobFlow(input));
  } else if (parts === DERIVED_PART.collision) {
    // Collision alone (bodies waiting for ground): the same evaluation, none of the draws' outputs.
    if (input.rules === undefined) throw new RangeError('derive job: collision alone needs assembly rules');
    const rules = assemblyRules(input.rules);
    if (jobRadius(rules) !== input.radius) throw new RangeError(`derive job: radius ${input.radius} for rules ${rules.id} v${rules.version} (needs ${jobRadius(rules)})`);
    results = deriveSectionCollisionsWithApron(g, rules, input.apron, exportChunk, edge, ids, jobPieces(input));
  } else {
    if (input.rules === undefined) throw new RangeError('derive job: sections need assembly rules');
    const rules = assemblyRules(input.rules);
    if (jobRadius(rules) !== input.radius) throw new RangeError(`derive job: radius ${input.radius} for rules ${rules.id} v${rules.version} (needs ${jobRadius(rules)})`);
    results = deriveSectionsWithApron(g, rules, input.apron, exportChunk, edge, ids, 0, jobPieces(input), input.relief === undefined ? null : (id) => jobRelief(input, id), jobFlow(input));
  }
  const transfer: ArrayBuffer[] = [];
  for (const r of results) {
    if (r.assembly !== null) derivedTransfer(r.assembly, transfer);
    partsTransfer(r, transfer);
    if (r.collision !== undefined) collisionPartTransfer(r.collision, transfer);
  }
  const output: DeriveOutput = { solid: 0, exposed: 0, mask: null, hash: 0, assembly: null, shader: null, sections: results };
  return { output, transfer };
}

/** A parts-only result's buffers (its shader data's, its liquid's and its gas's) onto a transfer list. */
function partsTransfer(r: Pick<SectionResult, 'shader' | 'liquid' | 'gas'>, out: ArrayBuffer[]): ArrayBuffer[] {
  if (r.shader != null) out.push(r.shader.palette.buffer as ArrayBuffer, r.shader.ids.buffer as ArrayBuffer);
  for (const q of [...liquidBuffers(r.liquid).map((b) => b.buffer), r.gas?.runs.buffer, r.gas?.densities.buffer]) if (q instanceof ArrayBuffer && q.byteLength > 0 && !out.includes(q)) out.push(q);
  return out;
}

const EMPTY: DeriveOutput = Object.freeze({ solid: 0, exposed: 0, mask: null, hash: 0, assembly: null, shader: null });

/** The derive placeholder: solid cells with an air cell within R (Chebyshev), from the chunk and its apron. */
function exposure(store: PaletteStore, c: ChunkRef, input: DeriveInput): DeriveOutput {
  const g = store.grid;
  const e = g.edge;
  const r = input.radius;
  const p = input.payload;
  if (p.form === 'air') return EMPTY;
  const a = input.apron;
  // One solid voxel everywhere and solid all around within R: nothing is exposed.
  if (p.form === 'uniform' && (r === 0 || a.dense.every((d, k) => d === 0 && valueMaterial(a.uniform[k]!) !== MATERIAL_AIR))) {
    return { solid: g.cellsPerChunk, exposed: 0, mask: null, hash: 0, assembly: null, shader: null };
  }
  const s = e + 2 * r;
  const air = new Uint8Array(s * s * s);
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const ox = c.cx << g.shift;
  const oy = c.cy << g.shift;
  const oz = c.cz << g.shift;
  for (let x = 0; x < s; x++) for (let z = 0; z < s; z++) for (let y = 0; y < s; y++) {
    const lx = x - r;
    const ly = y - r;
    const lz = z - r;
    const inside = lx >= 0 && lx < e && ly >= 0 && ly < e && lz >= 0 && lz < e;
    if (inside) store.voxelAt(ox + lx, oy + ly, oz + lz, v);
    else apronVoxelAt(a, lx, ly, lz, v);
    air[(x * s + z) * s + y] = v.material === MATERIAL_AIR ? 1 : 0;
  }
  const t = new Uint8Array(air.length);
  dilate(air, t, s, r, 1);
  const u = new Uint8Array(air.length);
  dilate(t, u, s, r, s);
  dilate(u, t, s, r, s * s);
  const mask = new Uint32Array(g.cellsPerChunk >>> 5);
  let solid = 0;
  let exposed = 0;
  for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) for (let ly = 0; ly < e; ly++) {
    const k = ((lx + r) * s + (lz + r)) * s + (ly + r);
    if (air[k] === 1) continue;
    solid++;
    if (t[k] === 0) continue;
    exposed++;
    const i = (((lx << g.shift) | lz) << g.shift) | ly;
    mask[i >>> 5]! |= 1 << (i & 31);
  }
  if (exposed === 0) return { solid, exposed, mask: null, hash: 0, assembly: null, shader: null };
  return { solid, exposed, mask, hash: fnv(mask), assembly: null, shader: null };
}

/** Dense blocks a `mip` job reads its children into and builds its node in (per edge, reused). */
const mipScratch = new Map<ChunkEdge, { children: DenseChunk[]; node: DenseChunk }>();

/** Downsamples a chunk-tree node from its 8 children's payloads (voxel-mips.ts `downsampleMip`). */
function mip(raw: unknown): JobResult {
  const input = raw as MipInput;
  const store = storeFor(input.edge);
  const g = store.grid;
  if (!Array.isArray(input.children) || input.children.length !== 8) throw new RangeError('mip job: a node has 8 children');
  let s = mipScratch.get(input.edge);
  if (s === undefined) {
    s = { children: Array.from({ length: 8 }, () => createDenseChunk(g)), node: createDenseChunk(g) };
    mipScratch.set(input.edge, s);
  }
  try {
    const children: Array<DenseChunk | null> = [];
    input.children.forEach((p, o) => {
      if (p === null || p.form === 'air') {
        children.push(null);
        return;
      }
      store.adoptPayload(0, 0, 0, p);
      children.push(store.exportChunk(0, 0, 0, s.children[o]!) ? s.children[o]! : null);
      store.dropChunk(0, 0, 0);
    });
    if (downsampleMip(g, children, s.node)) store.importChunk(0, 0, 0, s.node);
    const payload = store.chunkPayload(0, 0, 0, false);
    const output: MipOutput = { payload };
    return { output, transfer: payloadTransfer(payload) };
  } finally {
    clear(store);
  }
}

/** A coarse node face's seam (lod-seam.ts); its pieces' buffers move back. */
function seam(raw: unknown): JobResult {
  const output = buildFaceSeam(raw as SeamFaceInput);
  const transfer: ArrayBuffer[] = [];
  for (const p of output.pieces) for (const b of [p.ground, p.base]) transfer.push(b.vertices.buffer as ArrayBuffer, b.indices.buffer as ArrayBuffer);
  return { output, transfer };
}

/** A far node's mesh (far-mesh.ts) from its cells and its neighbours' as the far cache stores them. */
function farMesh(opts: StreamHandlerOptions, raw: unknown): JobResult {
  const input = raw as FarMeshInput;
  const store = storeFor(input.edge);
  try {
    const output = meshFarNode(store, input, opts.decompress);
    return { output, transfer: farMeshTransfer(output) };
  } finally {
    clear(store);
  }
}

/** A far node's distance bricks (far-bricks.ts), from the same cells a far mesh reads. */
function farBricks(opts: StreamHandlerOptions, raw: unknown): JobResult {
  const input = raw as FarMeshInput;
  // The node's liquid surface and gas runs go back with its bricks (far-liquid-build.ts, far-gas-build.ts), their
  // channels decoded here with them.
  const withLiquid = (b: FarBricks): JobResult => {
    const transfer = farBricksTransfer(b);
    let out: FarBricks & { liquid?: Uint16Array; gas?: Uint16Array } = b;
    if (input.liquid !== undefined && 'stored' in input.liquid) {
      const bytes = input.liquid.raw ? input.liquid.stored : opts.decompress(input.liquid.stored);
      // Banked where the node's own ground beside a rectangle stands at or above its surface (read from these bricks).
      const channel = decodeFarLiquidChannel(bytes, input.edge);
      const liquid = farLiquidBankRects(farLiquidRects(channel), channel, (x, y, z) => farBricksInside(b, [x, y, z]));
      transfer.push(liquid.buffer as ArrayBuffer);
      out = { ...out, liquid };
    }
    if (input.gas !== undefined && 'stored' in input.gas) {
      const gas = farGasBoxes(decodeFarGasChannel(input.gas.raw ? input.gas.stored : opts.decompress(input.gas.stored), input.edge));
      transfer.push(gas.buffer as ArrayBuffer);
      out = { ...out, gas };
    }
    return { output: out, transfer };
  };
  if (input.baked !== undefined) return withLiquid(bakedFarBricks(input.edge, input.baked, opts.decompress));
  const store = storeFor(input.edge);
  try {
    return withLiquid(brickFarNodeBy(store, input, opts.decompress));
  } finally {
    clear(store);
  }
}

/** A far node column's ground tops (far-ground.ts), the coarse floor's. */
function farGround(opts: StreamHandlerOptions, raw: unknown): JobResult {
  const output = farGroundTops(raw as FarGroundInput, opts.decompress);
  return { output, transfer: [output.tops.buffer as ArrayBuffer] };
}

/** A chunk column's surface fields (surface-fields-job.ts), at any level of the chunk tree. */
function surfaceFieldsJob(opts: StreamHandlerOptions, raw: unknown): JobResult {
  const output = surfaceFieldsOfColumn(raw as SurfaceFieldsInput, opts.decompress);
  return { output, transfer: surfaceFieldsTransfer(output) };
}

/** A far node column's surface fields (far-ground.ts), from its stored nodes. */
function farGroundFieldsJob(opts: StreamHandlerOptions, raw: unknown): JobResult {
  const output = farGroundFields(raw as FarGroundFieldsInput, opts.decompress);
  return { output, transfer: surfaceFieldsTransfer(output) };
}

/** A surface fields job run in the calling thread: what a worker answers, from the same function. */
export function surfaceFieldsNow(input: SurfaceFieldsInput, decompress: (b: Uint8Array) => Uint8Array = (b) => b): SurfaceFieldColumns {
  return surfaceFieldsJob({ decompress }, input).output as SurfaceFieldColumns;
}

/** The stream job handlers ({@link serveJobs} serves them). */
export function streamJobHandlers(opts: StreamHandlerOptions): JobHandlers {
  return {
    load: (input) => load(opts, input),
    'apply-save': (input) => applySave(opts, input),
    edit: (input) => edit(input),
    derive: (input) => derive(input),
    mip: (input) => mip(input),
    seam: (input) => seam(input),
    'far-mesh': (input) => farMesh(opts, input),
    'far-bricks': (input) => farBricks(opts, input),
    'far-ground': (input) => farGround(opts, input),
    'far-ground-fields': (input) => farGroundFieldsJob(opts, input),
    'surface-fields': (input) => surfaceFieldsJob(opts, input),
    [SEA_COMPOSE_JOB]: (input) => seaComposeJob(opts.decompress, input),
  };
}

/** The derive placeholder run in the calling thread (tests, and a main-thread fallback with no workers). */
export function deriveNow(input: DeriveInput): DeriveOutput {
  return derive(input).output as DeriveOutput;
}
