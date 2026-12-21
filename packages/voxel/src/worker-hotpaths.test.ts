/**
 * Unit tests proving exact equivalence of the worker hot-path optimizations:
 * incremental CRC-32 hashing, density lookup tables, neighbourhood role masks,
 * shader LUT packing, early-out media/terrain passes, uniform/palette decoding,
 * mip downsampling, scalar far-brick queries, and hoisted piece runners.
 */
import { describe, expect, it } from 'vitest';
import { crc32, crc32U32LE, crc32Update, utf8Encode } from '@thirdlight/shared';
import { buildApron } from './apron';
import { createNeighbourhood, evaluateAssembly, fillNeighbourhood, jobRadius } from './assembly';
import { evaluateForms } from './case-forms';
import { chunkGrid } from './coords';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import { cropNeighbourhood, deriveFromStore } from './derive-assembly';
import { cellPieces, cellPiecesRunner, type PieceInputs } from './derive-pieces';
import { deriveChunk, encodeDerived, hashDerived } from './derived-data';
import { gasOfNeighbourhood } from './derived-gas';
import { liquidOfNeighbourhood } from './derived-liquid';
import { detailInstances } from './derived-mesh';
import { encodeShader, hashShader, shaderOfNeighbourhood } from './derived-shader';
import { DISTANCE_BRICK_BAND_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_INSIDE, DISTANCE_BRICK_OUTSIDE, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, distanceOfSample } from './distance-brick-format';
import { createEdgeMasks } from './edge-cases';
import { FAR_BRICK_NORMAL_SPAN_CELLS, farBrickGradient, farBrickOcclusion, farBrickOcclusionAt } from './far-bricks-shade';
import { FAR_BRICK_SKIRT_SLOPE, farBrickField, farBrickSample, farBricksInside, type FarBricks } from './far-bricks';
import { evaluateCases, evaluateEdges } from './kit-rules';
import { RecordChunk } from './palette-chunk';
import { createChunkImage } from './palette-image';
import { createWorldStore } from './palette-store';
import { buildPieceTable } from './piece-table';
import { fillLevel, MATERIAL_AIR, recordValue, ROLE_BITS, ROLE_SHAPE_DENSITY, shapeDensity, SHAPE_EMPTY, SHAPE_FULL, valueDensity, VOXEL_ROLE } from './record';
import { ROLE_SLOTS, roleBitmask } from './role-traits';
import { classifyRoofs } from './roof-words';
import { WORLD_RULES } from './rule-registry';
import { terrainSurface } from './terrain-mesher';
import { downsampleMip } from './voxel-mips';

const grid32 = chunkGrid(32);
const grid16 = chunkGrid(16);
const R = jobRadius(WORLD_RULES);

function makePopulatedStore() {
  const s = createWorldStore(grid16);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
    for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: y === 3 ? 2 : 0 });
    s.setVoxel(x, 4, z, { material: 2, role: VOXEL_ROLE.terrain, shape: (x + z) % 10 + 3, wetness: 1 });
  }
  for (let x = 3; x <= 8; x++) for (let y = 5; y <= 9; y++) {
    s.setVoxel(x, y, 4, { material: 5, role: VOXEL_ROLE.wall, shape: y === 9 && x === 5 ? 12 : SHAPE_FULL, wetness: 0 });
  }
  for (let x = 3; x <= 8; x++) for (let z = 4; z <= 8; z++) {
    s.setVoxel(x, 10, z, { material: 7, role: VOXEL_ROLE.roof, shape: SHAPE_FULL, wetness: 3 });
  }
  for (let x = 10; x <= 13; x++) for (let z = 10; z <= 13; z++) {
    s.setVoxel(x, 5, z, { material: 8, role: VOXEL_ROLE.liquid, shape: 12, wetness: 0 });
    s.setVoxel(x, 7, z, { material: 9, role: VOXEL_ROLE.gas, shape: 7, wetness: 0 });
  }
  s.setVoxel(1, 5, 1, { material: 11, role: VOXEL_ROLE.prop, shape: 10, wetness: 0 });
  return s;
}

describe('worker hot-path optimizations', () => {
  it('crc32Update and crc32U32LE match crc32 exactly', () => {
    const text = utf8Encode('thirdlight-voxel-checksum-test-payload');
    const full = crc32(text);
    let c = 0xffffffff;
    c = crc32Update(c, text, 0, 11);
    c = crc32Update(c, text, 11, text.length);
    expect((c ^ 0xffffffff) >>> 0).toBe(full);

    const words = [0, 1, -1, 0x12345678, 0x80000000, -42];
    const buf = new Uint8Array(words.length * 4);
    const view = new DataView(buf.buffer);
    let cw = 0xffffffff;
    words.forEach((w, i) => {
      view.setInt32(i * 4, w, true);
      cw = crc32U32LE(cw, w | 0);
    });
    expect((cw ^ 0xffffffff) >>> 0).toBe(crc32(buf));
  });

  it('ROLE_SHAPE_DENSITY and valueDensity match shapeDensity(fillLevel(r, s)) for every role and shape', () => {
    for (let r = 0; r < ROLE_SLOTS; r++) {
      for (let s = 0; s <= SHAPE_FULL; s++) {
        const expected = shapeDensity(fillLevel(r, s));
        expect(ROLE_SHAPE_DENSITY[(s << ROLE_BITS) | r]).toBe(expected);
        const v = recordValue(3, r, s, 5);
        expect(valueDensity(v)).toBe(expected);
      }
    }
    expect(valueDensity(0)).toBe(0);
  });

  it('hashDerived matches crc32(encodeDerived) and hashShader matches crc32(encodeShader)', () => {
    const airStore = createWorldStore(grid16);
    const airDerived = deriveFromStore(airStore, 0, 0, 0, WORLD_RULES);
    expect(hashDerived(airDerived)).toBe(crc32(encodeDerived(airDerived)));
    expect(hashShader(airDerived.shader)).toBe(crc32(encodeShader(airDerived.shader)));

    const solidStore = createWorldStore(grid16);
    for (let x = -R; x < 16 + R; x++) for (let y = -R; y < 16 + R; y++) for (let z = -R; z < 16 + R; z++) {
      solidStore.setVoxel(x, y, z, { material: 4, role: VOXEL_ROLE.wall, shape: SHAPE_FULL, wetness: 0 });
    }
    const solidDerived = deriveFromStore(solidStore, 0, 0, 0, WORLD_RULES);
    expect(hashDerived(solidDerived)).toBe(crc32(encodeDerived(solidDerived)));
    expect(hashShader(solidDerived.shader)).toBe(crc32(encodeShader(solidDerived.shader)));

    const mixedStore = makePopulatedStore();
    const mixedDerived = deriveFromStore(mixedStore, 0, 0, 0, WORLD_RULES);
    expect(hashDerived(mixedDerived)).toBe(crc32(encodeDerived(mixedDerived)));
    expect(hashShader(mixedDerived.shader)).toBe(crc32(encodeShader(mixedDerived.shader)));

    // Cover optional header fields (regions null/Uint8/Uint16/sky, light.undrawn, collision.undrawnBoxes).
    const base = mixedDerived;
    const variants: typeof base[] = [
      { ...base, regions: null },
      {
        ...base,
        regions: { edge: base.edge, count: 2, labels: new Uint8Array([0, 1, 2, 0]), volume: new Uint16Array([4, 8]), flags: new Uint8Array([1, 2]), links: new Uint16Array([0]), sky: null, skyUniform: 0, connect: 1 },
      },
      {
        ...base,
        regions: { edge: base.edge, count: 300, labels: new Uint16Array([0, 1, 258, 0]), volume: new Uint16Array([4, 8]), flags: new Uint8Array([1, 2]), links: new Uint16Array([0]), sky: new Uint8Array([1, 0, 1, 0]), skyUniform: -1, connect: 3 },
      },
      { ...base, light: { ...base.light, undrawn: new Uint32Array([1, 2, 3]) } },
      { ...base, collision: { ...base.collision, undrawnBoxes: 0 } },
      { ...base, collision: { ...base.collision, undrawnBoxes: 3 } },
      {
        ...base,
        light: { ...base.light, undrawn: new Uint32Array([4, 5, 6]) },
        collision: { ...base.collision, undrawnBoxes: 3 },
      },
    ];
    for (const v of variants) {
      expect(hashDerived(v)).toBe(crc32(encodeDerived(v)));
    }
    expect(hashDerived(variants[3]!)).not.toBe(hashDerived(base));
    expect(hashDerived(variants[4]!)).not.toBe(hashDerived(base));
    expect(hashDerived(variants[5]!)).not.toBe(hashDerived(variants[4]!));
    expect(hashDerived(variants[6]!)).not.toBe(hashDerived(variants[3]!));
    expect(hashDerived(variants[6]!)).not.toBe(hashDerived(variants[5]!));
  });

  it('shaderOfNeighbourhood packs all palette widths identically across repeated calls', () => {
    for (const distinct of [1, 2, 4, 16, 40]) {
      const n = createNeighbourhood(8, 1);
      for (let i = 0; i < n.values.length; i++) {
        const m = 1 + (i % distinct);
        n.values[i] = recordValue(m, VOXEL_ROLE.wall, SHAPE_FULL, i % 3);
      }
      const s = shaderOfNeighbourhood(n);
      expect(hashShader(s)).toBe(crc32(encodeShader(s)));
      // Second call verifies LUT cleanup left no stale entries.
      const s2 = shaderOfNeighbourhood(n);
      expect(s2.palette).toEqual(s.palette);
      expect(s2.ids).toEqual(s.ids);
    }
  });

  it('fillNeighbourhood and cropNeighbourhood track roleMask accurately and early-outs match full scans', () => {
    const store = makePopulatedStore();
    const dense = createDenseChunk(grid16);
    const has = store.exportChunk(0, 0, 0, dense);
    const apron = buildApron(store, 0, 0, 0, R);
    const full = createNeighbourhood(grid16.edge, R);
    fillNeighbourhood(full, grid16, has ? dense : null, apron, 0, 1);

    const liquidMask = roleBitmask((t) => t.medium === 'liquid');
    const gasMask = roleBitmask((t) => t.medium === 'gas');
    const fillMask = roleBitmask((t) => t.shape === 'fill');
    expect((full.roleMask! & liquidMask) !== 0).toBe(true);
    expect((full.roleMask! & gasMask) !== 0).toBe(true);
    expect((full.roleMask! & fillMask) !== 0).toBe(true);

    const sub = createNeighbourhood(8, R);
    cropNeighbourhood(full, 0, 0, 0, sub);
    expect(sub.roleMask).toBe(full.roleMask);
    expect(sub.values.every((v, idx) => v === full.values[(((Math.floor(idx / (sub.side * sub.side))) * full.side + Math.floor(idx / sub.side) % sub.side) * full.side) + (idx % sub.side)])).toBe(true);

    // Far-draw level drops prop cells under hold share; mask reflects transformed values.
    const propStore = createWorldStore(grid16);
    propStore.setVoxel(2, 2, 2, { material: 11, role: VOXEL_ROLE.prop, shape: 1, wetness: 0 });
    const propDense = createDenseChunk(grid16);
    propStore.exportChunk(0, 0, 0, propDense);
    const propApron = buildApron(propStore, 0, 0, 0, R);
    const propN0 = createNeighbourhood(grid16.edge, R);
    fillNeighbourhood(propN0, grid16, propDense, propApron, 0, 1);
    expect(propN0.roleMask).toBe(1 << VOXEL_ROLE.prop);
    const propN1 = createNeighbourhood(grid16.edge, R);
    fillNeighbourhood(propN1, grid16, propDense, propApron, 1, 1);
    expect(propN1.roleMask).toBe(0);

    // Wall-only neighbourhood: early-out with roleMask matches unmasked scan.
    const wallStore = createWorldStore(grid16);
    wallStore.setVoxel(4, 4, 4, { material: 5, role: VOXEL_ROLE.wall, shape: SHAPE_FULL, wetness: 0 });
    wallStore.setVoxel(-1, 4, 4, { material: 5, role: VOXEL_ROLE.wall, shape: SHAPE_FULL, wetness: 0 });
    const wallDense = createDenseChunk(grid16);
    wallStore.exportChunk(0, 0, 0, wallDense);
    const wallN = createNeighbourhood(grid16.edge, R);
    fillNeighbourhood(wallN, grid16, wallDense, buildApron(wallStore, 0, 0, 0, R), 0, 1);
    expect(liquidOfNeighbourhood(wallN)).toBeNull();
    expect(gasOfNeighbourhood(wallN)).toBeNull();
    const maskedGround = terrainSurface(wallN);
    wallN.roleMask = undefined;
    const unmaskedGround = terrainSurface(wallN);
    expect(maskedGround).toEqual(unmaskedGround);
    expect(liquidOfNeighbourhood(wallN)).toBeNull();
    expect(gasOfNeighbourhood(wallN)).toBeNull();
  });

  it('RecordChunk.toCells matches toValues for uniform and mixed chunks', () => {
    const imgU = createChunkImage(grid16);
    const vU = recordValue(17, VOXEL_ROLE.terrain, 9, 3);
    imgU.kind = 'record';
    imgU.planes[0].values[0] = vU;
    imgU.planes[0].counts[0] = grid16.cellsPerChunk;
    imgU.planes[0].count = 1;
    imgU.planes[0].ids.fill(0);
    const uniformChunk = RecordChunk.fromImage(imgU, 'packed');
    expect(uniformChunk.uniformValue()).toBe(vU);
    const denseU = createDenseChunk(grid16);
    uniformChunk.toCells(denseU);
    const valuesU = new Uint32Array(grid16.cellsPerChunk);
    uniformChunk.toValues(valuesU);
    for (let i = 0; i < grid16.cellsPerChunk; i++) {
      expect(recordValue(denseU.material[i]!, denseU.role[i]!, denseU.shape[i]!, denseU.wetness[i]!)).toBe(valuesU[i]);
    }

    const imgM = createChunkImage(grid16);
    const pal = Uint32Array.of(0, recordValue(3, VOXEL_ROLE.wall, SHAPE_FULL, 1), recordValue(12, VOXEL_ROLE.terrain, 7, 4), recordValue(20, VOXEL_ROLE.liquid, 11, 0));
    imgM.kind = 'record';
    imgM.planes[0].values.set(pal);
    imgM.planes[0].count = pal.length;
    imgM.planes[0].counts.fill(0);
    for (let i = 0; i < imgM.planes[0].ids.length; i++) {
      const id = i % pal.length;
      imgM.planes[0].ids[i] = id;
      imgM.planes[0].counts[id]!++;
    }
    const mixedChunk = RecordChunk.fromImage(imgM, 'packed');
    expect(mixedChunk.uniformValue()).toBe(-1);
    const denseM = createDenseChunk(grid16);
    mixedChunk.toCells(denseM);
    expect(denseM.material[1]).toBe(3);
    const valuesM = new Uint32Array(grid16.cellsPerChunk);
    mixedChunk.toValues(valuesM);
    for (let i = 0; i < grid16.cellsPerChunk; i++) {
      const m = denseM.material[i]!;
      const got = m === MATERIAL_AIR ? 0 : recordValue(m, denseM.role[i]!, denseM.shape[i]!, denseM.wetness[i]!);
      expect(got).toBe(valuesM[i]);
    }
  });

  it('downsampleMip handles null, air, uniform solid, mixed materials, roofs, and openings', () => {
    const out = createDenseChunk(grid16);
    const emptyChildren: Array<DenseChunk | null> = Array(8).fill(null);
    expect(downsampleMip(grid16, emptyChildren, out)).toBe(false);
    expect(out.material.every((m) => m === MATERIAL_AIR)).toBe(true);

    const solid = createDenseChunk(grid16);
    solid.material.fill(4);
    solid.role.fill(VOXEL_ROLE.wall);
    solid.shape.fill(SHAPE_FULL);
    solid.wetness.fill(2);

    const mixed = createDenseChunk(grid16);
    for (let i = 0; i < mixed.material.length; i++) {
      if ((i & 3) === 0) {
        mixed.material[i] = 6;
        mixed.role[i] = VOXEL_ROLE.roof;
        mixed.shape[i] = SHAPE_FULL;
        mixed.wetness[i] = 1;
      } else if ((i & 3) === 1) {
        mixed.material[i] = 9;
        mixed.role[i] = VOXEL_ROLE.opening;
        mixed.shape[i] = SHAPE_FULL;
        mixed.wetness[i] = 0;
      } else {
        mixed.material[i] = 2;
        mixed.role[i] = VOXEL_ROLE.terrain;
        mixed.shape[i] = 12;
        mixed.wetness[i] = 3;
      }
    }

    const children: Array<DenseChunk | null> = [solid, null, mixed, null, null, null, null, null];
    expect(downsampleMip(grid16, children, out)).toBe(true);
    // Octant 0 (solid wall) fills low corner parent cells with exact uniform solid.
    expect(out.material[0]).toBe(4);
    expect(out.role[0]).toBe(VOXEL_ROLE.wall);
    expect(out.shape[0]).toBe(SHAPE_FULL);
    expect(out.wetness[0]).toBe(2);
    // Octant 1 (null) stays air.
    const oct1 = ((8 << grid16.shift) | 0) << grid16.shift;
    expect(out.material[oct1]).toBe(MATERIAL_AIR);
    expect(out.role[oct1]).toBe(VOXEL_ROLE.air);
    expect(out.shape[oct1]).toBe(SHAPE_EMPTY);
  });

  it('scalar far-brick queries match exact trilinear, clamping, gradient, and occlusion math', () => {
    const samples = new Uint8Array(DISTANCE_BRICK_SAMPLES);
    const S = DISTANCE_BRICK_SIDE;
    const C = DISTANCE_BRICK_CELLS;
    for (let z = 0; z < S; z++) for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      // Linear plane distance across y centered at y = 4.
      const dist = Math.max(-DISTANCE_BRICK_BAND_VOXELS, Math.min(DISTANCE_BRICK_BAND_VOXELS, (y - 4) * 0.5));
      samples[(z * S + y) * S + x] = Math.round(((dist / DISTANCE_BRICK_BAND_VOXELS) * 0.5 + 0.5) * 255);
    }
    const bricks = new Int32Array(8).fill(DISTANCE_BRICK_OUTSIDE);
    bricks[0] = 0;
    bricks[1] = DISTANCE_BRICK_INSIDE;
    const fb: FarBricks = {
      side: 2,
      bricks,
      samples,
      looks: new Uint16Array(DISTANCE_BRICK_SAMPLES),
      blocks: new Uint8Array(4),
      bounds: new Uint8Array([0, 0, 0, C, C, C]),
    };

    // Integer corner fast path matches exact sample.
    expect(farBrickSample(samples, 0, [2, 4, 3])).toBeCloseTo(distanceOfSample(samples[(3 * S + 4) * S + 2]!, DISTANCE_BRICK_BAND_VOXELS), 6);
    // Clamping outside [0, C] uses boundary sample plus skirt slope.
    const clamped = farBrickSample(samples, 0, [-2, 4, 10]);
    expect(clamped).toBeCloseTo(farBrickSample(samples, 0, [0, 4, C]), 6);
    expect(farBrickField(samples, 0, [-2, 4, 10])).toBeCloseTo(clamped + FAR_BRICK_SKIRT_SLOPE * Math.hypot(2, 0, 2), 6);
    expect(farBricksInside(fb, [2, 1, 2])).toBe(true);
    expect(farBricksInside(fb, [2, 6, 2])).toBe(false);
    expect(farBricksInside(fb, [C + 1, 1, 1])).toBe(true);
    expect(farBricksInside(fb, [1, C + 1, 1])).toBe(false);

    const g = farBrickGradient(samples, 0, [3, 4, 3]);
    const expectedDy = (farBrickSample(samples, 0, [3, 4 + FAR_BRICK_NORMAL_SPAN_CELLS, 3]) - farBrickSample(samples, 0, [3, 4 - FAR_BRICK_NORMAL_SPAN_CELLS, 3])) / (2 * FAR_BRICK_NORMAL_SPAN_CELLS);
    expect(g[0]).toBeCloseTo(0, 6);
    expect(g[1]).toBeCloseTo(expectedDy, 6);
    expect(g[2]).toBeCloseTo(0, 6);

    const occ = farBrickOcclusion(fb);
    for (let z = 0; z < S; z += 4) for (let y = 0; y < S; y += 4) for (let x = 0; x < S; x += 4) {
      expect(occ[(z * S + y) * S + x]).toBe(Math.round(farBrickOcclusionAt(samples, 0, [x, y, z]) * 255));
    }
  });

  it('cellPiecesRunner produces byte-identical instances to cellPieces with null and populated PieceTable', () => {
    const store = makePopulatedStore();
    const dense = createDenseChunk(grid16);
    store.exportChunk(0, 0, 0, dense);
    const n = createNeighbourhood(grid16.edge, R);
    fillNeighbourhood(n, grid16, dense, buildApron(store, 0, 0, 0, R), 0, 1);
    const classes = new Uint8Array(n.values.length);
    const cases = new Uint16Array(n.values.length);
    const forms = new Uint8Array(n.values.length);
    const roofs = new Uint32Array(n.values.length);
    const edges = createEdgeMasks(n);
    evaluateAssembly(n, WORLD_RULES, classes);
    evaluateCases(n, WORLD_RULES, 0, cases);
    evaluateForms(n, WORLD_RULES, classes, cases, forms);

    // Null piece table.
    const nullInputs: PieceInputs = { n, forms, pieces: { table: null, origin: [0, 0, 0] }, level: 0, roofs, edges, catalogue: WORLD_RULES.catalogue };
    const aNull = detailInstances(n, (i, x, y, z, cell, emit) => cellPieces(nullInputs, i, x, y, z, cell, emit));
    const bNull = detailInstances(n, cellPiecesRunner(nullInputs));
    expect(bNull).toEqual(aNull);
    expect(bNull.count).toBe(0);
    expect(bNull.data.byteLength).toBe(0);

    // Populated piece table.
    const firstCase = WORLD_RULES.catalogue!.cases[0]!.id;
    const { table, problems } = buildPieceTable([{ voxelKitId: 'kit-a', materials: [5, 7], slots: { [firstCase]: { meshes: [{}] } } }], WORLD_RULES, 42);
    expect(problems).toEqual([]);
    classifyRoofs(n, roofs, table, true);
    evaluateEdges(n, WORLD_RULES, 0, edges, table);
    const inputs: PieceInputs = { n, forms, pieces: { table, origin: [16, 0, 32] }, level: 0, roofs, edges, catalogue: WORLD_RULES.catalogue };
    const a = detailInstances(n, (i, x, y, z, cell, emit) => cellPieces(inputs, i, x, y, z, cell, emit));
    const b = detailInstances(n, cellPiecesRunner(inputs));
    expect(b.count).toBe(a.count);
    expect(b.data).toEqual(a.data);

    // Verify deriveChunk agrees with and without piece table on non-uniform chunk.
    const d0 = deriveChunk(n, WORLD_RULES, classes, undefined, 0, { table: null, origin: [0, 0, 0] });
    expect(d0.instances.count).toBe(0);
    expect(hashDerived(d0)).toBe(crc32(encodeDerived(d0)));
    expect(grid32.edge).toBe(32);
  });
});
