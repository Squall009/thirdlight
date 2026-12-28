/**
 * Damaged looks: a material's own ranges over its kit's, riding in the
 * piece table, with how its cells are cut round a hole, and what a derive
 * makes of a cell wearing one where the material's edge is square (a cut
 * one: carved-break.test.ts): drawn whole with no trim, its shader entry the
 * look's material, at level 0 only, the same whether the shader data is
 * derived alone or with everything else.
 */
import { describe, expect, it } from 'vitest';
import { buildApron } from './apron';
import { jobRadius } from './assembly';
import { chunkGrid } from './coords';
import { CRACK_STRENGTH_MAX, DAMAGE_STAGE, DAMAGE_STAGES, damageEdgeOf, damageLooksProblems, resolveDamageLooks, resolveDamageStages, type DamageLooksSource } from './damage-stages';
import { deriveFromStore, deriveSectionPartsWithApron, deriveWithApron, partsApronRadius } from './derive-assembly';
import type { DerivedData } from './derived-data';
import { INSTANCE_BYTES, SURFACE_VERTEX_BYTES, surfaceCrackOf } from './derived-mesh';
import { SHADER_BORDER_CELLS, SHADER_CONSTRUCTION_BIT, shaderEntryAt, shaderMaterials, type ShaderOut } from './derived-shader';
import { EDGE_CASE_CATALOGUE } from './kit-case-catalogue';
import { createWorldStore, type PaletteStore } from './palette-store';
import { brokenCell, brokenLookOf, buildPieceTable, cellDamageStages, crackStrengthOf, cutOf, damageLookOf, damageStageOf, pieceTableChanges, pieceTableKitChanges, readPieceTable, type PieceKitSource, type PieceTable } from './piece-table';
import { DERIVED_PART, materialSwap, SHAPE_FULL, valueOf, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';

const S = DAMAGE_STAGE;
const CONCRETE = 3;
const BRICK = 4;
const BROKEN = 40;
const SHATTERED = 41;
/** Cracks 12-14, broken 7-11, shattered 1-6; its cells stay square. */
const LOOKS: DamageLooksSource = { material: CONCRETE, looks: [{ material: BROKEN, from: 11 }, { material: SHATTERED, from: 6 }], edge: 'square' };
/** A kit filling every slot with one mesh. */
const KIT: PieceKitSource = { voxelKitId: 'trim', materials: [CONCRETE, BRICK], slots: Object.fromEntries(EDGE_CASE_CATALOGUE.cases.map((c) => [c.id, { meshes: [{}] }])) };
const table = (damaged: readonly DamageLooksSource[] = [LOOKS], kits: readonly PieceKitSource[] = [KIT]): PieceTable => {
  const r = buildPieceTable(kits, WORLD_RULES, 7, damaged);
  expect(r.problems).toEqual([]);
  return r.table;
};
const wall = (material: number, shape: number): number => valueOf({ material, role: VOXEL_ROLE.wall, shape, wetness: 0 });

describe("a material's damaged looks", () => {
  it('run from the cracks down through each look to air, with no hole; a look carries no cracks over its own', () => {
    const { stages, problems } = resolveDamageLooks(LOOKS);
    expect(problems).toEqual([]);
    expect([...stages.look]).toEqual([0, ...Array<number>(6).fill(SHATTERED), ...Array<number>(5).fill(BROKEN), 0, 0, 0, 0]);
    expect([...stages.stage]).toEqual([0, ...Array<number>(11).fill(S.none), S.crack, S.crack, S.crack, S.none]);
    expect([14, 13, 12, 11, 1].map((v) => stages.crack[v])).toEqual([85, 170, 253, 0, 0]);
    const plain = resolveDamageLooks({ ...LOOKS, cracks: 0 }).stages;
    expect([...plain.crack].every((v) => v === 0)).toBe(true);
    expect([12, 13, 14].map((v) => [plain.stage[v], plain.look[v]])).toEqual([[0, 0], [0, 0], [0, 0]]);
  });

  it("end in the kit's hole from the integrity they say, with the kit's pieces there", () => {
    const kit = resolveDamageStages({ stage2: { min: 3, max: 10, pieces: 9 }, stage3: null }).stages;
    const { stages } = resolveDamageLooks({ ...LOOKS, hole: 4 }, kit);
    // The kit shows 3 and 4 with many pieces and says nothing of 1 and 2: the fewer there.
    expect([1, 2, 3, 4, 5].map((v) => stages.stage[v])).toEqual([S.few, S.few, S.many, S.many, S.none]);
    expect([4, 5, 7].map((v) => stages.look[v])).toEqual([0, SHATTERED, BROKEN]);
    expect(stages.pieces[S.many]).toBe(9);
  });

  it('name what is wrong with ranges that rise, meet or leave the scale, and draw the kit\'s stages for them', () => {
    const looks = (...from: number[]) => from.map((f) => ({ material: BROKEN, from: f }));
    for (const bad of [{ looks: [] }, { looks: looks(9, 9) }, { looks: looks(6, 11) }, { looks: looks(15) }, { looks: looks(0) }, { looks: looks(11), cracks: 11 }, { looks: looks(11), cracks: 15 }, { looks: looks(6), hole: 6 }, { looks: looks(9, 8, 7, 6, 5) }, { looks: looks(8.5) }]) {
      expect(damageLooksProblems(bad).length, JSON.stringify(bad)).toBeGreaterThan(0);
      expect(resolveDamageLooks({ material: CONCRETE, ...bad }).stages).toBe(DAMAGE_STAGES);
    }
    expect(damageLooksProblems({ looks: looks(14), cracks: 0, hole: 0 })).toEqual([]);
  });

  it('ride in the piece table by material, with a kit and without one, and decide only their own material\'s cells', () => {
    const bare = { ...LOOKS, material: 9, hole: 2 };
    const made = table([bare, LOOKS]);
    for (const t of [made, readPieceTable(made.bytes)]) {
      expect([14, 11, 6, SHAPE_FULL].map((i) => damageLookOf(t, wall(CONCRETE, i)))).toEqual([0, BROKEN, SHATTERED, 0]);
      expect(damageLookOf(t, wall(9, 3))).toBe(SHATTERED);
      expect([damageStageOf(t, wall(9, 2)), cellDamageStages(t, wall(9, 2)).pieces[S.few]]).toEqual([S.few, 3]);
      // Brick shares the kit and names nothing: the kit's stages. Ground has a fill, no damage.
      expect([damageStageOf(t, wall(BRICK, 8)), damageLookOf(t, wall(BRICK, 8)), crackStrengthOf(t, wall(BRICK, 8))]).toEqual([S.many, 0, 0]);
      expect(damageLookOf(t, valueOf({ material: CONCRETE, role: VOXEL_ROLE.terrain, shape: 7, wetness: 0 }))).toBe(0);
      expect([brokenLookOf(t, CONCRETE), brokenLookOf(t, BRICK), brokenLookOf(null, CONCRETE)]).toEqual([BROKEN, 0, 0]);
    }
    expect(damageLookOf(null, wall(CONCRETE, 8))).toBe(0);
    // Equal looks in any order give equal bytes; a changed one moves its own material alone.
    expect(table([LOOKS, bare]).bytes).toEqual(made.bytes);
    expect([...pieceTableChanges(made, table([LOOKS, { ...bare, hole: 1 }]))!]).toEqual([9]);
    expect([...pieceTableChanges(made, table([]))!].sort((a, b) => a - b)).toEqual([CONCRETE, 9]);
    // Painted from one to the other, a broken cell of the kit turns into a hole: its pieces and faces are not the same.
    expect(pieceTableKitChanges(made, [materialSwap(CONCRETE, BRICK)])).toBe(true);
    expect(pieceTableKitChanges(table([]), [materialSwap(CONCRETE, BRICK)])).toBe(false);
  });

  it('are left out of the table with a line each when malformed or given twice', () => {
    const r = buildPieceTable([KIT], WORLD_RULES, 0, [LOOKS, { ...LOOKS, looks: [{ material: 50, from: 9 }] }, { material: 5, looks: [{ material: 0, from: 9 }] }, { material: 6, looks: [{ material: 7, from: 15 }] }]);
    expect(r.problems.map((p) => p.split(':')[0])).toEqual([`material ${CONCRETE}`, 'material 5', 'material 6']);
    expect(r.table.damaged.size).toBe(1);
    expect(brokenLookOf(r.table, CONCRETE)).toBe(BROKEN);
  });
});

describe("how a material's damaged cells are cut", () => {
  const CUT: DamageLooksSource = { ...LOOKS, edge: 'ragged' };
  const bare = (more: Partial<DamageLooksSource>): DamageLooksSource => ({ material: CONCRETE, looks: [], ...more });
  /** The wholeness of a source's cells at some integrities. */
  const wholeAt = (src: DamageLooksSource, at: readonly number[], kit = DAMAGE_STAGES): number[] => at.map((v) => Number(resolveDamageLooks(src, kit).stages.cut!.whole[v]!.toFixed(3)));

  it('is ragged with looks and square without, unless it says', () => {
    const { material, looks } = LOOKS;
    expect([damageEdgeOf({ looks }), damageEdgeOf({ looks: [] }), damageEdgeOf({ looks, edge: 'square' }), damageEdgeOf({ looks: [], edge: 'rebar' })]).toEqual(['ragged', 'square', 'square', 'rebar']);
    const cut = (src: DamageLooksSource) => resolveDamageLooks(src).stages.cut;
    expect([cut({ material, looks })?.bars, cut({ material, looks, edge: 'rebar' })?.bars, cut(LOOKS)]).toEqual([false, true, null]);
    expect((['ragged', 'rebar', 'sheet'] as const).map((edge) => cut({ material, looks, edge })!).map(({ bars, sheet }) => [bars, sheet])).toEqual([[false, false], [true, false], [false, true]]);
  });

  it('leaves less of a cell the lower its integrity: chipped from its first look, open from its last, hardly anything at the end', () => {
    expect(wholeAt(CUT, [15, 12, 11, 6, 1])).toEqual([1, 1, 0.82, 0.56, 0.1]);
    const whole = resolveDamageLooks(CUT).stages.cut!.whole;
    for (let v = 1; v < 11; v++) expect(whole[v]!).toBeLessThan(whole[v + 1]!);
    // One look breaks open at once; a hole's integrity is where hardly anything is left, and its cells wear the last look down to air.
    expect(wholeAt({ material: CONCRETE, looks: [{ material: BROKEN, from: 9 }] }, [10, 9, 1])).toEqual([1, 0.56, 0.1]);
    expect(wholeAt({ ...CUT, hole: 3 }, [4, 3, 1])).toEqual([0.253, 0.1, 0.1]);
    const { stage, look } = resolveDamageLooks({ ...CUT, hole: 3 }).stages;
    expect([...stage.slice(1, 12)].every((s) => s === S.none)).toBe(true);
    expect([...look.slice(1, 4)]).toEqual([SHATTERED, SHATTERED, SHATTERED]);
  });

  it("goes by its kit's holes where it wears no look, under the whole crack pattern there", () => {
    const src = bare({ edge: 'ragged' });
    const { stage, crack, look } = resolveDamageLooks(src).stages;
    expect(wholeAt(src, [11, 10, 6, 1])).toEqual([1, 0.82, 0.56, 0.1]);
    expect([14, 11, 10, 1].map((v) => crack[v])).toEqual([64, CRACK_STRENGTH_MAX, CRACK_STRENGTH_MAX, CRACK_STRENGTH_MAX]);
    expect([14, 11, 10, 1].map((v) => stage[v])).toEqual([S.crack, S.crack, S.none, S.none]);
    expect([...look].every((m) => m === 0)).toBe(true);
    // A kit with one hole range opens at its top; one with none leaves nothing to cut by, and is drawn as ever.
    const one = resolveDamageStages({ stage2: { min: 3, max: 8 }, stage3: null }).stages;
    expect(wholeAt(src, [9, 8, 3, 1], one)).toEqual([1, 0.56, 0.1, 0.1]);
    const none = resolveDamageStages({ stage2: null, stage3: null }).stages;
    expect(resolveDamageLooks(src, none).stages).toBe(none);
  });

  it('names what is wrong with an edge', () => {
    expect(damageLooksProblems({ looks: LOOKS.looks, edge: 'jagged' as 'ragged' })).toEqual(['edge is one of square, ragged, rebar, sheet']);
    expect(damageLooksProblems({ looks: [], edge: 'ragged' })).toEqual([]);
    expect(damageLooksProblems({ looks: [], edge: 'rebar', cracks: 12, hole: 2 }).map((p) => p.split(' ')[0])).toEqual(['cracks', 'hole']);
    expect(damageLooksProblems({ looks: [], edge: 'square' })).toHaveLength(1);
  });

  it("rides in the piece table, and says which of its material's cells are broken", () => {
    const made = table([{ ...LOOKS, edge: 'rebar' }, bare({ material: 9, edge: 'ragged' }), bare({ material: 10, edge: 'sheet' })]);
    for (const t of [made, readPieceTable(made.bytes)]) {
      expect(t.cuts).toBe(true);
      expect([CONCRETE, 9, 10, BRICK].map((m) => cutOf(t, wall(m, 5))).map((c) => [c?.bars, c?.sheet])).toEqual([[true, false], [false, false], [false, true], [undefined, undefined]]);
      expect([SHAPE_FULL, 12, 11].map((v) => brokenCell(t, wall(CONCRETE, v)))).toEqual([false, false, true]);
      expect([11, 10].map((v) => brokenCell(t, wall(9, v)))).toEqual([false, true]);
      expect(brokenCell(t, wall(BRICK, 5))).toBe(false);
    }
    expect([table([LOOKS]).cuts, cutOf(table([LOOKS]), wall(CONCRETE, 5)), cutOf(null, wall(CONCRETE, 5))]).toEqual([false, null, null]);
    // Another edge is another shape of its cells.
    expect([...pieceTableChanges(table([LOOKS]), table([CUT]))!]).toEqual([CONCRETE]);
    expect(pieceTableKitChanges(table([LOOKS, { ...CUT, material: BRICK }]), [materialSwap(CONCRETE, BRICK)])).toBe(true);
  });
});

describe('a derive of a cell wearing a damaged look', () => {
  const grid = chunkGrid(16);
  /** A wall in the x-y plane at z 8 with a free corner at x 11, top at y 12, its cell (5, 6) at the integrity. */
  const AT = [5, 6, 8] as const;
  const world = (integrity: number, material = CONCRETE): PaletteStore => {
    const s = createWorldStore(grid);
    for (let x = 0; x <= 11; x++) for (let y = 0; y <= 12; y++) s.setVoxel(x, y, 8, { material, role: VOXEL_ROLE.wall, shape: SHAPE_FULL, wetness: 0 });
    s.setVoxel(...AT, { material, role: VOXEL_ROLE.wall, shape: integrity, wetness: 0 });
    // A corner cell of the free edge, damaged too.
    s.setVoxel(11, 9, 8, { material, role: VOXEL_ROLE.wall, shape: integrity, wetness: 0 });
    return s;
  };
  const derive = (s: PaletteStore, t: PieceTable | null, cx = 0): DerivedData => deriveFromStore(s, cx, 0, 0, WORLD_RULES, undefined, t);
  const entry = (s: ShaderOut, x: number, y: number, z: number): number => shaderEntryAt(s, ((x + SHADER_BORDER_CELLS) * s.side + z + SHADER_BORDER_CELLS) * s.side + y + SHADER_BORDER_CELLS);
  const pieces = (d: DerivedData, x: number, y: number, z: number): number => {
    let n = 0;
    for (let i = 0; i < d.instances.count; i++) if (d.instances.data[i * INSTANCE_BYTES] === x && d.instances.data[i * INSTANCE_BYTES + 1] === y && d.instances.data[i * INSTANCE_BYTES + 2] === z) n++;
    return n;
  };
  /** The base surface's area on z faces (cells²), whatever quads it is cut into. */
  const area = (d: DerivedData): number => {
    const view = new DataView(d.base.vertices.buffer, d.base.vertices.byteOffset, d.base.vertices.byteLength);
    const at = (v: number): number[] => [0, 2, 4].map((o) => view.getUint16(v * SURFACE_VERTEX_BYTES + o, true));
    let sum = 0;
    for (let i = 0; i < d.base.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => at(d.base.indices[i + k]!)) as [number[], number[], number[]];
      sum += Math.abs((b[0]! - a[0]!) * (c[1]! - a[1]!) - (b[1]! - a[1]!) * (c[0]! - a[0]!));
    }
    return sum;
  };
  const cracked = (d: DerivedData): boolean => {
    const view = new DataView(d.base.vertices.buffer, d.base.vertices.byteOffset, d.base.vertices.byteLength);
    return Array.from({ length: d.base.vertexCount }, (_, v) => surfaceCrackOf(view, v * SURFACE_VERTEX_BYTES)).some((c) => c > 0);
  };

  it('draws it whole in the look\'s material, blended from the shader grid, and leaves its trim off', () => {
    const t = table();
    const intact = derive(world(SHAPE_FULL), t);
    const trimmed = pieces(intact, 11, 9, 8);
    expect(trimmed, 'the free corner is trimmed').toBeGreaterThan(0);
    for (const [integrity, look] of [[11, BROKEN], [7, BROKEN], [6, SHATTERED], [1, SHATTERED]] as const) {
      const d = derive(world(integrity), t);
      expect(area(d), `integrity ${integrity}`).toBe(area(intact));
      expect(entry(d.shader, ...AT)).toBe(look | SHADER_CONSTRUCTION_BIT);
      expect(entry(d.shader, AT[0] + 1, AT[1], AT[2])).toBe(CONCRETE | SHADER_CONSTRUCTION_BIT);
      expect([...shaderMaterials([d.shader.palette])]).toEqual([CONCRETE, look]);
      expect([pieces(d, 11, 9, 8), pieces(d, 11, 11, 8)]).toEqual([0, pieces(intact, 11, 11, 8)]);
      expect(cracked(d)).toBe(false);
    }
    // A cracked cell wears its own material and keeps its trim.
    const crack = derive(world(13), t);
    expect(cracked(crack)).toBe(true);
    expect([...shaderMaterials([crack.shader.palette])]).toEqual([CONCRETE]);
    expect(pieces(crack, 11, 9, 8)).toBe(trimmed);
    // A material that names no looks derives as it did: a hole.
    expect(area(derive(world(7, BRICK), t))).toBeLessThan(area(intact));
  });

  it('reads it from the neighbouring chunk\'s border, and as intact in a coarser node', () => {
    const t = table();
    const s = world(SHAPE_FULL);
    for (let x = 12; x <= 20; x++) for (let y = 0; y <= 12; y++) s.setVoxel(x, y, 8, { material: CONCRETE, role: VOXEL_ROLE.wall, shape: SHAPE_FULL, wetness: 0 });
    s.setVoxel(15, 4, 8, { material: CONCRETE, role: VOXEL_ROLE.wall, shape: 9, wetness: 0 });
    expect(entry(derive(s, t).shader, 15, 4, 8)).toBe(BROKEN | SHADER_CONSTRUCTION_BIT);
    expect(entry(derive(s, t, 1).shader, -1, 4, 8)).toBe(BROKEN | SHADER_CONSTRUCTION_BIT);
    const coarse = deriveWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, jobRadius(WORLD_RULES)), (out) => s.exportChunk(0, 0, 0, out), undefined, 1, { table: t, chunk: [0, 0, 0] });
    expect(entry(coarse.shader, 15, 4, 8)).toBe(CONCRETE | SHADER_CONSTRUCTION_BIT);
  });

  it('gives the same shader data when only that is derived (a paint or rain on a broken wall)', () => {
    const t = table();
    const s = world(8);
    const [alone] = deriveSectionPartsWithApron(grid, buildApron(s, 0, 0, 0, partsApronRadius(DERIVED_PART.shader)), (out) => s.exportChunk(0, 0, 0, out), grid.edge as 16, [0], DERIVED_PART.shader, null, t);
    expect(alone!.shader).toEqual(derive(s, t).shader);
    const [without] = deriveSectionPartsWithApron(grid, buildApron(s, 0, 0, 0, partsApronRadius(DERIVED_PART.shader)), (out) => s.exportChunk(0, 0, 0, out), grid.edge as 16, [0], DERIVED_PART.shader);
    expect(entry(without!.shader!, ...AT)).toBe(CONCRETE | SHADER_CONSTRUCTION_BIT);
  });
});
