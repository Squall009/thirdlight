/** What the generic component access (`ctx.entity`) reads and writes in the running game. */
import type { EntityAccess, EntityAccessHost } from './entity-access';
import type { GameplayBlocks } from './blocks';
import type { KeptObjects } from './kept';
import type { RuntimeMaterials } from './material-params';
import type { RuntimeArgs } from './runtime-args';
import type { RuntimeCharacters } from './runtime-characters';
import type { RuntimeEntities } from './runtime-entities';
import type { RuntimeFaults } from './runtime-faults';
import type { RuntimePhases } from './runtime-phases';
import type { RuntimePlayers } from './runtime-players';
import type { RuntimeScenes } from './runtime-scenes';
import type { RuntimeSim } from './runtime-sim';
import type { ScriptContext } from './script-context';

/** The parts it reaches (some are made after it: read when they are needed). */
export interface EntityAccessParts {
  readonly sim: RuntimeSim;
  readonly faults: RuntimeFaults;
  readonly kept: KeptObjects;
  readonly chars: RuntimeCharacters;
  readonly players: RuntimePlayers;
  readonly phases: RuntimePhases;
  readonly scenes: RuntimeScenes;
  readonly entities: RuntimeEntities;
  readonly materials: RuntimeMaterials;
  readonly blocks: GameplayBlocks | null;
  readonly script: ScriptContext | undefined;
  readonly entityAccess: EntityAccess;
}

export function entityAccessHostOf(rt: EntityAccessParts, args: Pick<RuntimeArgs, 'materialIds' | 'partRigs'>): EntityAccessHost {
  const materialIds = args.materialIds !== undefined ? new Set(args.materialIds) : null;
  const partRigs: ReadonlyMap<string, string> | null = args.partRigs !== undefined ? new Map(Object.entries(args.partRigs)) : null;
  return {
    doc: (id) => rt.scenes.entityDocument(id),
    stepStartTransform: (id) => rt.sim.stepStart?.get(id) ?? rt.sim.curr.get(id),
    get curr() {
      return rt.sim.curr;
    },
    order: () => rt.sim.order,
    parentOf: (id) => rt.sim.entities.get(id)?.parentId ?? undefined,
    get controllerIds() {
      return rt.chars.controllers.ids;
    },
    isPhysicsBody: (id) => rt.chars.controllers.has(id) || rt.sim.entities.get(id)?.hasCollider === true,
    isKept: (id) => rt.kept.has(id),
    waits: (id) => rt.players.waits(id),
    keepProblem: (id, keep) => rt.entities.keepProblem(id, keep),
    setKept: (id, keep) => rt.entities.setKept(id, keep),
    transformIntentWrote: (id) => rt.phases.transformIntentWrote(id),
    hiddenAtStepStart: (id) => rt.blocks?.hiddenAtStepStart(id) ?? false,
    setVisible: (id, visible) => rt.blocks?.setVisible(id, visible),
    moverState: (id) => rt.blocks?.moverState(id) ?? null,
    setMover: (id, patch) => rt.blocks?.setMover(id, patch),
    get materials() {
      return rt.materials;
    },
    materialIds: () => materialIds,
    materialsSwapped: (id, swap) => {
      const doc = rt.scenes.entityDocument(id);
      if (doc !== undefined) rt.materials.remap(doc, swap);
    },
    // Objects were switched off or on (with their children): the blocks skip them, their colliders leave the physics
    // world (and come back where they are now), their scripts and animators stop ticking (read per step), the
    // renderer hides them (`hiddenEntities`).
    inactiveChanged: (off, on) => {
      rt.blocks?.setInactive(rt.entityAccess.inactive());
      // Their scripts stop or start ticking.
      rt.script?.ticks.invalidate();
      rt.chars.activeChanged(off, on);
    },
    record: (entry) => rt.faults.record(entry),
    stepIndex: () => rt.sim.stepIndex,
    partRigs: () => partRigs,
    warnParts: (message) => rt.faults.log('thirdlight.runtime:parts', 'warn', message),
  };
}
