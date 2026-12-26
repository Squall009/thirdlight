/**
 * The server's side of a running online game: which machine each player is
 * at, the character each of them decides, and what everybody is told of the
 * players and the scenes. The server's own simulation is the game; nobody
 * plays at it.
 */
import { yawOf } from '../character-moves';
import { READY_WAIT } from '../scene-control';
import { EVENT, type OnlineGame } from './game';
import { InputsHeard } from './inputs';
import type { OnlinePlayer } from './messages';
import type { PlayerNews, ScenesNews } from './news';
import type { OnlineObjects } from './objects';
import { SERVER, type Replica } from './replica';
import { ServerSession, type ServerRules, type SessionPort } from './session';

export class OnlineServed {
  readonly session: ServerSession;
  /** What the players press. */
  readonly inputs = new InputsHeard();
  /** The machine of each player, and the object each was given. */
  private readonly machines = new Map<number, number>();
  private everyone: ReadonlySet<number> = new Set();
  private readonly given = new Map<number, string>();

  constructor(
    port: SessionPort,
    build: string,
    readonly rules: ServerRules,
    private readonly game: OnlineGame,
    private readonly objects: OnlineObjects,
    private readonly table: Replica,
    log: (text: string) => void,
  ) {
    this.session = new ServerSession(port, {
      build,
      hz: game.sim.hz,
      scenes: () => this.scenesNow(),
      arrive: (players) => this.arrive(players),
      depart: (players) => this.depart(players),
      log,
    }, rules, table);
  }

  private arrive(players: readonly OnlinePlayer[]): void {
    for (const p of players) this.machines.set(p.slot, p.machine);
    this.everyone = new Set(this.machines.values());
    this.game.players.deliver(players.map((p) => ({ op: 'join', slot: p.slot, id: p.id, name: p.name, local: false })));
  }

  private depart(players: readonly OnlinePlayer[]): void {
    for (const p of players) {
      this.machines.delete(p.slot);
      this.given.delete(p.slot);
      this.inputs.gone(p.slot);
      this.game.dialogue.left(p.machine);
    }
    this.everyone = new Set(this.machines.values());
    this.game.players.deliver(players.map((p) => ({ op: 'leave', slot: p.slot })));
  }

  /** The machines somebody plays at. */
  get playing(): ReadonlySet<number> {
    return this.everyone;
  }

  /** What a player's machine says a player of its own does: they press something, click something, come to something in a conversation. */
  heard(kind: number, value: unknown, from: number): void {
    const theirs = (slot: number): boolean => this.machines.get(slot) === from;
    if (kind === EVENT.input) return this.inputs.heard(value, theirs);
    if (kind === EVENT.click) {
      const c = InputsHeard.click(value, theirs);
      if (c !== null) this.game.ui.hear(c.event, c.slot);
      return;
    }
    const v = value as readonly unknown[] | null;
    if (Array.isArray(v) && typeof v[0] === 'number' && theirs(v[0])) this.game.dialogue.hear(from, v[0], v[1]);
  }

  /** The run started over: everybody gets their character again. */
  restarted(): void {
    this.given.clear();
    this.inputs.clear();
    this.session.restarted();
  }

  /** The machine a player is at (undefined: nobody has that number). */
  machineOf(slot: number): number | undefined {
    return this.machines.get(slot);
  }

  /** Every player's machine decides the character they play, from the moment they have it. */
  assign(): void {
    const { table } = this;
    const { players, chars } = this.game;
    for (const { slot, entityId } of players.view()) {
      const machine = this.machines.get(slot);
      if (machine === undefined) continue;
      const root = entityId !== null && this.objects.playable.has(entityId) ? entityId : undefined;
      const had = this.given.get(slot);
      // What they played before is the server's again.
      if (had !== undefined && had !== root && table.ownerOf(had) === machine) table.give(had, SERVER);
      if (root === undefined) {
        this.given.delete(slot);
        continue;
      }
      this.given.set(slot, root);
      if (table.ownerOf(root) === machine) continue;
      // Where it was just put is where they get it.
      chars.placement.of(root)?.respawn3DNow();
      table.give(root, machine);
    }
  }

  /** A character a player's machine decides is put somewhere: that machine does it, or gets it there while it is still on its way in. */
  place(id: string, position: readonly [number, number, number], yaw?: number): void {
    const { table, game } = this;
    const machine = table.ownerOf(id);
    const t = game.sim.curr.get(id);
    if (machine === null || t === undefined) return;
    const way = yaw ?? yawOf(t.rotation);
    if (this.session.plays(machine)) return table.tell(EVENT.place, { o: table.refOf(id), p: [...position], y: way }, machine);
    for (let i = 0; i < 3; i += 1) t.position[i] = position[i]!;
    const turn: readonly number[] = [0, Math.sin(way / 2), 0, Math.cos(way / 2)];
    for (let i = 0; i < 4; i += 1) t.rotation[i] = turn[i]!;
    table.give(id, SERVER);
    table.give(id, machine);
  }

  /** A player asks for another scene, or for a new run. */
  asked(value: unknown): void {
    const { scenes } = this.game;
    const v = value as { op?: unknown; sceneId?: unknown; index?: unknown } | null;
    if (v?.op === 'restart') return this.game.restart();
    if (v?.op === 'listed') return typeof v.index === 'number' ? scenes.requestListed(v.index) : undefined;
    if (v?.op !== 'load' && v?.op !== 'unload' && v?.op !== 'reload') return;
    if (scenes.opProblem(v.op, v.sceneId) !== null) return;
    scenes.enqueue(v.op === 'load' ? { op: v.op, sceneId: v.sceneId as string, transition: READY_WAIT } : { op: v.op, sceneId: v.sceneId as string });
  }

  // ---- What everybody is told -------------------------------------------------------

  playersNow(): PlayerNews[] {
    return this.game.players.view().map((p) => ({ slot: p.slot, id: p.id, name: p.name, machine: this.machines.get(p.slot) ?? SERVER, ref: p.entityId === null ? 0 : this.table.refOf(p.entityId) }));
  }

  scenesNow(): ScenesNews {
    const { scenes, environment, chars, kept } = this.game;
    const { numbers, times } = this.objects;
    const n = (id: string): number => numbers.of(id);
    const active = environment.activeScene();
    return {
      in: scenes.rows === null ? [{ s: 0, n: 1 }] : scenes.heading().map((h) => ({
        s: n(h.sceneId),
        n: (times.get(n(h.sceneId)) ?? 0) + (h.coming ? 1 : 0),
        ...(h.at !== undefined ? { at: h.at } : {}),
        ...(h.transition !== undefined ? { t: { f: h.transition.fade, c: h.transition.color } } : {}),
      })),
      kept: kept.orphanList().map((e) => this.objects.keptRef(this.table, e.id)).filter((ref) => ref >= 0),
      active: active === null ? -1 : n(active),
      listed: scenes.listedIndex(),
      spawn: chars.activeSpawn ?? '',
    };
  }
}
