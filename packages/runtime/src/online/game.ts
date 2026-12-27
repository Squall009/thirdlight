/** What of the running game an online game reaches. */
import type { EntityV3, RosterEntry } from '@thirdlight/project-model';

import type { AnimatorSystem } from '../animator-system';
import type { GameplayBlocks } from '../blocks';
import type { DialogueRunner } from '../dialogue';
import type { EntityAccess } from '../entity-access';
import type { EnvironmentDirector } from '../environment-director';
import type { KeptObjects } from '../kept';
import type { RuntimeMaterials } from '../material-params';
import type { PadRequests } from '../pad-output';
import type { RuntimeCharacters } from '../runtime-characters';
import type { RuntimeEntities } from '../runtime-entities';
import type { RuntimeFaults } from '../runtime-faults';
import type { RuntimePlayers } from '../runtime-players';
import type { RuntimeScenes } from '../runtime-scenes';
import type { RuntimeSim } from '../runtime-sim';
import type { SocketSystem } from '../sockets';
import type { GameUi } from '../player-ui';
import type { RuntimeViews } from '../views';

/** Where a copy that came into the game comes from. */
export interface CopyOrigin {
  /** The object whose script asked for it. */
  readonly origin?: string;
  /** The property values it was spawned with. */
  readonly properties?: Readonly<Record<string, unknown>>;
  /** The player it was made for. */
  readonly slot?: number;
}

/** The parts of the runtime an online game reaches (some are made after it: read when they are needed). */
export interface OnlineGame {
  readonly sim: RuntimeSim;
  readonly faults: RuntimeFaults;
  readonly kept: KeptObjects;
  readonly chars: RuntimeCharacters;
  readonly scenes: RuntimeScenes;
  readonly entities: RuntimeEntities;
  readonly players: RuntimePlayers;
  readonly environment: EnvironmentDirector;
  readonly sockets: SocketSystem;
  readonly views: RuntimeViews;
  readonly entityAccess: EntityAccess;
  readonly materials: RuntimeMaterials;
  readonly animators: AnimatorSystem;
  readonly dialogue: DialogueRunner;
  readonly ui: GameUi;
  /** What scripts have the players' gamepads do. */
  readonly pads: PadRequests;
  /** What the game keeps under names (`ctx.save`). */
  readonly saveStore: Map<string, unknown>;
  /** The gameplay blocks (null: not made yet). */
  blocks(): GameplayBlocks | null;
  /** The objects of a game of one fixed scene, and who is in the game when it starts. */
  readonly startObjects: readonly EntityV3[];
  readonly startRoster: readonly RosterEntry[];
  /** The run's number: another one after every restart. */
  runNumber(): number;
  /** The run starts over at the next step's boundary. */
  restart(): void;
  /** Which objects' scripts run here changed. */
  awayChanged(): void;
  /** What scripts can ask of this machine's game. */
  fields(): PropertyDescriptorMap;
}

/**
 * What is told once: a character goes somewhere; what a player asks the server
 * for (another scene, a new run); a script's call; something that happened to
 * an object; a copy a script of a player's machine wants made; what a player
 * presses, what they click, and what happens in their conversations; the
 * changes of a voxel world.
 */
export const EVENT = Object.freeze({ place: 1, ask: 2, call: 3, note: 4, spawn: 5, input: 6, click: 7, talk: 8, world: 9 });
