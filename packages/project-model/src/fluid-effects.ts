/**
 * The fluids' engine effects: a splash where something enters a fluid fast,
 * a wake behind what moves through one, and the mist a fall throws. They are
 * effects graph assets (`content.effects[]`, the `effect` graph kind) that
 * the Basic Kit ships (packs/basic-kit writes these definitions into its
 * `setEffect` commands, so the kit and the engine name the same ids), and
 * the runtime plays them by these ids from the simulation's fluid events,
 * movers and fall points. A project without them plays nothing (the effect
 * player lists the id as unknown); a project may change its copies freely.
 *
 * Each particle draws the kit's soft round sprite ({@link FLUID_EFFECT_SPRITE}, a small KTX2 the Basic Kit ships
 * beside them): a billboard with no texture draws a flat square. Visual only, as every effect.
 */
import { canonicalEffect, type EffectDef, type EffectSystem } from './effects';
import type { GraphData } from './graph';

/** The ids the engine plays its fluid effects by (the Basic Kit's assets). */
export const FLUID_EFFECT_IDS = Object.freeze({ splash: 'basic-splash', wake: 'basic-wake', mist: 'basic-mist' } as const);

/** The texture asset the fluid effects' particles draw: the Basic Kit's soft round sprite (white, alpha falling to 0 at its rim). */
export const FLUID_EFFECT_SPRITE = 'basic-soft-dot';

/** Which of a fluid's engine effects a request is. */
export type FluidEffectKind = keyof typeof FLUID_EFFECT_IDS;

interface Block {
  readonly type: string;
  readonly data?: Record<string, unknown>;
}

/** A system's graph from its four chains (each block wired after the one before, from its context). */
function chains(c: Partial<Record<'spawn' | 'initialize' | 'update' | 'output', readonly Block[]>>): GraphData {
  const contexts = ['spawn', 'initialize', 'update', 'output'] as const;
  const g: GraphData = { nodes: [], edges: [] };
  contexts.forEach((ctx, col) => {
    g.nodes.push({ id: ctx, type: ctx, position: [col * 320, 0] });
    let prev: string = ctx;
    (c[ctx] ?? []).forEach((b, row) => {
      const id = `${ctx}-${row}`;
      g.nodes.push({ id, type: b.type, position: [col * 320, (row + 1) * 140], ...(b.data !== undefined ? { data: b.data as never } : {}) });
      g.edges.push({ id: `e${g.edges.length}`, from: { node: prev, port: 'then' }, to: { node: id, port: 'in' } });
      prev = id;
    });
  });
  return g;
}

const system = (systemId: string, name: string, maxParticles: number, graph: GraphData): EffectSystem => ({ systemId, name, maxParticles, space: 'world', graph });

/** White to clear over the life (gradient stops: t, r, g, b, a). */
const FADE = [0, 1, 1, 1, 1, 1, 1, 1, 1, 0];
/** Stays full most of the life, then goes. */
const LATE_FADE = [0, 1, 1, 1, 1, 0.6, 1, 1, 1, 0.8, 1, 1, 1, 1, 0];

/**
 * The splash: droplets thrown up and out that fall back and die at the surface (the origin is the point of entry on
 * the surface), and a ring of foam puffs running out over it. About a person's fall into water.
 */
const SPLASH: EffectDef = {
  effectId: FLUID_EFFECT_IDS.splash,
  name: 'Splash (Basic Kit)',
  duration: 1.5,
  loop: false,
  seed: 4101,
  bounds: { center: [0, 1, 0], size: [4, 3, 4] },
  systems: [
    system(
      'spray',
      'Spray',
      64,
      chains({
        spawn: [{ type: 'spawn.burst', data: { count: 40 } }],
        initialize: [
          { type: 'init.position.circle', data: { radius: 0.3 } },
          { type: 'init.velocity', data: { min: [-1.4, 2.4, -1.4], max: [1.4, 4.6, 1.4] } },
          { type: 'init.lifetime', data: { min: 0.6, max: 1.1 } },
          { type: 'init.size', data: { min: 0.05, max: 0.12 } },
          { type: 'init.color', data: { color: '#e9f4fb', alpha: 0.85 } },
        ],
        update: [
          { type: 'update.gravity' },
          // Back at the surface they are gone (the origin is on it).
          { type: 'update.kill.plane', data: { point: [0, -0.05, 0], normal: [0, 1, 0] } },
          { type: 'update.color.gradient', data: { gradient: LATE_FADE } },
        ],
        output: [{ type: 'output.billboard', data: { texture: FLUID_EFFECT_SPRITE, soft: true } }],
      }),
    ),
    system(
      'ring',
      'Ring',
      32,
      chains({
        spawn: [{ type: 'spawn.burst', data: { count: 20 } }],
        initialize: [
          { type: 'init.position.circle', data: { radius: 0.35, edge: true } },
          { type: 'init.velocity.direction', data: { speedMin: 0.5, speedMax: 0.9 } },
          { type: 'init.lifetime', data: { min: 0.8, max: 1.2 } },
          { type: 'init.size', data: { min: 0.2, max: 0.32 } },
          { type: 'init.color', data: { color: '#ffffff', alpha: 0.55 } },
        ],
        update: [{ type: 'update.drag', data: { coefficient: 1.5 } }, { type: 'update.color.gradient', data: { gradient: FADE } }],
        output: [{ type: 'output.billboard', data: { texture: FLUID_EFFECT_SPRITE, orient: 'axis', axis: [0, 1, 0], soft: true } }],
      }),
    ),
  ],
};

/** A wake's puff: a few foam flecks left on the surface behind a mover, spreading and fading (played again at a rate). */
const WAKE: EffectDef = {
  effectId: FLUID_EFFECT_IDS.wake,
  name: 'Wake (Basic Kit)',
  duration: 1,
  loop: false,
  seed: 4102,
  bounds: { center: [0, 0.2, 0], size: [3, 1, 3] },
  systems: [
    system(
      'foam',
      'Foam',
      16,
      chains({
        spawn: [{ type: 'spawn.burst', data: { count: 6 } }],
        initialize: [
          { type: 'init.position.circle', data: { radius: 0.3 } },
          { type: 'init.velocity.direction', data: { speedMin: 0.15, speedMax: 0.45 } },
          { type: 'init.lifetime', data: { min: 1.2, max: 1.8 } },
          { type: 'init.size', data: { min: 0.15, max: 0.3 } },
          { type: 'init.color', data: { color: '#ffffff', alpha: 0.5 } },
        ],
        update: [{ type: 'update.drag', data: { coefficient: 1 } }, { type: 'update.size.curve', data: { curve: [0, 0.6, 1, 1.6] } }, { type: 'update.color.gradient', data: { gradient: FADE } }],
        output: [{ type: 'output.billboard', data: { texture: FLUID_EFFECT_SPRITE, orient: 'axis', axis: [0, 1, 0], soft: true } }],
      }),
    ),
  ],
};

/** A fall's mist: soft spray rising and drifting from the fall's foot (the origin), carried by the wind; it loops. */
const MIST: EffectDef = {
  effectId: FLUID_EFFECT_IDS.mist,
  name: 'Fall mist (Basic Kit)',
  duration: 2,
  loop: true,
  seed: 4103,
  bounds: { center: [0, 1.5, 0], size: [6, 4, 6] },
  systems: [
    system(
      'mist',
      'Mist',
      96,
      chains({
        spawn: [{ type: 'spawn.rate', data: { rate: 24 } }],
        initialize: [
          { type: 'init.position.box', data: { center: [0, 0.2, 0], size: [1.5, 0.4, 1.5] } },
          { type: 'init.velocity', data: { min: [-0.4, 0.3, -0.4], max: [0.4, 1, 0.4] } },
          { type: 'init.lifetime', data: { min: 2, max: 3.5 } },
          { type: 'init.size', data: { min: 0.6, max: 1.3 } },
          { type: 'init.color', data: { color: '#e2edf3', alpha: 0.2 } },
        ],
        update: [{ type: 'update.wind', data: { influence: 0.5 } }, { type: 'update.drag', data: { coefficient: 0.5 } }, { type: 'update.size.curve', data: { curve: [0, 0.5, 1, 1.6] } }, { type: 'update.color.gradient', data: { gradient: FADE } }],
        output: [{ type: 'output.billboard', data: { texture: FLUID_EFFECT_SPRITE, soft: true, softDistance: 0.5 } }],
      }),
    ),
  ],
};

/** The three effects as the Basic Kit ships them (splash, wake, mist), in the canonical form a project stores. */
export const FLUID_EFFECTS: readonly EffectDef[] = Object.freeze([SPLASH, WAKE, MIST].map(canonicalEffect));
