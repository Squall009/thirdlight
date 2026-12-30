import { describe, expect, it } from 'vitest';

import { memoryBudgetBytes, memoryScale } from '@thirdlight/project-model';
import { MEMORY_BUDGET_BY_TIER } from '@thirdlight/runtime';
import { MEMORY_BUDGET_IDS } from '@thirdlight/shared';
import { memoryReport } from './page-memory';

const MIB = 2 ** 20;

describe('the resident-bytes report', () => {
  it("gives every budget of the tier's table a row: the threads' readings added up, the adapter's own counts and budgets, null where nothing counts", () => {
    const diagnostics = {
      textures: { residentBytes: 100 * MIB, budgetBytes: 256 * MIB },
      probes: { textureBytes: 4 * MIB, budgetBytes: 128 * MIB },
      surfaceCache: { usedBytes: 40 * MIB, budgetBytes: 32 * MIB },
    };
    const m = memoryReport('low', [{ voxelStream: 300 * MIB, lightVolume: 30 * MIB, impostors: 12 * MIB }, { voxelStream: 84 * MIB, physics: 8 * MIB, regionStitch: 4 * MIB, farGpu: 96 * MIB }], diagnostics);
    expect(m.tier).toBe('low');
    expect(m.rows.map((r) => r.id)).toEqual([...MEMORY_BUDGET_IDS]);
    const row = Object.fromEntries(m.rows.map((r) => [r.id, r]));
    expect([row.voxelStream!.resident, row.voxelStream!.budget, row.voxelStream!.use]).toEqual([384 * MIB, 768 * MIB, 0.5]);
    expect(row.physics!.resident).toBe(8 * MIB);
    expect(row.farGpu!.resident).toBe(96 * MIB);
    // The project's own texture budget (256), not the table's default (512).
    expect([row.textures!.resident, row.textures!.budget]).toEqual([100 * MIB, 256 * MIB]);
    expect(row.probes!.resident).toBe(4 * MIB);
    expect(row.surfaceCache!.use).toBe(1.25);
    expect([row.lightVolume!.resident, row.regionStitch!.resident]).toEqual([30 * MIB, 4 * MIB]);
    // Plants' impostor atlases, the page's store's reading, against the tier's entry (48 MiB at low).
    expect([row.impostors!.resident, row.impostors!.budget, row.impostors!.use]).toEqual([12 * MIB, 48 * MIB, 0.25]);
    for (const id of ['walkGraph', 'farSelection', 'sceneObjects', 'instanceSets', 'sunField', 'voxelWalk', 'voxelCover', 'voxelMaterials', 'fluidRipples', 'sceneColour', 'fogWindow', 'undo'] as const) expect([row[id]!.resident, row[id]!.use]).toEqual([null, null]);
    expect(m.page).toEqual({ resident: (392 + 4) * MIB, budget: (768 + 8 + 16 + 512 + 48 + 32 + 16 + 32) * MIB, target: MEMORY_BUDGET_BY_TIER.low.target!.page });
    expect(m.gpu).toEqual({ resident: (96 + 100 + 40 + 4 + 30 + 12) * MIB, budget: (384 + 256 + 1024 + 32 + 128 + 36 + 64 + 16 + 48) * MIB + 128 ** 2 * 16 + 65536 + 256 ** 2 * 8 + 64 * 32 * 64 * 2, target: MEMORY_BUDGET_BY_TIER.low.target!.gpu });
    // JSON-safe (the capture file holds it).
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
  });

  it("without readings or diagnostics every row reads null against the table's own budget; a tier without a target says so", () => {
    const m = memoryReport('high', [], undefined);
    expect(m.rows.every((r) => r.resident === null && r.use === null)).toBe(true);
    expect(m.rows.map((r) => r.budget)).toEqual(MEMORY_BUDGET_BY_TIER.high.entries.map((e) => e.bytes));
    expect([m.page.resident, m.page.target, m.gpu.target]).toEqual([0, null, null]);
  });

  it("on the page's machine: the four cache-like GPU rows and the voxel chunks scaled (each with its floor and scale), the far field's with them, the machine's target", () => {
    const machine = { systemGiB: 32, gpuGiB: 32, gpuClass: 'discrete' as const };
    const m = memoryReport('high', [], { quality: { memory: { machine } } });
    const row = Object.fromEntries(m.rows.map((r) => [r.id, r]));
    const floor = Object.fromEntries(MEMORY_BUDGET_BY_TIER.high.entries.map((e) => [e.id, e.bytes]));
    const scale = memoryScale('high', machine);
    expect(scale).toBeGreaterThan(5);
    // The far field's too: the simulation is given the page's scaled bytes beside the quality id.
    for (const id of ['textures', 'impostors', 'farGpu'] as const) {
      expect([row[id]!.budget, row[id]!.floor]).toEqual([Math.floor(scale * floor[id]!), floor[id]]);
      expect(row[id]!.scale).toBeCloseTo(scale, 6);
    }
    // The voxel materials end sooner: at what arrays a graphics card gives one texture hold.
    expect([row.voxelMaterials!.budget, row.voxelMaterials!.floor]).toEqual([memoryBudgetBytes({ lighting: 'high' }, 'voxelMaterials', machine), floor.voxelMaterials]);
    expect(row.voxelMaterials!.scale).toBeGreaterThan(4);
    expect(row.voxelMaterials!.scale).toBeLessThan(scale);
    for (const id of ['lightVolume', 'sunField', 'fogWindow', 'surfaceCache', 'probes', 'physics'] as const) expect([row[id]!.budget, row[id]!.scale]).toEqual([floor[id], 1]);
    // The chunks round the player follow the system's memory.
    expect([row.voxelStream!.budget, row.voxelStream!.scale]).toEqual([4 * floor.voxelStream!, 4]);
    expect(m.gpu.target).toBe(0.75 * 32 * 2 ** 30);
    expect(m.gpu.budget).toBeLessThan(m.gpu.target!);
  });
});
