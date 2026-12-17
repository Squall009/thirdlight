/**
 * The crowd bench's `pool` variant as data (crowd-cli.ts places it): a crowd dressed the way a game dresses one, so
 * the draws a crowd makes follow the distinct parts in view and not a handful of shared ones. Four rigs (the figure's
 * 22-joint chain at four heights), each with its own pool of parts over six slots; every character a seeded rig and a
 * seeded part a slot from that rig's pool; half running, half idle; every other one playing its clips from the rig's
 * second clip file (two groups of clips, as a game's weapon groups).
 */
import { mulberry32 } from '@thirdlight/shared';

/** The slots: each a span of the chain (joint units) and how many parts a rig's pool has for it (40 a rig). */
export const POOL_SLOTS: readonly { readonly slot: string; readonly from: number; readonly to: number; readonly parts: number }[] = [
  { slot: 'boots', from: 0, to: 4, parts: 7 },
  { slot: 'legs', from: 4, to: 9, parts: 7 },
  { slot: 'belt', from: 9, to: 11, parts: 6 },
  { slot: 'chest', from: 11, to: 16, parts: 7 },
  { slot: 'shoulders', from: 16, to: 18, parts: 6 },
  { slot: 'head', from: 18, to: 22, parts: 7 },
];
export const POOL_PARTS_A_RIG = POOL_SLOTS.reduce((n, s) => n + s.parts, 0);
/** The chain's heights (m), one rig each. */
const RIG_HEIGHTS = [1.5, 1.6, 1.7, 1.8] as const;
/** A rig's controllers: idle or run, from its own clips (`a`) or its second clip file (`b`). */
export const POOL_CONTROLLERS = ['idle-a', 'run-a', 'idle-b', 'run-b'] as const;

export interface PoolPart {
  readonly id: string;
  readonly slot: number;
  readonly from: number;
  readonly to: number;
  readonly sides: number;
  readonly radius: number;
  readonly color: [number, number, number];
}

export interface PoolRig {
  readonly id: string;
  /** The rig's second clip file (`clipsFor` the rig). */
  readonly clips: string;
  readonly seed: number;
  readonly height: number;
  readonly parts: readonly PoolPart[];
}

export interface PoolCharacter {
  readonly rig: string;
  /** One part id a slot, in `POOL_SLOTS` order, from the rig's pool. */
  readonly parts: readonly string[];
  readonly controller: (typeof POOL_CONTROLLERS)[number];
  readonly heading: number;
}

/** The rigs, their pools and `count` characters, all from `seed` (the same plan every run). */
export function poolPlan(count: number, seed: number): { rigs: PoolRig[]; characters: PoolCharacter[] } {
  const rnd = mulberry32(seed);
  const rigs: PoolRig[] = RIG_HEIGHTS.map((height, r) => {
    const id = `crowd-rig-${r}`;
    const parts: PoolPart[] = [];
    POOL_SLOTS.forEach((s, slot) => {
      for (let v = 0; v < s.parts; v += 1) {
        const hue = rnd();
        parts.push({ id: `crowd-r${r}-${s.slot}-${v}`, slot, from: s.from, to: s.to, sides: 8 + 2 * (v % 3), radius: 0.16 + 0.006 * v, color: [0.2 + 0.7 * hue, 0.2 + 0.6 * rnd(), 0.2 + 0.7 * (1 - hue)] });
      }
    });
    return { id, clips: `${id}-clips`, seed: seed + r, height, parts };
  });
  const characters: PoolCharacter[] = [];
  for (let i = 0; i < count; i += 1) {
    const rig = rigs[Math.floor(rnd() * rigs.length)]!;
    const parts = POOL_SLOTS.map((_, slot) => {
      const pool = rig.parts.filter((p) => p.slot === slot);
      return pool[Math.floor(rnd() * pool.length)]!.id;
    });
    const running = i % 4 >= 2;
    const group = i % 2 === 0 ? 'a' : 'b';
    characters.push({ rig: rig.id, parts, controller: `${running ? 'run' : 'idle'}-${group}`, heading: rnd() * Math.PI });
  }
  return { rigs, characters };
}
