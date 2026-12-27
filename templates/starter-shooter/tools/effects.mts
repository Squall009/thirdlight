/**
 * What effects of shots are made of, and those of this game: the empty case,
 * the light at the muzzle, and what wood and cloth throw out where they are
 * hit. The scripts play them by these ids and give the ways things fly. The
 * streak of a bullet, sparks and dust are the pack Guards'.
 */
import { canonicalEffect, effectGraphOfChains, type EffectBlock, type EffectChains, type EffectDef } from '@thirdlight/project-model';

import type { Command } from './commands.mts';

/** A block of a system, with the inputs that read a parameter of the effect, each times a number. */
type Block = EffectBlock & { readonly wires?: Readonly<Record<string, readonly [parameter: string, times: number]>> };
type Chains = Partial<Record<keyof EffectChains, readonly Block[]>>;
interface Parameter { readonly key: string; readonly type: 'float' | 'vec3'; readonly default: number | number[]; readonly label: string }

/** A system's graph: its chains, and beside a block the values its wires bring. */
function graphOf(chains: Chains): ReturnType<typeof effectGraphOfChains> {
  const graph = effectGraphOfChains(chains);
  for (const [context, blocks] of Object.entries(chains)) {
    blocks!.forEach((block, row) => {
      const at = graph.nodes.find((n) => n.id === `${context}-${row}`)!;
      Object.entries(block.wires ?? {}).forEach(([input, [key, times]], i) => {
        const id = `${at.id}-${input}`;
        const wire = (from: string, port: string, to: string, into: string): void => void graph.edges.push({ id: `e${graph.edges.length}`, from: { node: from, port }, to: { node: to, port: into } });
        graph.nodes.push({ id, type: 'value.parameter', position: [at.position[0] - 160, at.position[1] + i * 60 - 40], data: { key } });
        if (times === 1) return wire(id, 'value', at.id, input);
        graph.nodes.push({ id: `${id}-by`, type: 'value.vec3', position: [at.position[0] - 160, at.position[1] + i * 60], data: { value: [times, times, times] } }, { id: `${id}-x`, type: 'math.multiply', position: [at.position[0] - 80, at.position[1] + i * 60 - 20], data: { type: 'vec3' } });
        wire(id, 'value', `${id}-x`, 'a');
        wire(`${id}-by`, 'value', `${id}-x`, 'b');
        wire(`${id}-x`, 'out', at.id, input);
      });
    });
  }
  return graph;
}

interface System { readonly id: string; readonly name: string; readonly most: number; readonly chains: Chains }
export function effect(effectId: string, name: string, seed: number, reach: number, parameters: readonly Parameter[], systems: readonly System[]): Command {
  const def: EffectDef = {
    effectId, name, duration: 0.1, loop: false, seed,
    bounds: { center: [0, 0, 0], size: [reach * 2, reach * 2, reach * 2] },
    ...(parameters.length > 0 ? { parameters: parameters.map((p) => ({ ...p, default: typeof p.default === 'number' ? p.default : [...p.default] })) } : {}),
    systems: systems.map((s) => ({ systemId: s.id, name: s.name, maxParticles: s.most, space: 'world', graph: graphOf(s.chains) })),
  };
  return { op: 'setEffect', args: { effect: canonicalEffect(def) } };
}

export const block = (type: string, data?: EffectBlock['data'], wires?: Block['wires']): Block => ({ type, ...(data !== undefined ? { data } : {}), ...(wires !== undefined ? { wires } : {}) });
export const burst = (count: number): Block => block('spawn.burst', { count });
export const life = (min: number, max = min): Block => block('init.lifetime', { min, max });
export const size = (min: number, max = min): Block => block('init.size', { min, max });
export const colour = (color: string, alpha = 1): Block => block('init.color', { color, alpha });
const FALL = block('update.gravity');
/** Gone at the end, not cut off: white with less and less of it. */
export const fade = (from = 0): Block => block('update.color.gradient', { gradient: from === 0 ? [0, 1, 1, 1, 1, 1, 1, 1, 1, 0] : [0, 1, 1, 1, 1, from, 1, 1, 1, 1, 1, 1, 1, 1, 0] });

export const OUT: Parameter = { key: 'out', type: 'vec3', default: [0, 1, 0], label: 'Out of the surface' };
/** Out of a surface: from a little above it, `slow` to `fast` metres a second along its normal and `aside` to every side. */
export const thrown = (slow: number, fast: number, aside: number): Block[] => [
  block('init.position.sphere', { radius: 0.015 }),
  block('init.velocity.direction', { speedMin: 0, speedMax: aside }),
  block('init.velocity', { min: [0, 0, 0], max: [0, 0, 0] }, { min: ['out', slow], max: ['out', fast] }),
];

/** A puff of dust that slows down, grows and is gone. `picture`: of a puff. */
export const dust = (picture: string, count: number, color: string, alpha: number, large: number, fast: number): System => ({
  id: 'dust', name: 'Dust', most: count,
  chains: {
    spawn: [burst(count)],
    initialize: [...thrown(fast * 0.25, fast, fast * 0.3), life(0.35, 0.8), size(large * 0.6, large), colour(color, alpha), block('init.rotation', { angleMin: -180, angleMax: 180, spinMin: -40, spinMax: 40 })],
    update: [block('update.drag', { coefficient: 5 }), block('update.size.curve', { curve: [0, 0.3, 0.25, 0.8, 1, 1.5] }), fade()],
    output: [block('output.billboard', { texture: picture, soft: true, softDistance: 0.12 })],
  },
});
/** Bits of what was hit, that fall. */
export const bits = (count: number, color: string, small: number, large: number, fast: number): System => ({
  id: 'bits', name: 'Bits', most: count,
  chains: {
    spawn: [burst(count)],
    initialize: [...thrown(fast * 0.3, fast, fast * 0.45), life(0.35, 0.75), size(small, large), colour(color), block('init.rotation', { angleMin: -180, angleMax: 180, spinMin: -900, spinMax: 900 })],
    update: [FALL, block('update.drag', { coefficient: 1.2 }), fade(0.8)],
    output: [block('output.billboard')],
  },
});
/** `picture`: a round, soft light. */
export const sparks = (picture: string, count: number, fast: number): System => ({
  id: 'sparks', name: 'Sparks', most: count,
  chains: {
    spawn: [burst(count)],
    initialize: [...thrown(fast * 0.2, fast, fast * 0.7), life(0.08, 0.32), size(0.012, 0.03), colour('#ffc06a')],
    update: [FALL, block('update.drag', { coefficient: 2.5 }), fade(0.4)],
    output: [block('output.billboard', { texture: picture, blend: 'additive' })],
  },
});
/** Light for a moment. */
export const light = (color: string, intensity: number, range: number, seconds: number): System => ({
  id: 'light', name: 'Light', most: 1,
  chains: { spawn: [burst(1)], initialize: [block('init.position.point'), life(seconds), colour(color)], update: [fade()], output: [block('output.light', { maxLights: 1, intensity, range })] },
});

/** The pack's picture of a puff. */
const PUFF = 'guard-dust-picture';

export const EFFECTS: readonly Command[] = [
  effect('case', 'Empty case', 12, 6, [{ key: 'velocity', type: 'vec3', default: [1.5, 1.5, 0], label: 'Velocity' }, { key: 'floor', type: 'vec3', default: [0, -1.4, 0], label: 'The floor under it' }], [{
    id: 'case', name: 'Case', most: 1,
    chains: {
      spawn: [burst(1)],
      initialize: [block('init.position.point'), block('init.velocity', { min: [0, 0, 0], max: [0, 0, 0] }, { min: ['velocity', 0.9], max: ['velocity', 1.1] }), life(1.4), size(0.042), colour('#ffffff'), block('init.rotation', { angleMin: -180, angleMax: 180, spinMin: 500, spinMax: 1100 })],
      update: [FALL, block('update.collide.plane', { normal: [0, 1, 0], bounce: 0.34, friction: 0.35 }, { point: ['floor', 1] })],
      output: [block('output.mesh', { model: 'kit-case', orient: 'velocity', blend: 'opaque', shading: 'lit' })],
    },
  }]),
  // Ten and more of these a second light the wall before the player: enough to be seen, not enough to flicker the whole view.
  effect('muzzle-light', 'Light at the muzzle', 13, 8, [], [light('#ffb55e', 1.5, 7, 0.05)]),
  effect('hit-wood', 'Hit: wood', 22, 3, [OUT], [dust(PUFF, 5, '#cdb48e', 0.38, 0.3, 2), bits(12, '#b88d58', 0.008, 0.024, 3.6)]),
  effect('hit-soft', 'Hit: cloth', 24, 3, [OUT], [dust(PUFF, 6, '#a99a7c', 0.45, 0.34, 1.6), bits(4, '#8e7f5e', 0.006, 0.014, 2)]),
];
