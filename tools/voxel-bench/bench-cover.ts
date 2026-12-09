/**
 * The bench cover (the cover cameras of light-shots, `--cover` in headroom and coverage): a meadow and a reed shore
 * on the 8 km world's town, written through the commands a designer's tools send. The plants and what grows them
 * are the engine's own starter cover: the Basic Kit is added to the project (its four plant models, their
 * materials, its dressings: one call, one undo step), the town's grass is given the kit's Meadow and its gravel the
 * kit's Gravel (`setMaterial`); a gravel road is painted across the empty lots (one `fill` paint stroke) so the
 * verge rule has an edge to grow at, and a shelf of ground is set under a pond's rim (one `set` stroke) so its
 * water is shallow there. Taken out after the run by the project's undo, newest first: the strokes, the two
 * materials, the kit.
 *
 * Engine-owned test data for pictures and measuring, not a product feature.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DressingDef } from '@thirdlight/project-model';
import { SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M } from '@thirdlight/voxel';

import { BENCH_COVER } from './lighting-cameras';
import { MAT } from './world-kit';

/** The pack that brings the plants and the dressings. */
export const BENCH_COVER_PACK = 'basic-kit';
/** The kit's dressings the bench sets: the Meadow on the town's grass, Gravel on its gravel. */
export const BENCH_MEADOW_DRESSING = 'basic-meadow';
export const BENCH_ROAD_DRESSING = 'basic-gravel';
/** The species of the kit's dressings the bench's checks name, by their place in each list. */
export const BENCH_SPECIES = Object.freeze({ grass: 0, patchFlowers: 1, vergeFlowers: 2, reeds: 3, pebbles: 0, edgeGrass: 1 });

const PACK_DIR = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'packs', BENCH_COVER_PACK);

const packFile = (): { folder: string; commands: { op: string; args: Record<string, unknown> }[] } => JSON.parse(readFileSync(join(PACK_DIR, 'pack.json'), 'utf8')) as never;

/** Every dressing of the kit as its pack holds them (what a project receives). */
export function basicKitDressings(): DressingDef[] {
  return packFile().commands.filter((c) => c.op === 'setDressing').map((c) => c.args['dressing'] as DressingDef);
}

/** The kit's dressings as its pack holds them (what a project receives). */
export function benchCoverDressings(): DressingDef[] {
  // The cover run grows cover only: a dressing with large species (the kit's Woodland) is placed by the large set, apart.
  return basicKitDressings().filter((d) => d.species.every((s) => s.class === 'cover'));
}

/** The kit's plant models as their maker reported them: triangles a level and the file's bytes, by asset id. */
export function benchCoverModels(): Record<string, { triangles: number[]; bytes: number }> {
  const made = JSON.parse(readFileSync(join(PACK_DIR, 'source', 'cover-plants.json'), 'utf8')) as { models: Record<string, { triangles: number[]; bytes: number }> };
  return Object.fromEntries(Object.entries(made.models).map(([id, m]) => [id, { triangles: m.triangles, bytes: m.bytes }]));
}

/** The dressing `--species N` gives the town's grass in place of the Meadow. */
export const BENCH_MANY_SPECIES_DRESSING = 'bench-many-species';

/**
 * The Meadow's cover as `n` species: its species in turn, each density divided so the plants a square metre stay the
 * Meadow's. What many species cost apart from how many plants they grow (each species its own places and draws).
 */
export function manySpeciesDressing(meadow: DressingDef, n: number): DressingDef {
  const k = meadow.species.length;
  return { ...meadow, dressingId: BENCH_MANY_SPECIES_DRESSING, name: `Bench ${n} species`, species: Array.from({ length: n }, (_, i) => ({ ...meadow.species[i % k]!, density: (meadow.species[i % k]!.density * k) / n })) };
}

const cells = (m: number): number => Math.round(m / VOXEL_SIZE_M);

/** The road as one paint stroke: the ground's top cells in its strip take the gravel (each keeps its role, v3's role-less paint). */
export function coverRoadStroke(): Record<string, unknown> {
  const r = BENCH_COVER.road;
  return { v: 3, grid: 0, kind: 'fill', min: [cells(r.x0), -1, cells(r.z0)], max: [cells(r.x1) - 1, -1, cells(r.z1) - 1], mode: 'paint', voxel: { material: MAT.gravel, wetness: 0 } };
}

/** The pond's shelf as one set stroke: two rows of ground under the water's top row, in a ring inside the rim, so the water over it is one partly filled cell deep. */
export function coverShelfStroke(): Record<string, unknown> {
  const p = BENCH_COVER.pond;
  const list: number[] = [];
  const cx = p.x / VOXEL_SIZE_M;
  const cz = p.z / VOXEL_SIZE_M;
  for (let x = Math.floor(cx - p.radius); x <= Math.ceil(cx + p.radius); x++) for (let z = Math.floor(cz - p.radius); z <= Math.ceil(cz + p.radius); z++) {
    const r = Math.hypot(x + 0.5 - cx, z + 0.5 - cz);
    if (r > p.open && r <= p.radius) for (const y of [-3, -2]) list.push(x, y, z);
  }
  return { v: 3, grid: 0, kind: 'set', cells: list, voxel: { material: MAT.grass, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 } };
}

/** What the bench's backend calls answer. */
export interface BenchCoverApi {
  /** A command, a voxel stroke or an undo: the JSON answered, as it is. */
  raw(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Adds an engine pack to the project (`POST …/packs/<id>`): the JSON answered. */
  addPack(packId: string): Promise<Record<string, unknown>>;
  /**
   * Reads the world's far cache (its route): the backend builds what the strokes left for it first, so the cache is
   * current with the world when the bench ends. Absent: not waited for (a backend stopped before that rebuild lands
   * leaves the cache a revision behind, and its next start builds the whole cache again).
   */
  settleFar?(): Promise<unknown>;
  readonly projectDir: string;
}

const MATERIALS = ['voxel-grass', 'voxel-gravel'] as const;

/** A step a bench put on the project's undo line: a voxel stroke, or another command. */
export type BenchUndoStep = 'pack' | 'dressing' | 'material' | 'options' | 'stroke' | 'import';

/**
 * Adds the kit to the project for a bench (`what` names it in the log): whether this call added it (one undo step; a
 * kit in the project already is left as found) and the removal of the files its add wrote, for after that step's undo
 * (an undo takes the assets out of the project, not their source files off the disk).
 */
export async function addBenchKit(b: Pick<BenchCoverApi, 'addPack' | 'projectDir'>, what: string, log: (s: string) => void): Promise<{ readonly added: boolean; removeFiles(): void }> {
  const folder = join(b.projectDir, ...packFile().folder.split('/'));
  const there = existsSync(folder) ? new Set(readdirSync(folder)) : null;
  const pack = await b.addPack(BENCH_COVER_PACK);
  if (pack['ok'] !== true && codeOf(pack) !== 'pack_present') throw new Error(`the ${what}'s kit: ${JSON.stringify(pack).slice(0, 400)}`);
  log(`${what}: ${BENCH_COVER_PACK} ${pack['ok'] === true ? `added (${(pack['added'] as unknown[] | undefined)?.length ?? '?'} commands, one undo step)` : 'in the project already'}`);
  return {
    added: pack['ok'] === true,
    removeFiles: () => {
      if (!existsSync(folder)) return;
      if (there === null) rmSync(folder, { recursive: true, force: true });
      else for (const name of readdirSync(folder)) if (!there.has(name)) rmSync(join(folder, name), { recursive: true, force: true });
    },
  };
}

/**
 * Takes a bench's steps back by the project's undo, newest first (the bench's steps are the project's newest): a step
 * whose undo is not the kind expected (a stroke or not) stops the rest, and nothing else is undone. `undone` is told
 * each step taken back. Then the world's far cache is read once, so the backend builds what changed before it stops.
 */
export async function undoBenchSteps(b: Pick<BenchCoverApi, 'raw' | 'settleFar'>, steps: readonly BenchUndoStep[], what: string, log: (s: string) => void, undone: (kind: BenchUndoStep) => void = () => undefined): Promise<boolean> {
  let all = true;
  for (let k = steps.length - 1; k >= 0; k--) {
    const r = await b.raw('undo', {});
    const voxels = r['voxels'] as { ok?: boolean; cells?: number } | undefined;
    const kind = steps[k]!;
    if (r['ok'] !== true || (kind === 'stroke') !== (voxels?.ok === true)) {
      log(`${what}: NOT TAKEN OUT: undo of ${kind} ${k + 1} of ${steps.length} was not that step (${JSON.stringify(r).slice(0, 300)}); ${steps.slice(0, k + 1).join(', ')} still in the project`);
      all = false;
      break;
    }
    log(`${what}: undo of ${kind}${kind === 'stroke' ? `, ${String(voxels?.cells ?? '?')} cells` : ''}`);
    undone(kind);
  }
  await b.settleFar?.().catch((e: unknown) => log(`${what}: the far cache was not read after the undo: ${String(e)}`));
  log(`${what}: taken out`);
  return all;
}

/** A material's record as the project's file holds it. */
function materialRecord(projectDir: string, materialId: string): Record<string, unknown> & { voxel?: Record<string, unknown> } {
  return (JSON.parse(readFileSync(join(projectDir, 'assets', 'materials', `${materialId}.material.json`), 'utf8')) as { data: Record<string, unknown> }).data;
}

const codeOf = (r: Record<string, unknown>): string | undefined => (r['error'] as { code?: string } | undefined)?.code;

/**
 * Places the bench cover in `world`; returns what was written and the undo. Whatever a run before this one left
 * (the kit in the project, a material already naming its dressing, a stroke answered `no_change`) is left as found
 * and said: only the steps this call made are undone.
 */
export async function placeBenchCover(b: BenchCoverApi, world: string, log: (s: string) => void = console.log, species?: number): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
  /** The steps this call put on the project's undo line, oldest first. */
  const steps: BenchUndoStep[] = [];
  const kit = await addBenchKit(b, 'bench cover', log);
  if (kit.added) steps.push('pack');
  // The town's own materials, each given its dressing.
  const named = [BENCH_MEADOW_DRESSING, BENCH_ROAD_DRESSING];
  // `species`: the grass grows the Meadow's plants as that many species (bench-many-species).
  const many = species === undefined ? null : manySpeciesDressing(benchCoverDressings().find((d) => d.dressingId === BENCH_MEADOW_DRESSING)!, species);
  if (many !== null) {
    const r = await b.raw('setDressing', { dressing: many });
    if (r['ok'] === true) steps.push('dressing');
    else if (codeOf(r) !== 'no_change') throw new Error(`the bench cover's ${many.dressingId}: ${JSON.stringify(r).slice(0, 400)}`);
    named[0] = many.dressingId;
  }
  for (let i = 0; i < MATERIALS.length; i++) {
    const m = materialRecord(b.projectDir, MATERIALS[i]!);
    const r = await b.raw('setMaterial', { material: { ...m, voxel: { ...m.voxel, dressing: named[i]! } } });
    if (r['ok'] === true) steps.push('material');
    else if (codeOf(r) !== 'no_change') throw new Error(`the bench cover's ${MATERIALS[i]!}: ${JSON.stringify(r).slice(0, 400)}`);
  }
  const dressings = [...benchCoverDressings(), ...(many !== null ? [many] : [])].filter((d) => named.includes(d.dressingId));
  const facts: Record<string, unknown> = { pack: BENCH_COVER_PACK, models: benchCoverModels(), dressings: dressings.map((d) => ({ id: d.dressingId, species: d.species.map((s) => ({ model: s.model, density: s.density, conditions: Object.keys(s.conditions ?? {}) })) })), road: BENCH_COVER.road, pond: BENCH_COVER.pond };
  for (const [name, command] of [['road', coverRoadStroke()], ['shelf', coverShelfStroke()]] as const) {
    const r = await b.raw('editVoxels', { world, command });
    if (r['ok'] === true) steps.push('stroke');
    else if (codeOf(r) !== 'no_change') throw new Error(`the bench cover's ${name}: ${JSON.stringify(r).slice(0, 400)}`);
    facts[name === 'road' ? 'roadStroke' : 'shelfStroke'] = r['ok'] === true ? { cells: r['cells'] ?? null, parts: r['parts'] ?? null } : 'there already (a run before this one left it)';
    log(`bench cover: ${name} ${r['ok'] === true ? `written, ${String(r['cells'] ?? '?')} cells, parts ${String(r['parts'] ?? '?')}` : 'there already'}`);
  }
  log(`bench cover: placed (${steps.join(', ')})`);
  return { facts, undo: async () => void (await undoBenchSteps(b, steps, 'bench cover', log, (kind) => kind === 'pack' && kit.removeFiles())) };
}
