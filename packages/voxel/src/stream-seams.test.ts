import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { DrawnLevels, type LevelNode } from './lod-select';
import { faceLevel, StreamSeams, type SeamEvent, type SeamHost, type SeamKey } from './stream-seams';

const grid = chunkGrid(32);
const TOP = 3;
/** Chunks along each side of the region the tests draw: two top nodes. */
const WIDE = 2 << TOP;

const nameOf = (k: { level: number; nx: number; ny: number; nz: number }, f: number | '' = ''): string => `${k.level}:${k.nx},${k.ny},${k.nz}:${f}`;

/** Every node over the region round the origin, split at random: a selection as the level choice makes them (levels apart included). */
function randomLevels(random: () => number, split: number): DrawnLevels {
  const out = new DrawnLevels(grid, TOP);
  const cover = (level: number, nx: number, ny: number, nz: number): void => {
    if (level > 0 && random() < split) for (let o = 0; o < 8; o++) cover(level - 1, 2 * nx + (o & 1), 2 * ny + ((o >> 1) & 1), 2 * nz + (o >> 2));
    else out.add({ level, nx, ny, nz });
  };
  for (const nx of [-1, 0]) for (const nz of [-1, 0]) cover(TOP, nx, 0, nz);
  return out;
}

/** What lies against face `f` of a node, by the boxes of all that is drawn (chunks as the unit). */
function against(drawn: readonly LevelNode[], n: LevelNode, f: number): LevelNode[] {
  const box = (m: LevelNode): [number, number][] => [m.nx, m.ny, m.nz].map((c) => [c << m.level, (c + 1) << m.level]);
  const b = box(n);
  const axis = f >> 1;
  return drawn.filter((m) => box(m).every(([lo, hi], a) => (a === axis ? (f & 1 ? lo === b[a]![1] : hi === b[a]![0]) : lo < b[a]![1] && hi > b[a]![0])));
}

describe('the level across a face', () => {
  it('is the one drawn there, told from every node drawn', () => {
    const random = mulberry32(5);
    const seen = new Set<number>();
    for (let round = 0; round < 4; round++) {
      const sel = randomLevels(random, 0.6);
      const drawn = [...sel.nodes()];
      for (const n of drawn) for (let f = 0; f < 6; f++) {
        const there = against(drawn, n, f);
        const one = there.length > 0 && there.every((m) => m.level === there[0]!.level) ? there[0]!.level : -1;
        const want = Math.abs(one - n.level) <= 1 && one >= 0 ? one : -1;
        expect(faceLevel(sel, TOP, n.level, n.nx, n.ny, n.nz, f), nameOf(n, f)).toBe(want);
        seen.add(want < 0 ? -9 : want - n.level);
      }
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([-9, -1, 0, 1]);
  });
});

describe('the faces that need a seam', () => {
  /** Seams over a set of kept nodes nothing has a result for: no job is ever sent, only the faces are kept. */
  function seamsOver(sel: DrawnLevels) {
    const kept = new Map<string, LevelNode>();
    const told = new Set<string>();
    let looked = 0;
    const host: SeamHost = {
      grid,
      gridId: 0,
      pool: { room: () => 8 } as unknown as SeamHost['pool'],
      tracker: {} as SeamHost['tracker'],
      maxLevel: TOP,
      nodeResult: () => undefined,
      eachNode: (tell) => {
        looked++;
        kept.forEach(tell);
      },
      hasNode: (level, nx, ny, nz) => kept.has(nameOf({ level, nx, ny, nz })),
      chunkSurfaces: () => undefined,
      emit: (e: SeamEvent) => {
        for (const k of e.removed) told.add(nameOf(k, k.face));
      },
      poke: () => {},
    };
    const seams = new StreamSeams(host, sel);
    return { seams, kept, told, looks: () => looked };
  }
  const faces = (seams: StreamSeams): string[] => [...seams.seams()].map(({ key }: { key: SeamKey }) => nameOf(key, key.face)).sort();
  /** The answer worked out from every kept node. */
  const wanted = (sel: DrawnLevels, kept: Iterable<LevelNode>): string[] => {
    const out: string[] = [];
    for (const n of kept) if (sel.drawn(n.level, n.nx, n.ny, n.nz)) for (let f = 0; f < 6; f++) if (faceLevel(sel, TOP, n.level, n.nx, n.ny, n.nz, f) === n.level - 1) out.push(nameOf(n, f));
    return out.sort();
  };
  const everyNode = (): LevelNode[] => {
    const out: LevelNode[] = [];
    for (let level = 1; level <= TOP; level++) {
      const half = WIDE >> level >> 1;
      for (let nx = -half; nx < half; nx++) for (let nz = -half; nz < half; nz++) for (let ny = 0; ny < half; ny++) out.push({ level, nx, ny, nz });
    }
    return out;
  };

  it('stay those of the whole selection while nodes come and go one at a time, without another look at every node', async () => {
    const random = mulberry32(11);
    let sel = randomLevels(random, 0.7);
    const { seams, kept, looks } = seamsOver(sel);
    seams.request();
    const nodes = everyNode();
    let most = 0;
    let fewer = 0;
    for (let step = 0; step < 600; step++) {
      const n = nodes[Math.floor(random() * nodes.length)]!;
      const name = nameOf(n);
      const what = random();
      if (what < 0.65) {
        if (kept.has(name)) continue;
        kept.set(name, n);
        seams.nodeChanged(n.level, n.nx, n.ny, n.nz);
      } else if (what < 0.8) {
        // A kept node goes, and leaves the selection when it was drawn.
        if (!kept.delete(name)) continue;
        seams.nodeChanged(n.level, n.nx, n.ny, n.nz);
        if (sel.remove(n)) seams.nodeLost(n.level, n.nx, n.ny, n.nz);
      } else {
        // A drawn chunk goes: the face of the node it lay against needs no seam any more.
        const chunks = [...sel.nodes()].filter((m) => m.level === 0);
        if (chunks.length === 0) continue;
        const c = chunks[Math.floor(random() * chunks.length)]!;
        const before = wanted(sel, kept.values()).length;
        sel.remove(c);
        seams.nodeChanged(0, c.nx, c.ny, c.nz);
        if (wanted(sel, kept.values()).length < before) fewer++;
      }
      const before = looks();
      seams.request();
      const now = faces(seams);
      expect(now, `step ${step}`).toEqual(wanted(sel, kept.values()));
      expect(looks()).toBe(before);
      most = Math.max(most, now.length);
      if (step % 150 === 149) {
        // Another choice of the levels: every node is looked at once.
        sel = randomLevels(random, 0.7);
        seams.setSelection(sel);
        seams.request();
        await Promise.resolve();
        expect(faces(seams)).toEqual(wanted(sel, kept.values()));
        expect(looks()).toBe(before + 1);
      }
    }
    expect(most).toBeGreaterThan(20);
    expect(fewer).toBeGreaterThan(3);
  });

  it('are told as removed when what they faced leaves, and are not idle until they were looked at', () => {
    const sel = new DrawnLevels(grid, TOP);
    sel.add({ level: 1, nx: 0, ny: 0, nz: 0 });
    for (const [ny, nz] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) sel.add({ level: 0, nx: 2, ny, nz });
    const { seams, kept, told } = seamsOver(sel);
    kept.set('1:0,0,0:', { level: 1, nx: 0, ny: 0, nz: 0 });
    seams.request();
    expect(faces(seams)).toEqual(['1:0,0,0:1']);
    expect(seams.reads(0, 2, 1, 1)).toBe(true);
    expect(seams.pending()).toBe(false);
    sel.remove({ level: 0, nx: 2, ny: 1, nz: 1 });
    seams.nodeChanged(0, 2, 1, 1);
    expect(seams.pending()).toBe(true);
    seams.request();
    expect(faces(seams)).toEqual([]);
    expect([...told]).toEqual(['1:0,0,0:1']);
    expect(seams.pending()).toBe(false);
  });
});
