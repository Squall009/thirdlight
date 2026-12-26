/** What of the running game an online game reaches. */
import type { EntityV3 } from '@thirdlight/project-model';

import type { EnvironmentDirector } from '../environment-director';
import type { KeptObjects } from '../kept';
import type { RosterEntry } from '../player-input';
import type { RuntimeCharacters } from '../runtime-characters';
import type { RuntimeEntities } from '../runtime-entities';
import type { RuntimeFaults } from '../runtime-faults';
import type { RuntimePlayers } from '../runtime-players';
import type { RuntimeScenes } from '../runtime-scenes';
import type { RuntimeSim } from '../runtime-sim';
import type { SocketSystem } from '../sockets';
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
  /** The objects of a game of one fixed scene, and who is in the game when it starts. */
  readonly startObjects: readonly EntityV3[];
  readonly startRoster: readonly RosterEntry[];
  /** The run's number: another one after every restart. */
  runNumber(): number;
  /** The run starts over at the next step's boundary. */
  restart(): void;
  /** Which objects' scripts run here changed. */
  awayChanged(): void;
}

/** What is told once: a character goes somewhere; what a player asks the server for (another scene, a new run). */
export const EVENT = Object.freeze({ place: 1, ask: 2 });
