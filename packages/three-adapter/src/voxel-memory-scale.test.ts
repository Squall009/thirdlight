/**
 * The page's machine figure (page-memory-machine.ts) and the voxel material pool on it: the figure read from the page's
 * query fields or the browser's hint, fixed once with the GPU class, lowered by a player; a larger GPU gives the pool
 * more full slots with the same arrays; an out-of-memory error from an array's creation stops the scale at the floor
 * once, the pool kept (retargeted, never made again). A counting renderer stands for the GPU, with error scopes.
 */
import { describe, expect, it } from 'vitest';
import { PLAYER_MEMORY_SCALE_MAX, memoryBudgetBytes, textureRoomBytes, VOXEL_MATERIAL_POOL_BYTES_BY_TIER, type QualityLevelConfig } from '@thirdlight/project-model';

import { MEMORY_FLOOR_SESSION_KEY, PageMemory, type SessionLike } from './page-memory-machine';
import { createQualityControl } from './quality-control';
import type { VoxelLookRecord } from './voxel-material-looks';
import { countingRenderer, rgba, testDecode, testSource } from './voxel-pool-fixture';
import { WorldLooks, type WorldLooksHost } from './voxel-world-looks';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const session = (): SessionLike & { items: Map<string, string> } => {
  const items = new Map<string, string>();
  return { items, getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v) };
};
const records = (n: number): VoxelLookRecord[] => Array.from({ length: n }, (_, i) => ({ materialId: `m${i + 1}`, shader: 'standard', params: {}, voxel: { id: i + 1, use: 'construction', surfaces: { wall: { albedo: `t${i + 1}` } } } })) as unknown as VoxelLookRecord[];

describe("the page's machine figure", () => {
  it('reads the query fields (bucketed again), else the browser hint, else the 8 GB machine; fixed once with the GPU class', () => {
    expect(new PageMemory({ search: '?sysmem=24&gpumem=12' }).machine()).toBeNull();
    const told = new PageMemory({ search: '?sysmem=24&gpumem=12', deviceMemory: 8 });
    told.fix('discrete');
    told.fix('intel-integrated');
    expect(told.machine()).toEqual({ systemGiB: 16, gpuGiB: 12, gpuClass: 'discrete', systemReported: true });
    const hint = new PageMemory({ search: '?sysmem=lots', deviceMemory: 4 });
    hint.fix('intel-integrated');
    expect(hint.machine()).toEqual({ systemGiB: 4, gpuClass: 'intel-integrated' });
    const none = new PageMemory({ search: '' });
    none.fix('unknown');
    expect(none.machine()).toEqual({ systemGiB: 8, gpuClass: 'unknown' });
    expect(none.scale('low')).toBe(1);
  });

  it("takes a card's memory by the name the browser gives where none was told, and never more than the named card has", () => {
    const CARD = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11)';
    const RADEON = 'ANGLE (AMD, AMD Radeon RX 7900 XTX (0x0000744C) Direct3D11 vs_5_0 ps_5_0, D3D11)';
    const APU = 'ANGLE (AMD, AMD Radeon(TM) Graphics (0x0000164E) Direct3D11 vs_5_0 ps_5_0, D3D11)';
    const at = (search: string, name: string | null, gpuClass: Parameters<PageMemory['fix']>[0], vendor?: string): PageMemory => {
      const m = new PageMemory({ search, deviceMemory: 8, cardName: () => name });
      m.fix(gpuClass, vendor);
      return m;
    };
    const web = at('', CARD, 'discrete', 'nvidia');
    expect(web.machine()).toEqual({ systemGiB: 8, gpuGiB: 32, gpuByName: true, gpuClass: 'discrete' });
    expect(web.scale('high')).toBeGreaterThan(PLAYER_MEMORY_SCALE_MAX);
    // The name can be of a card sold with more: a player may raise it, unlike a figure that was told.
    const small = at('', CARD.replace('5090', '4060 Ti'), 'discrete', 'nvidia');
    expect(small.machine()!.gpuGiB).toBe(8);
    small.setPlayer(PLAYER_MEMORY_SCALE_MAX);
    expect(small.scale('high')).toBe(PLAYER_MEMORY_SCALE_MAX);
    // WebGPU does not tell a Radeon card from an integrated Radeon; the name does.
    expect(at('', RADEON, 'unknown', 'amd').machine()).toEqual({ systemGiB: 8, gpuGiB: 24, gpuByName: true, gpuClass: 'discrete' });
    expect(at('?gpumem=4', APU, 'unknown', 'amd').machine()).toMatchObject({ gpuClass: 'unknown' });
    // Told: the figure stands, but a second, larger card in the machine does not count for the one drawn on.
    expect(at('?gpumem=16', CARD.replace('5090', '4060 Ti'), 'discrete', 'nvidia').machine()).toEqual({ systemGiB: 8, gpuGiB: 16, gpuClass: 'discrete' });
    expect(at('?gpumem=32', CARD.replace('5090', '3060'), 'discrete', 'nvidia').machine()!.gpuGiB).toBe(12);
    // No name, a stand-in, a card not known, or another GPU's name: as before.
    for (const name of [null, 'NVIDIA GeForce GTX 980, or similar', CARD.replace('5090', '9990'), RADEON]) expect(at('', name, 'discrete', 'nvidia').machine()).toEqual({ systemGiB: 8, gpuClass: 'discrete' });
    // A GPU without memory of its own is not asked for.
    let asked = 0;
    new PageMemory({ search: '', cardName: () => (asked++, CARD) }).fix('intel-integrated', 'intel');
    expect(asked).toBe(0);
  });

  it("lets a player's texture memory raise the scale only where the GPU's own figure was not told (per figure)", () => {
    // The desktop shell's case: system memory told, no GPU memory: a discrete card's player may raise to the most.
    const shell = new PageMemory({ search: '?sysmem=64' });
    shell.fix('discrete');
    expect(shell.machine()).toEqual({ systemGiB: 64, gpuClass: 'discrete', systemReported: true });
    expect(shell.scale('high')).toBeCloseTo(1.4019, 3);
    shell.setPlayer(PLAYER_MEMORY_SCALE_MAX);
    expect(shell.scale('high')).toBe(PLAYER_MEMORY_SCALE_MAX);
    // Its GPU memory told: the player only lowers.
    const card = new PageMemory({ search: '?sysmem=64&gpumem=8' });
    card.fix('discrete');
    const own = card.scale('high');
    card.setPlayer(PLAYER_MEMORY_SCALE_MAX);
    expect(card.scale('high')).toBe(own);
    card.setPlayer(1);
    expect(card.scale('high')).toBe(1);
    // A shared GPU whose system memory was told: the same.
    const laptop = new PageMemory({ search: '?sysmem=16' });
    laptop.fix('intel-integrated');
    const lap = laptop.scale('low');
    laptop.setPlayer(PLAYER_MEMORY_SCALE_MAX);
    expect(laptop.scale('low')).toBe(lap);
  });

  it("takes a player's texture memory, and stops at the floor once: a lost device for the tab's next start too", () => {
    const s = session();
    let changes = 0;
    const m = new PageMemory({ search: '', session: s, changed: () => changes++ });
    m.fix('intel-integrated');
    m.setPlayer(3);
    expect(m.scale('low')).toBe(3);
    expect(m.stop('out-of-memory')).toBe(true);
    expect(m.stop('out-of-memory')).toBe(false);
    expect([m.machine(), m.scale('low'), m.diagnostics().stopped]).toEqual([null, 1, 'out-of-memory']);
    expect(s.items.has(MEMORY_FLOOR_SESSION_KEY)).toBe(false);
    m.stop('device-lost');
    expect(s.items.get(MEMORY_FLOOR_SESSION_KEY)).toBe('1');
    expect(changes).toBe(3);
    const next = new PageMemory({ search: '?sysmem=64', session: s });
    next.fix('discrete');
    expect([next.machine(), next.diagnostics().stopped]).toEqual([null, 'lost-before']);
  });

  it("gives the streamed textures the level's budget on the machine once the device is up", () => {
    const budgets: number[] = [];
    // The other budgets full: nothing to lend.
    const full = { voxelMaterials: 2 ** 40, farGpu: 2 ** 40, impostors: 2 ** 40 };
    const control = createQualityControl(
      { renderControl: { setLevel: () => undefined } as never, lodTuning: { bias: 0, set: () => false }, setLightLimits: () => undefined, setPixelRatioCap: () => undefined, environment: () => null, changed: () => undefined, setTextureRoom: (roomOf) => budgets.push(roomOf(full)) },
      { project: { quality: 'high' }, memory: (changed) => new PageMemory({ search: '?gpumem=24', changed }) },
    );
    const floor = memoryBudgetBytes({ lighting: 'high' }, 'textures');
    const FAR_GPU_FLOOR = memoryBudgetBytes({ lighting: 'high' }, 'farGpu');
    expect(budgets).toEqual([floor]);
    control.setDevice({ api: 'webgpu', vendor: 'nvidia' });
    const room = textureRoomBytes({ lighting: 'high' }, control.memory.machine(), full);
    expect(room).toBeGreaterThan(memoryBudgetBytes({ lighting: 'high' }, 'textures', control.memory.machine()));
    expect(budgets).toEqual([floor, room]);
    expect(budgets[1]).toBeGreaterThan(floor);
    expect(control.diagnostics().memory.scale).toBeGreaterThan(1);
    // The far field's bytes the page tells the simulation (the adapter's worldBudgets): scaled, then the floor after a stop.
    const farOf = (): number => memoryBudgetBytes(control.level(), 'farGpu', control.memory.machine());
    expect(farOf()).toBeGreaterThan(FAR_GPU_FLOOR);
    control.memory.stop('out-of-memory');
    expect(budgets[2]).toBe(floor);
    expect(farOf()).toBe(FAR_GPU_FLOOR);
  });
});

describe('the voxel material pool on the machine', () => {
  function looksOn(level: QualityLevelConfig, memory: PageMemory, n: number, renderer: ReturnType<typeof countingRenderer>['renderer'], edge: number, known: boolean): WorldLooks {
    const host: WorldLooksHost = {
      opts: {
        mapFile: (_map, texture) => Promise.resolve(testSource(edge + 0 * texture.length)),
        decode: testDecode,
        decodeRgba: rgba,
        ...(known ? { mapEdge: () => edge } : {}),
        residency: { level: () => level, memory: () => memory },
      },
      surfaces: () => [],
      renderer: () => renderer,
      maxLayers: () => 2048,
      uses: () => ({ eye: [0, 0, 0], uses: Array.from({ length: n }, (_, i) => ({ x: (i + 1) * 0.4, y: 0, z: 0, radius: 0, materials: [i + 1] })) }),
      meansGiven: () => undefined,
      applied: () => undefined,
    };
    const looks = new WorldLooks(host);
    looks.load(records(n));
    return looks;
  }

  it('a 24 GiB discrete GPU at high gives more full slots than the floor, with the same arrays', async () => {
    const high = { id: 'high', lighting: 'high' } as unknown as QualityLevelConfig;
    const run = async (search: string): Promise<{ full: number; quarter: number; arrays: string[]; budget: number }> => {
      const memory = new PageMemory({ search });
      memory.fix('discrete');
      const { renderer } = countingRenderer();
      const looks = looksOn(high, memory, 300, renderer, 4096, true);
      for (let i = 0; i < 6; i++) {
        looks.frame(i * 33);
        await settle();
      }
      const s = looks.stats()!;
      return { full: s.fullPlanned, quarter: s.quarterPlanned, arrays: Object.keys(looks.pool!.textures).sort(), budget: looks.pool!.opts.budgetBytes! };
    };
    const floor = await run('?gpumem=2');
    const card = await run('?gpumem=24');
    expect(floor.budget).toBe(VOXEL_MATERIAL_POOL_BYTES_BY_TIER.high);
    expect(card.budget).toBeGreaterThan(floor.budget);
    expect([floor.quarter, card.quarter]).toEqual([300, 300]);
    expect(floor.full).toBe(25);
    expect(card.full).toBeGreaterThan(3 * floor.full);
    expect(card.arrays).toEqual(floor.arrays);
  });

  it('an out-of-memory grow stops the page at the floor once: the grow dropped, the pool kept and retargeted', async () => {
    const low = { id: 'low', lighting: 'low', voxelTexelDensity: 512 } as unknown as QualityLevelConfig;
    const memory = new PageMemory({ search: '?gpumem=24' });
    memory.fix('discrete');
    // The first arrays (4 layers) are made; any larger one (a grow) is refused by the device.
    const { renderer, scopes } = countingRenderer((t) => (t.image as { depth: number }).depth > 4);
    const looks = looksOn(low, memory, 12, renderer, 256, false);
    const scaled = memoryBudgetBytes(low, 'voxelMaterials', memory.machine());
    expect(scaled).toBeGreaterThan(memoryBudgetBytes(low, 'voxelMaterials'));
    let pool = null;
    for (let i = 0; i < 80 && memory.machine() !== null; i++) {
      looks.frame(i * 33);
      pool ??= looks.pool;
      await settle();
    }
    expect(memory.diagnostics().stopped).toBe('out-of-memory');
    expect(scopes.filter((s) => s.endsWith(':error')).length).toBeGreaterThanOrEqual(1);
    const drawn = looks.pool!;
    const arrays = { ...drawn.textures };
    for (let i = 80; i < 100; i++) {
      looks.frame(i * 33);
      await settle();
    }
    // One pool all along: kept, its memory the floor's from the next frame, its arrays still drawn.
    expect(looks.pool).toBe(pool);
    expect(looks.pools).toBe(1);
    expect(drawn.opts.budgetBytes).toBe(memoryBudgetBytes(low, 'voxelMaterials'));
    expect(looks.stats()!.shrinks).toBe(0);
    expect(drawn.textures.albedo).toBe(arrays.albedo);
    expect(drawn.textures.quarter).toBe(arrays.quarter);
    expect((drawn.textures.albedo!.image as { depth: number }).depth).toBe(4);
    // The plan keeps to the layers held: every set drawn is in an array, the rest on their means.
    expect(drawn.stats.quarter.resident).toBeLessThanOrEqual(4);
    // Stopped once: no scope after the stop asked for another grow.
    expect(memory.stop('out-of-memory')).toBe(false);
  });
});
