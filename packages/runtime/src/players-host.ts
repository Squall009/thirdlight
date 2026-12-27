/**
 * What the players (`RuntimePlayers`) reach of the running game, over its
 * parts: characters come into the physics world, the placements and the
 * blocks and leave them, their objects are switched off and on, copies are
 * made and taken away. A physics failure on the way stops the game with its
 * reason, as one in a step does.
 */
import { enterPlayer, leavePlayer } from './arriving-players';
import type { GameplayBlocks } from './blocks';
import type { EntityAccess } from './entity-access';
import type { RuntimeCharacters } from './runtime-characters';
import type { RuntimeEntities } from './runtime-entities';
import type { RuntimeFaults } from './runtime-faults';
import type { RuntimeInput } from './runtime-input';
import type { RuntimeOnline } from './runtime-online';
import type { PlayersHost } from './runtime-players';
import type { RuntimeScenes } from './runtime-scenes';
import type { RuntimeSim } from './runtime-sim';
import type { GameUi } from './player-ui';
import type { RuntimeViews } from './views';

/** The parts of the runtime (some are made after the players are: read when they are needed). */
export interface PlayersParts {
  readonly sim: RuntimeSim;
  readonly faults: RuntimeFaults;
  readonly chars: RuntimeCharacters;
  readonly scenes: RuntimeScenes;
  readonly entities: RuntimeEntities;
  readonly entityAccess: EntityAccess;
  readonly blocks: GameplayBlocks | null;
  readonly input: RuntimeInput;
  readonly views: RuntimeViews;
  readonly ui: GameUi;
  /** This machine's part in an online game (null: none). */
  readonly online: Pick<RuntimeOnline, 'placedElsewhere' | 'readElsewhere' | 'ownOf'> | null;
}

export function playersHostOf(rt: PlayersParts): PlayersHost {
  const { sim, faults, chars } = rt;
  const { controllers, placement } = chars;
  /** Run a change of the physics world; false after a fail-stop. */
  const physical = (change: () => void): boolean => {
    try {
      change();
    } catch (e) {
      faults.failStopFromError(e, sim.stepIndex);
    }
    return sim.stateName !== 'failed';
  };
  const parts = (): Parameters<typeof enterPlayer>[1] => ({ controllers, placement, blocks: rt.blocks });
  return {
    controllers,
    get physics3d() {
      return sim.physics3d;
    },
    inputStatus: (slot) => (slot === null ? rt.input.status.view : rt.input.status.viewOf(slot)),
    setCursor: (mode) => rt.input.cursorControl.request(mode),
    transform: (id) => sim.curr.get(id),
    parentOf: (id) => {
      const data = sim.entities.get(id);
      return data === undefined ? undefined : (data.parentId ?? null);
    },
    order: () => sim.order,
    document: (id) => rt.scenes.entityDocument(id),
    inactive: () => rt.entityAccess.inactive(),
    switchNow: (ids, active) => rt.entityAccess.switchNow(ids, active),
    enter: (entity) => physical(() => void enterPlayer(entity, parts())),
    exit: (id) => void physical(() => leavePlayer(id, parts())),
    putBack: (id) => rt.entities.putBack(id),
    place: (id, position, yaw) => {
      if (rt.online?.placedElsewhere(id, position, yaw) === true) return;
      // At once (who comes beside them looks for a free place in this very boundary), and as a respawn, which starts its controller from rest.
      if (sim.physics3d !== undefined && !physical(() => controllers.place3D(id, position[0], position[1], position[2]))) return;
      placement.of(id)?.requestRespawn([position[0], position[1], position[2]], yaw);
    },
    going: (id) => placement.of(id)?.going ?? null,
    leftBySave: () => placement.leftBySave,
    isOneWay: (entityId) => rt.blocks?.isOneWay(entityId) === true,
    copy: (prefabId, slot, position, yaw) => rt.entities.addPlayerCopy(prefabId, slot, position, yaw),
    remove: (rootId) => rt.entities.removeSpawned(rootId),
    went: (slots) => {
      for (const part of [rt.views, rt.ui, rt.input]) part.forget(slots);
    },
    failed: () => sim.stateName === 'failed',
    grounded: ([x, y, z]) => rt.entities.voxels.ground.loadedAt(x, z, y),
    spawnPlace: () => chars.spawnPlace(),
    loading: () => rt.scenes.anyLoading(),
    viewYaw: (slot) => chars.cameraYaw3D(slot),
    views: () => rt.views.list,
    camera: (slot) => rt.online?.ownOf('camera', slot, rt.views.controlOf(slot)) ?? rt.views.controlOf(slot),
    ui: (slot) => rt.online?.ownOf('ui', slot, rt.ui.controlOf(slot)) ?? rt.ui.controlOf(slot),
    readElsewhere: (slots) => rt.online?.readElsewhere(slots),
    warn: (message) => faults.log('thirdlight.runtime:players', 'warn', message),
  };
}
