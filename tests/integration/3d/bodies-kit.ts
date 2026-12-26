/**
 * The set-up of the tests with bodies that are pushed about (loose objects,
 * people and animals): a scene of the character kit with the objects a test
 * adds, a script that runs in it, and what it noted.
 */
import { behaviorModule, type Mode } from '../m22-worker/harness';
import { holdMove, runScene, sceneOf, STAND_Y, T, type Any, type Run } from './character-kit';

export const transformOf = (r: Run, id: string): { position: number[]; rotation: number[] } => r.h.rt.getInterpolatedState().state.transforms.find((t: Any) => t.id === id);

export interface PlayOptions {
  script?: string;
  /** The objects that carry the script (the player's too; absent: one of its own), which moves them itself when `owns`. */
  on?: string[];
  owns?: boolean;
  /** Where the player starts (absent: out of the way), its controller and what it does. */
  start?: number[];
  controller?: Any;
  replay?: Any[];
  /** What the player has besides its controller, and the project's animators. */
  player?: Any;
  animators?: Any[];
  saves?: boolean;
  /** The project's tags: an object with the first one has `tags: 1`, with the second one 2, with both 3. */
  tags?: string[];
  /** The objects whose way the test looks at (`Run.watched`). */
  watch?: string[];
}

/** The scene run for some steps; `notes` is what the script put into `ctx.save`. */
export async function play(mode: Mode, extra: Any[], steps: number, o: PlayOptions = {}): Promise<Run & { notes: Any }> {
  const script = { behavior: { behaviorId: 'script', values: {} } };
  const own = o.script !== undefined && o.on === undefined ? [{ id: 'script-obj', components: { transform: T([0, 0, 0]), ...script } }] : [];
  const scene = sceneOf(o.controller ?? {}, o.start ?? [20, STAND_Y, 20], [...extra, ...own]);
  scene.entities.forEach((e, i) => {
    const more = { ...(e.id === 'player-0001' ? o.player : {}), ...(o.on?.includes(e.id) === true ? script : {}) };
    if (Object.keys(more).length > 0) scene.entities[i] = { ...e, components: { ...e.components, ...more } };
  });
  Object.assign(scene.snapshot, {
    scenes: [{ sceneId: 'scene-main', start: true, entityIds: scene.entities.map((e) => e.id) }],
    sceneList: [{ scene: 'scene-main' }],
    ...(o.tags !== undefined ? { tags: o.tags.map((name, bit) => ({ name, bit })) } : {}),
    ...(o.animators !== undefined ? { animators: o.animators } : {}),
    ...(o.saves === true ? { saveSchema: { version: 1, slots: 1, sections: ['components', 'storage'] } } : {}),
  });
  const mod = o.script === undefined ? null : behaviorModule('script', o.script);
  const r = await runScene(mode, scene, o.replay ?? holdMove(0, 0, 0), steps, {
    storage: true,
    watch: o.watch ?? [],
    ...(mod !== null ? { behaviors: [{ ...mod, row: { ...mod.row, ownedTransforms: o.owns === true ? ['@self'] : [] } }] } : {}),
  });
  return { ...r, notes: mod === null ? {} : await r.h.storage() };
}

/** A script that keeps every impact its object hears of, under the object's id. */
export const HEARS = `
export default {
  onImpact(_state, e, ctx) {
    ctx.save.set(ctx.entityId, [...(ctx.save.get(ctx.entityId) ?? []), e]);
  },
};
`;

/** A script that runs `body` in the intent phase: `s` is the step, `note` keeps a value for the test. */
export const onStep = (body: string, more = ''): string => `
export default {
  instantiate() { return { n: 0 }; },
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const note = (k, v) => ctx.save.set(k, v);
    const at = (id) => ctx.world.transform(id, { space: 'world' });
    ${body}
  },
  ${more}
};
`;
