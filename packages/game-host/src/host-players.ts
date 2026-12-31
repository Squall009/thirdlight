/**
 * The players at this machine, between the input owner (whose device is
 * whose) and the simulation (who is in the game): the page tells the devices
 * who plays here and how many more may come, and a press that joins lets
 * another player in.
 */
import { controllerPlayerOf, resolvePlayers, type ResolvedPlayers } from '@thirdlight/project-model';
import { playerNameProblem, validateRosterEntry, type PlayersControl, type PlayerView, type Runtime, type RuntimeSnapshot } from '@thirdlight/runtime';
import type { LocalPlayers } from '@thirdlight/input';
import type { GameHostObservation, HostInputOwner } from './host-types';
import { readOnce } from './read-once';
import type { SimCommand } from './sim-protocol';
import type { FrameMirror } from './sim-state';

/** Who plays here (`here`: who has been there longest first), and how many more a press may let in with so many in the game. */
export function localPlayersOf(settings: ResolvedPlayers, here: readonly number[], playing: number): LocalPlayers {
  const room = settings.join === 'press' ? Math.max(0, Math.min(settings.local - here.length, settings.max - playing)) : 0;
  return { slots: here, room, joinAction: settings.joinAction };
}

/** Once per host frame, before the menus and the next step's input are read. */
export function createHostPlayers(snapshot: RuntimeSnapshot, input: Pick<HostInputOwner, 'setPlayers' | 'takeJoins'>): (rt: Runtime) => void {
  const settings = snapshot.players !== undefined ? resolvePlayers(snapshot.players) : null;
  let seen: readonly PlayerView[] | null = null;
  let here: LocalPlayers | null = null;
  return (rt) => {
    const players = rt.players;
    if (settings === null || players === undefined) return;
    const view = players.view();
    if (view !== seen) {
      seen = view;
      here = localPlayersOf(settings, players.here(), view.length);
    }
    input.setPlayers?.(here);
    for (let n = input.takeJoins?.() ?? 0; n > 0; n -= 1) {
      const problem = players.join();
      if (problem !== null) console.warn(`[game-host] a player did not join: ${problem}`);
    }
  };
}

/** The characters placed in a scene and whose each is. */
const controllersIn = readOnce((entities: RuntimeSnapshot['scene']['entities']) =>
  entities.flatMap((e): [string, number][] => {
    const { controller } = (e.components ?? {}) as { readonly controller?: unknown };
    return controller === undefined ? [] : [[e.id, controllerPlayerOf(controller)]];
  }),
);

/** The placed characters and whose each is: the start set's, then those that arrived with later scenes, in load order (the runtime's order). */
function controllersOf(snapshot: RuntimeSnapshot, rt: Pick<Runtime, 'sceneSet'>): ReadonlyMap<string, number> {
  return new Map([snapshot.scene.entities, ...(rt.sceneSet?.().batches.map((b) => b.entities) ?? [])].flatMap((entities) => controllersIn(entities as RuntimeSnapshot['scene']['entities'])));
}

/** The placed characters, as the interface takes an object it names. */
export interface PlacedCharacters {
  /** The players' characters, whether their player is in the game or not. */
  readonly players: ReadonlySet<string>;
  /** Those of them that are not in the game, as their player is not. */
  readonly away: ReadonlySet<string>;
}

/** The placed characters now (the same record until the scenes or the players change). One that stays in the game without a player is nobody's then. */
export function placedCharacters(snapshot: RuntimeSnapshot, rt: Pick<Runtime, 'sceneSet' | 'players'>): () => PlacedCharacters {
  const stay = snapshot.players?.unplayed === 'stay';
  let seen: { readonly set: unknown; readonly view: unknown; readonly now: PlacedCharacters } | null = null;
  return () => {
    const [set, view] = [rt.sceneSet?.(), rt.players?.view()];
    if (seen === null || seen.set !== set || seen.view !== view) {
      const all = [...controllersOf(snapshot, rt)];
      const away = new Set(all.filter(([id, player]) => view?.some((p) => p.slot === player || p.entityId === id) !== true).map(([id]) => id));
      const players = new Set(all.map(([id]) => id).filter((id) => !stay || !away.has(id)));
      seen = { set, view, now: { players, away: stay ? new Set() : away } };
    }
    return seen.now;
  };
}

/** Where the players are: the first player controller's object, every one's when there are several, and (in a project with player settings) who plays, with the object they drive. */
export function playersObservation(snapshot: RuntimeSnapshot, rt: Runtime): Pick<GameHostObservation, 'player' | 'players' | 'playing'> {
  const controllers = [...controllersOf(snapshot, rt).keys()];
  const view = snapshot.players !== undefined ? rt.players?.view() : undefined;
  if (controllers.length === 0 && view === undefined) return {};
  const drawn = rt.getInterpolatedState();
  const at = new Map((drawn.ok ? drawn.state.transforms : []).map((t) => [t.id, { x: t.position[0], y: t.position[1], z: t.position[2] }]));
  const placed = controllers.flatMap((id) => {
    const position = at.get(id);
    return position !== undefined ? [{ id, ...position }] : [];
  });
  const first = at.get(controllers[0] ?? '');
  return {
    ...(first !== undefined ? { player: first } : {}),
    ...(controllers.length > 1 ? { players: placed } : {}),
    ...(view !== undefined ? { playing: view.map((p) => ({ ...p, ...(p.entityId !== null ? at.get(p.entityId) : undefined) })) } : {}),
  };
}

/** The players as the page reaches them while the simulation runs in its worker: everybody as of its last frame, and what joins and leaves goes there. */
export function remotePlayers(mirror: Pick<FrameMirror, 'players' | 'here' | 'views'>, send: (command: SimCommand) => void, gone: () => boolean): PlayersControl {
  const post = (command: SimCommand, problem: string | null): string | null => {
    if (problem === null && !gone()) send(command);
    return problem ?? (gone() ? 'the game has ended' : null);
  };
  return {
    view: () => mirror.players,
    here: () => mirror.here,
    views: () => mirror.views.seats,
    queue: (raw) => {
      const checked = validateRosterEntry(raw);
      return checked.ok ? post({ op: 'playerEntry', entry: checked.entry }, null) : `roster entry: ${checked.message}`;
    },
    join: (name) => post({ op: 'playerJoin', ...(name !== undefined ? { name } : {}) }, name !== undefined ? playerNameProblem(name) : null),
    // (What the worker asks its own runtime: its digest, its tests' restarts and its recordings.)
    digestText: () => null,
    asAtStart: () => [],
    asNow: () => null,
  };
}
