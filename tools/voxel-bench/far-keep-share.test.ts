/**
 * The far keep rule's hold share, chosen and proven: the test crowns (a made shell and a filled ball of a stamped
 * object's partly covered cells, and the stamps of the Basic Kit tree and the bench stand's card and dense test trees,
 * resampled into world cells as a placement is) taken up the mips by the engine's downsample, each coarse cell
 * carrying the mean coverage of the cells under it. A coarse cell is drawn whole where that coverage reaches the hold
 * share; the share is the one that keeps the drawn volume nearest the covered volume at 2 m and 4 m cells, summed
 * over the five crowns as shares of their own covered volume. With it, the crowns' cells drawn a level (both trees of
 * the bench forest among them) are listed, against the rule before ("4 of 8 cells at half cover").
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDenseChunk, downsampleMip, localIndex, MATERIAL_AIR, MIP_FAR_HOLD_SHAPE, MIP_FAR_ROLES, recordValue, SHAPE_FULL, valueMaterial, valueRole, valueShape, VOXEL_ROLE, type DenseChunk } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { tallTreeGlb } from './bench-tall-tree';
import { testTreeGlb } from './prop-stamp-models';
import { cellsOf, E, grid, GROUND_ROWS, M, placeAt, stampOf } from './prop-world';

const REPO = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const KIT = join(REPO, 'packs', 'basic-kit');
const PACK = JSON.parse(readFileSync(join(KIT, 'pack.json'), 'utf8')) as { assets: { assetId: string; file: string }[] };
const kitGlb = (assetId: string): Uint8Array => new Uint8Array(readFileSync(join(KIT, 'assets', PACK.assets.find((a) => a.assetId === assetId)!.file)));

/** The mip levels read: 1 m, 2 m and 4 m cells. */
const LEVELS = [1, 2, 3] as const;
/** The levels the share is chosen at: 2 m and 4 m, where a forest 100 m to 1 km off is drawn. */
const SHARE_LEVELS = [2, 3] as const;

const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;

/** A made crown: a sphere of radius `r` cells, `thick` cells deep, off the cell grid, every cell an object's at cover `shape`. */
function madeCrown(r: number, thick: number, shape: number): Map<string, number> {
  const centre = [12.3, 13.1, 12.7];
  const out = new Map<string, number>();
  for (let x = 0; x < E; x++) for (let y = 0; y < E; y++) for (let z = 0; z < E; z++) {
    const d = Math.hypot(x + 0.5 - centre[0]!, y + 0.5 - centre[1]!, z + 0.5 - centre[2]!);
    if (d < r && d >= r - thick) out.set(key(x, y, z), recordValue(7, VOXEL_ROLE.prop, shape, 0));
  }
  return out;
}

/** A model's stamp standing on the ground at (8, 8) m, unturned: its world cells. */
const stamped = (glb: Uint8Array): Map<string, number> => cellsOf(stampOf(glb), placeAt([8, GROUND_ROWS * M, 8], 0, 1));

/** Level-0 cells into chunks, then each level up to `top` from the one below by the engine's downsample. */
function mipLevels(cells: Map<string, number>, top: number): Array<Map<string, DenseChunk>> {
  const level0 = new Map<string, DenseChunk>();
  for (const [k, v] of cells) {
    const [x, y, z] = k.split(',').map(Number) as [number, number, number];
    const ck = key(x >> grid.shift, y >> grid.shift, z >> grid.shift);
    let c = level0.get(ck);
    if (c === undefined) level0.set(ck, (c = createDenseChunk(grid)));
    const i = localIndex(grid, x & (E - 1), y & (E - 1), z & (E - 1));
    c.material[i] = valueMaterial(v);
    c.role[i] = valueRole(v);
    c.shape[i] = valueShape(v);
  }
  const levels = [level0];
  for (let l = 1; l <= top; l++) {
    const below = levels[l - 1]!;
    const parents = new Set([...below.keys()].map((k) => k.split(',').map((v) => Number(v) >> 1).join(',')));
    const here = new Map<string, DenseChunk>();
    for (const pk of parents) {
      const [px, py, pz] = pk.split(',').map(Number) as [number, number, number];
      const children: Array<DenseChunk | null> = [];
      for (let o = 0; o < 8; o++) children.push(below.get(key(2 * px + (o & 1), 2 * py + ((o >> 1) & 1), 2 * pz + ((o >> 2) & 1))) ?? null);
      const out = createDenseChunk(grid);
      if (downsampleMip(grid, children, out)) here.set(pk, out);
    }
    levels.push(here);
  }
  return levels;
}

/** Per coarse cell of a body drawn only far: its coverage (shape). */
function farShapes(level: Map<string, DenseChunk>): number[] {
  const out: number[] = [];
  for (const c of level.values()) for (let i = 0; i < c.material.length; i++) if (c.material[i] !== MATERIAL_AIR && MIP_FAR_ROLES.includes(c.role[i]!)) out.push(c.shape[i]!);
  return out;
}

interface Crown {
  readonly name: string;
  /** Level-0 cells of the crown. */
  readonly cells: number;
  /** The covered volume, in level-0 cells (each cell's coverage summed). */
  readonly covered: number;
  /** Per level 1–3: each coarse cell's coverage. */
  readonly shapes: number[][];
  /** Per level 1–3: the coarse cells the level-0 cells lie in. */
  readonly passed: number[];
  /** Per level 1–3: the coarse cells the rule before drew. */
  readonly before: number[];
}

function crownOf(name: string, cells: Map<string, number>): Crown {
  const levels = mipLevels(cells, 3);
  const covered = [...cells.values()].reduce((n, v) => n + valueShape(v) / SHAPE_FULL, 0);
  const passed = LEVELS.map((l) => new Set([...cells.keys()].map((k) => k.split(',').map((v) => Number(v) >> l).join(','))).size);
  return { name, cells: cells.size, covered, shapes: LEVELS.map((l) => farShapes(levels[l]!)), passed, before: heldBefore(cells) };
}

/**
 * Per level 1–3: the coarse cells the rule before held (whole), for the record: a parent where at least 4 of its 8
 * cells were held below, a level-0 cell counting at half cover or more.
 */
function heldBefore(cells: Map<string, number>): number[] {
  let held = new Set([...cells].filter(([, v]) => valueShape(v) * 2 >= SHAPE_FULL).map(([k]) => k));
  return LEVELS.map(() => {
    const votes = new Map<string, number>();
    for (const k of held) {
      const p = k.split(',').map((v) => Number(v) >> 1).join(',');
      votes.set(p, (votes.get(p) ?? 0) + 1);
    }
    held = new Set([...votes].filter(([, n]) => n >= 4).map(([k]) => k));
    return held.size;
  });
}

/** Coarse cells drawn at a level under share `s`. */
const drawnAt = (c: Crown, level: number, s: number): number => c.shapes[level - 1]!.filter((v) => v >= s).length;

/** The drawn volume's distance from the covered volume, as a share of it, summed over the share levels. */
const error = (c: Crown, s: number): number => SHARE_LEVELS.reduce((n, l) => n + Math.abs(drawnAt(c, l, s) * 8 ** l - c.covered) / c.covered, 0);

const FIVE = (): Crown[] => [
  crownOf('made shell', madeCrown(6, 1, SHAPE_FULL - 1)),
  crownOf('filled ball', madeCrown(6, 6, SHAPE_FULL - 1)),
  crownOf('Basic Kit tree', stamped(kitGlb('basic-tree'))),
  crownOf('card tree', stamped(testTreeGlb({ kind: 'cards', mask: 0.5 }))),
  crownOf('dense tree', stamped(testTreeGlb({ kind: 'dense' }))),
];

describe('the far keep rule', () => {
  const five = FIVE();
  const tall = crownOf('20 m tree', stamped(tallTreeGlb()));

  it('the hold share is the one that keeps the drawn volume nearest the covered volume over the five crowns at 2 m and 4 m', () => {
    const total = (s: number): number => five.reduce((n, c) => n + error(c, s), 0);
    const shares = Array.from({ length: SHAPE_FULL }, (_, i) => i + 1);
    const best = shares.reduce((b, s) => (total(s) < total(b) ? s : b));
    // For the record: the share the summed volumes (in level-0 cells, so the largest crown weighs most) would choose.
    const volume = (s: number): number => five.reduce((n, c) => n + SHARE_LEVELS.reduce((m, l) => m + Math.abs(drawnAt(c, l, s) * 8 ** l - c.covered), 0), 0);
    const byVolume = shares.reduce((b, s) => (volume(s) < volume(b) ? s : b));
    console.log(`far hold share: error by share ${shares.map((s) => `${s}:${total(s).toFixed(2)}`).join(' ')}; best ${best}; by summed volume ${byVolume}`);
    expect(MIP_FAR_HOLD_SHAPE).toBe(best);
  });

  it('carries each crown up the levels: every level holds a coarse cell wherever a finer one had cover', () => {
    for (const c of [...five, tall]) console.log(`${c.name}: ${c.cells} cells (covered ${c.covered.toFixed(1)}): drawn at 1, 2, 4 m ${LEVELS.map((l) => `${drawnAt(c, l, MIP_FAR_HOLD_SHAPE)} of ${c.passed[l - 1]}`).join(', ')} (before ${c.before.join(', ')})`);
    for (const c of [...five, tall]) {
      // Kept at least one step wherever a cell under it has cover: no coarse cell the crown passes through is lost.
      expect(c.shapes.map((l) => l.length), c.name).toEqual(c.passed);
      expect(Math.min(...c.shapes.flat()), c.name).toBeGreaterThanOrEqual(1);
    }
  });
});
