/**
 * Archived in 48.2 (block layers removed): the block-chunk bake of surface-rules.test.ts (material
 * rules on a block layer's walls and tops, hand paint over them). Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';

// ---- block layers -----------------------------------------------------------------------------------

const TYPES: BlockType[] = [
  { blockId: 'stone', name: 'Stone', variants: [{ color: '#888888' }], shape: 'full' },
  { blockId: 'brick', name: 'Brick', variants: [{ color: '#aa4444' }], shape: 'full' },
];
const types = new Map(TYPES.map((t) => [t.blockId, t]));
const resolver: BlockLookResolver = { source: (t, v, fm) => ({ key: `c:${t.blockId}`, source: shapeSource(t.shape, fm[0], fm[1], fm[2]), uv: 'world' }) };
const edit = (g: BlockGrid, ...edits: BlockEdit[]): void => {
  const r = applyBlockEdits(g, edits, { types, stamps: new Map() });
  if (!r.ok) throw new Error(`${r.path}: ${r.message}`);
};

describe('block rules', () => {
  const layer = (wallPaint: boolean, rules: SurfaceRule[]): BlockLayerComponent => ({ cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [16, 8, 16] }, ...(wallPaint ? { wallPaint: true } : {}), rules });
  /** Ground 1 row deep, a brick block 3 rows tall on x 4-7, z 4-7 (walls 3 m high), a cell with a steep top. */
  const grid = (l: BlockLayerComponent): BlockGrid => {
    const g = new BlockGrid(l);
    edit(g, { kind: 'fill', box: [0, 0, 0, 16, 1, 16], cell: { block: 'stone' } }, { kind: 'fill', box: [4, 1, 4, 8, 4, 8], cell: { block: 'brick' } }, { kind: 'cells', at: [12, 1, 12], cell: { block: 'stone', corners: [0, 0, 3, 3] } });
    g.takeDirty();
    return g;
  };
  /** Each vertex's weights with its normal and position (world: the layer at y 10). */
  function colours(g: BlockGrid, l: BlockLayerComponent): { p: number[]; n: number[]; w: number[] }[] {
    const out: { p: number[]; n: number[]; w: number[] }[] = [];
    for (const part of meshBlockChunk(g, 0, 0, types, resolver, blockTopOptions(l))) {
      const c = chunkMeshPaint(g, types, 0, 0, { wallPaint: l.wallPaint === true, topSubdivision: 1, rules: new SurfaceRuleSet(l.rules!), origin: [0, 10, 0] }, part);
      for (let i = 0; i < part.positions.length / 3; i++) out.push({ p: [...part.positions.subarray(i * 3, i * 3 + 3)], n: [...part.normals.subarray(i * 3, i * 3 + 3)], w: [...c.weights.subarray(i * 4, i * 4 + 4)] });
    }
    return out;
  }
  for (const wallPaint of [false, true]) {
    it(`a slope rule paints walls and steep tops, flat tops keep the base (wall paint ${wallPaint ? 'on' : 'off'})`, () => {
      const l = layer(wallPaint, [{ layer: 3, slope: { min: 45 } }, { layer: 2, blocks: ['brick'], face: 'top' }, { layer: 1, height: { max: 11.5 }, face: 'top' }]);
      const vs = colours(grid(l), l);
      const walls = vs.filter((v) => Math.abs(v.n[1]!) < 0.1);
      expect(walls.length).toBeGreaterThan(20);
      for (const v of walls) expect(v.w, JSON.stringify(v)).toEqual([0, 0, 0, 255]);
      // The brick block's top (y 4): layer 2; the ground's top (y 1, world 11): layer 1 by height.
      const brickTop = vs.filter((v) => v.n[1]! > 0.99 && Math.abs(v.p[1]! - 4) < 1e-4);
      expect(brickTop.length).toBeGreaterThan(3);
      for (const v of brickTop) expect(v.w).toEqual([0, 0, 255, 0]);
      const groundTop = vs.filter((v) => v.n[1]! > 0.99 && Math.abs(v.p[1]! - 1) < 1e-4);
      for (const v of groundTop) expect(v.w).toEqual([0, 255, 0, 0]);
      // The steep top (rising 3 m over 1 m: 72°) by its own slope.
      const steep = vs.filter((v) => v.n[1]! > 0.2 && v.n[1]! < 0.5);
      expect(steep.length).toBeGreaterThan(2);
      for (const v of steep) expect(v.w).toEqual([0, 0, 0, 255]);
    });
  }

  it('rules on tops only leave an unpainted wall on its own layer 1 (the second); the top wraps over the lip', () => {
    const l = layer(true, [{ layer: 2, blocks: ['brick'], face: 'top' }, { layer: 3, height: { max: 11.5 }, face: 'top' }]);
    const g = grid(l);
    // Columns built by surface edits (whole heights and a sloped one) on top of the ground.
    edit(g, { kind: 'surface', columns: [9, 4, 4, 4, 4, 4, 10, 4, 3, 3.5, 4, 3.5] });
    const vs = colours(g, l);
    const walls = vs.filter((v) => Math.abs(v.n[1]!) < 0.1);
    expect(walls.length).toBeGreaterThan(40);
    // One wall step (0.5 m) below a run's top the wall is its own: layer 1; at the lip it is the top's rule.
    const inside = (v: { p: number[] }): boolean => v.p[0]! > 3.99 && v.p[0]! < 11.01 && v.p[2]! > 3.99 && v.p[2]! < 8.01;
    const tall = walls.filter((v) => inside(v) && v.p[1]! < 2.51);
    expect(tall.length).toBeGreaterThan(20);
    for (const v of tall) expect(v.w, JSON.stringify(v)).toEqual([0, 255, 0, 0]);
    // At the lip the unpainted top (layer 0) wraps over and fades to the wall's own layer one step down.
    const lip = walls.filter((v) => inside(v) && Math.abs(v.p[1]! - 4) < 1e-4 && v.p[0]! < 8.01);
    expect(lip.length).toBeGreaterThan(3);
    for (const v of lip) expect(v.w, JSON.stringify(v)).toEqual([255, 0, 0, 0]);
    // A rule for walls still paints them.
    const l2 = layer(true, [{ layer: 3, face: 'wall' }]);
    for (const v of colours(grid(l2), l2).filter((v) => Math.abs(v.n[1]!) < 0.1)) expect(v.w).toEqual([0, 0, 0, 255]);
  });

  it('hand paint stays over the rules; the paint\'s unpainted share shows them', () => {
    const l = layer(false, [{ layer: 3, slope: { min: 45 } }]);
    const g = grid(l);
    // Layer 2 painted by hand at full strength around (1, 1), half strength around (12, 3).
    edit(g, { kind: 'paint', at: [1, 1], radius: 1.2, strength: 1, channel: 2, falloff: 'constant' }, { kind: 'paint', at: [13, 3], radius: 1.2, strength: 0.5, channel: 1, falloff: 'constant' });
    const vs = colours(g, l);
    const top = (x: number, z: number) => vs.find((v) => v.n[1]! > 0.99 && Math.abs(v.p[0]! - x) < 1e-4 && Math.abs(v.p[2]! - z) < 1e-4 && Math.abs(v.p[1]! - 1) < 1e-4)!;
    expect(top(1, 1).w).toEqual([0, 0, 255, 0]);
    expect(top(13, 3).w).toEqual([128, 127, 0, 0]);
    expect(top(9, 9).w).toEqual([255, 0, 0, 0]);
  });
});
