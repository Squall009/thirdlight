/** The streamed textures' share of the graphics card: what the other budgets leave free, on a card whose memory is known. */
import type { ResidentReading } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { gpuTarget, memoryBudgetBytes, textureRoomBytes, type MachineMemory } from '@thirdlight/project-model';
import { TextureRoom, TEXTURE_ROOM_STEP_BYTES } from './texture-room';

const GiB = 2 ** 30;
const HIGH = { lighting: 'high' } as const;
const CARD: MachineMemory = { systemGiB: 64, gpuGiB: 32, gpuClass: 'discrete' };
const FULL: ResidentReading = { voxelMaterials: 64 * GiB, farGpu: 64 * GiB, impostors: 64 * GiB };

describe('textureRoomBytes', () => {
  it('a 32 GB card whose other budgets hold little lends most of three quarters of it; all budgets together never pass that', () => {
    const own = memoryBudgetBytes(HIGH, 'textures', CARD);
    const free = textureRoomBytes(HIGH, CARD, { voxelMaterials: GiB, farGpu: GiB / 4 });
    expect(free).toBeGreaterThan(20 * GiB);
    expect(free).toBeLessThan(gpuTarget(CARD) - 1.25 * GiB);
    // Full, they still leave more than the textures' own share there.
    const full = textureRoomBytes(HIGH, CARD, FULL);
    expect(full).toBeGreaterThan(own);
    expect(full + memoryBudgetBytes(HIGH, 'voxelMaterials', CARD) + memoryBudgetBytes(HIGH, 'farGpu', CARD) + memoryBudgetBytes(HIGH, 'impostors', CARD)).toBeLessThanOrEqual(gpuTarget(CARD));
    // The more the others hold, the less.
    expect(textureRoomBytes(HIGH, CARD, { voxelMaterials: 4 * GiB })).toBe(textureRoomBytes(HIGH, CARD, { voxelMaterials: 3 * GiB }) - GiB);
  });

  it('their own share where the card is not known, shares the memory, or a player set less', () => {
    for (const m of [null, { systemGiB: 64, gpuClass: 'discrete' }, { systemGiB: 64, gpuClass: 'integrated' }, { ...CARD, player: 2 }] as const) expect(textureRoomBytes(HIGH, m, {})).toBe(memoryBudgetBytes(HIGH, 'textures', m));
    expect(textureRoomBytes(HIGH, { ...CARD, player: 4 }, {})).toBe(textureRoomBytes(HIGH, CARD, {}));
    // Never below it, however small the card.
    const small: MachineMemory = { systemGiB: 16, gpuGiB: 4, gpuClass: 'discrete' };
    expect(textureRoomBytes(HIGH, small, FULL)).toBe(memoryBudgetBytes(HIGH, 'textures', small));
  });
});

describe('the room while the page runs', () => {
  it('goes down as soon as the others grow, up only by large steps, and is read twice a second', () => {
    const given: number[] = [];
    let held: ResidentReading = {};
    let reads = 0;
    const room = new TextureRoom((b) => given.push(b), () => (reads++, held));
    room.follow((h) => textureRoomBytes(HIGH, CARD, h));
    room.step(0);
    room.step(100);
    room.step(499);
    expect([given.length, reads]).toEqual([1, 2]);
    expect(given[0]! % TEXTURE_ROOM_STEP_BYTES).toBe(0);
    held = { voxelMaterials: 4 * GiB };
    room.step(500);
    expect(given[1]).toBeLessThanOrEqual(given[0]! - 3.5 * GiB);
    held = { voxelMaterials: 4 * GiB - TEXTURE_ROOM_STEP_BYTES };
    room.step(1000);
    expect(given).toHaveLength(2);
    held = { voxelMaterials: 2 * GiB };
    room.step(1500);
    expect(given[2]).toBeGreaterThan(given[1]!);
  });

  it('gives a small share as it is', () => {
    const given: number[] = [];
    new TextureRoom((b) => given.push(b), () => ({})).follow(() => 512 * 2 ** 20 + 7);
    expect(given).toEqual([512 * 2 ** 20 + 7]);
  });
});
