/**
 * Fires with a flipbook texture as bench data (the `fires-night` camera's, run `fires`): a flame sheet made by code
 * (4 × 4 frames of a soft flame shrinking as it rises, white on black, drawn additively and tinted by the particle's
 * colour) imported into the project as a texture asset of its own, a fire effect whose billboards read it frame by
 * frame over each flame's life, and three fires on the empty lot east of the static props' camera: the flames drawn
 * textured, never white squares. Every project effect is a project-wide root of a v5 build, so its texture is among
 * the rows the start knows (the run reads where the build holds it and records it). Placed through the commands before Play and taken out after by the project's undo (the folder removed).
 *
 * Engine-owned test data for the picture set, not a product feature.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRuntimeContent } from '@thirdlight/game-host';
import { sha256HexAsync } from '@thirdlight/shared';
import { makePng } from '../../tests/support/png-make';
import { assetIdOf } from './bench-stand';
import { BENCH_PARTICLE_EFFECTS, BENCH_FIRE_EFFECT, particleEntities } from './bench-particles';

/** The fire effect's id, the folder its sheet is imported from and the sheet's file. */
export const BENCH_FIRE_SHEET = Object.freeze({ effectId: 'bench-fire-sheet', folder: 'assets/bench-fire-sheet', file: 'flames.png', frames: 4, side: 256 } as const);
/** Where the three fires stand (world metres, on the lot's ground). */
export const BENCH_FIRE_PLACES: readonly (readonly [number, number, number])[] = Object.freeze([[-17, 0, 1.5], [-15.2, 0, 3.2], [-18.6, 0, 3.6]] as const);

/** The flame sheet: `frames` × `frames` cells, each a soft teardrop whose size and brightness fall frame by frame. */
export function fireSheetPng(side: number = BENCH_FIRE_SHEET.side, frames: number = BENCH_FIRE_SHEET.frames): Uint8Array {
  const cell = side / frames;
  return makePng(side, side, (x, y) => {
    const f = Math.floor(y / cell) * frames + Math.floor(x / cell);
    const life = f / (frames * frames - 1);
    // In the cell: u across (−1 … 1), v up the flame (0 at its foot … 1 at its tip). The sheet is read unflipped, so
    // the image's first row of a cell is the billboard's bottom.
    const u = ((x % cell) + 0.5) / cell * 2 - 1;
    const v = ((y % cell) + 0.5) / cell;
    const width = (1 - v) * (1 - 0.5 * life) * 0.9 + 0.05;
    const d = Math.abs(u) / width + Math.abs(v - 0.35) * 1.2;
    const k = Math.max(0, 1 - d) * (1 - 0.7 * life);
    const c = Math.round(255 * Math.min(1, k * 1.6));
    return [c, c, c, 255];
  });
}

/** The fire effect drawing the sheet (the bench fire's flames and flicker light, its billboards textured by `texture`). */
export function fireSheetEffect(texture: string): Record<string, unknown> {
  const fire = JSON.parse(JSON.stringify(BENCH_PARTICLE_EFFECTS.find((e) => e['effectId'] === BENCH_FIRE_EFFECT)!)) as { systems: Array<{ graph: { nodes: Array<{ type: string; data?: Record<string, unknown> }> } }> } & Record<string, unknown>;
  const billboards = fire.systems.flatMap((sys) => sys.graph.nodes.filter((n) => n.type === 'output.billboard'));
  if (billboards.length === 0) throw new Error('the bench fire has no billboard to texture');
  for (const n of billboards) n.data = { ...(n.data ?? {}), texture, columns: BENCH_FIRE_SHEET.frames, rows: BENCH_FIRE_SHEET.frames, flipbook: 'overLife' };
  return { ...fire, effectId: BENCH_FIRE_SHEET.effectId, name: 'Bench fire (flipbook)' };
}

/** Where a build's content found the sheet, read as the page reads it (`openRuntimeContent` over the build's files). */
export interface FireSheetBuildFacts {
  readonly manifestVersion: unknown;
  /** Among the rows the start knows at open (the composed manifest's `assets`). */
  readonly inStartAssets: boolean;
  /** Found by the catalog's lookup (an entry shard), and its kind there. */
  readonly inCatalog: boolean;
  readonly kind: string | null;
}

/**
 * Opens a build's content from its `manifest.json` document with `read` (a path of the build to its bytes) as the
 * page does, and says where the sheet's texture is: among the rows the start knows at open (a project effect's
 * textures are project-wide dependencies), and found by the catalog's lookup as the effects' reader finds it.
 */
export async function fireSheetBuildFacts(manifestDoc: unknown, read: (path: string) => Promise<ArrayBuffer>, texture: string): Promise<FireSheetBuildFacts> {
  const content = await openRuntimeContent<{ assets?: readonly { assetId: string }[] }>(manifestDoc, { read, sha256Hex: sha256HexAsync });
  const row = await content.catalog.lookup(texture);
  return {
    manifestVersion: (manifestDoc as { manifestVersion?: unknown } | null)?.manifestVersion,
    inStartAssets: (content.manifest.assets ?? []).some((a) => a.assetId === texture),
    inCatalog: row !== undefined,
    kind: row?.kind ?? null,
  };
}

/** Why the facts are not the case the picture shows (empty: they are). */
export function fireSheetBuildProblems(f: FireSheetBuildFacts): string[] {
  return [
    ...(f.manifestVersion !== 5 ? [`the Play build is manifest version ${String(f.manifestVersion)}, not 5`] : []),
    ...(!f.inCatalog ? ['the flame texture is not in the build\'s catalog'] : f.kind !== 'texture' ? [`the flame texture's catalog row is a ${String(f.kind)}`] : []),
  ];
}

/**
 * Places the sheet, the effect and the fires through `raw` (a command answered as JSON); returns what was placed and
 * the undo. A folder left by a stopped run is refused (its files may be another run's assets).
 */
export async function placeBenchFireSheet(b: { readonly raw: (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>; readonly projectDir: string }): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
  const s = BENCH_FIRE_SHEET;
  const folder = join(b.projectDir, ...s.folder.split('/'));
  if (existsSync(folder)) throw new Error(`the bench fire sheet's folder ${s.folder} is there already (a stopped run's?): take it out first`);
  mkdirSync(folder, { recursive: true });
  const png = fireSheetPng();
  writeFileSync(join(folder, s.file), png);
  let steps = 0;
  const undo = async (): Promise<void> => {
    for (; steps > 0; steps--) {
      const r = await b.raw('undo', {});
      if (r['ok'] !== true) throw new Error(`the bench fire sheet: undo ${steps} not taken (${JSON.stringify(r).slice(0, 300)})`);
    }
    rmSync(folder, { recursive: true, force: true });
  };
  try {
    const must = async (op: string, args: Record<string, unknown>): Promise<void> => {
      const r = await b.raw(op, args);
      if (r['ok'] !== true) throw new Error(`the bench fire sheet's ${op}: ${JSON.stringify(r).slice(0, 400)}`);
      steps += 1;
    };
    await must('importAssets', { folder: s.folder });
    const texture = assetIdOf(b.projectDir, s.folder, s.file);
    await must('setEffect', { effect: fireSheetEffect(texture) });
    await must('pasteEntities', { entities: particleEntities(s.effectId, BENCH_FIRE_PLACES, 'fire-sheet'), sceneId: 'scene-main' });
    return { facts: { texture, sheetBytes: png.byteLength, frames: s.frames * s.frames, fires: BENCH_FIRE_PLACES.length }, undo };
  } catch (e) {
    await undo().catch(() => undefined);
    throw e;
  }
}
