/**
 * A game played online by real games in one process: a server with nobody at
 * it and players' machines, each the whole headless game of the same build,
 * with sockets made of an array and a clock the test moves. Every machine has
 * a clock of its own, and everything takes its time to arrive.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import type { HeadlessGame } from '@thirdlight/game-host';
import { openGameFolder, runGame } from '@thirdlight/game-server';
import type { ActionFrame, NetEventRecord, PlayerInput, ServerRules, SessionPort, UiEventRecord } from '@thirdlight/runtime';

import { writeBuild, writeGameFolder, type GameFolderSource } from '../../support/game-folder';

export type Any = any;
export const DT = 1 / 120;
export const T = (position: number[], rotation: number[] = [0, 0, 0, 1]): Any => ({ position, rotation, scale: [1, 1, 1] });
/** The capsule origin's height standing on y = 0. */
export const STAND_Y = 0.91;
export const box = (id: string, c: number[], h: number[], more: Any = {}): Any => ({ id, components: { transform: T(c), collider: { shape: { type: 'box', hx: h[0], hy: h[1], hz: h[2] } }, ...more } });
/** A stick held (x across, y ahead). */
export const stick = (x: number, y = 0): Any => ({ v: x, x, y, p: 'none' });

/** The character of a player without a placed one. */
export const FRIEND = { prefabId: 'friend', displayName: 'Friend', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'root', components: { transform: T([0, 0, 0]), controller: {} } }] };

export const script = (step: string, phase = 'intent'): { text: string } => ({ text: `export default { instantiate() { return {}; }, step(state, ctx) { if (ctx.phase !== '${phase}') return; ${step} } };\n` });

/** What is on its way from one machine to another. */
interface Parcel {
  readonly at: number;
  readonly order: number;
  readonly to: Socket;
  readonly event: Omit<NetEventRecord, 't'>;
}

/** The way between the machines: everything arrives `latency` ms later, in order on each connection. */
export class Wire {
  /** The real time (ms). */
  now = 0;
  private readonly parcels: Parcel[] = [];
  private order = 0;
  private sockets = 0;
  server: Socket | null = null;
  /** Bytes sent by the server and by everybody else. */
  readonly sent = { server: 0, players: 0 };

  constructor(public latency: number) {}

  /** A machine's sockets; its clock is `ahead` of the real time. */
  socket(ahead: number): Socket {
    return new Socket(this, ahead, (this.sockets += 1));
  }

  post(to: Socket, event: Omit<NetEventRecord, 't'>): void {
    this.parcels.push({ at: this.now + this.latency, order: (this.order += 1), to, event });
  }

  /** Time passes; what was to arrive by now does. */
  pass(ms: number): void {
    this.now += ms;
    const due = this.parcels.filter((p) => p.at <= this.now).sort((a, b) => a.at - b.at || a.order - b.order);
    for (const p of due) this.parcels.splice(this.parcels.indexOf(p), 1);
    for (const p of due) p.to.arrive(p.event);
  }
}

export class Socket implements SessionPort {
  private sink: (event: NetEventRecord) => void = () => undefined;
  /** A player's one: the server's number for each of its connections. A server's: whose each is, and that machine's number for it. */
  readonly peers = new Map<number, { readonly socket: Socket; readonly conn: number }>();
  private taken = 0;
  cut = false;

  constructor(private readonly wire: Wire, private readonly ahead: number, readonly id: number) {}

  bind(sink: (event: NetEventRecord) => void): void {
    this.sink = sink;
  }

  now(): number {
    return this.wire.now + this.ahead;
  }

  arrive(event: Omit<NetEventRecord, 't'>): void {
    if (event.k === 'close') this.peers.delete(event.c);
    this.sink({ ...event, t: this.now() } as NetEventRecord);
  }

  open(conn: number, _address: string): void {
    const server = this.wire.server;
    if (server === null || server.cut || this.cut) return this.wire.post(this, { c: conn, k: 'close', reason: 'refused' } as Any);
    server.taken += 1;
    this.peers.set(conn, { socket: server, conn: server.taken });
    server.peers.set(server.taken, { socket: this, conn });
    this.wire.post(server, { c: server.taken, k: 'open' } as Any);
    this.wire.post(this, { c: conn, k: 'open' } as Any);
  }

  send(conn: number, bytes: Uint8Array): void {
    const peer = this.peers.get(conn);
    if (peer === undefined) return;
    this.wire.sent[this === this.wire.server ? 'server' : 'players'] += bytes.byteLength;
    this.wire.post(peer.socket, { c: peer.conn, k: 'message', d: bytes.slice() } as Any);
  }

  close(conn: number, _code?: number, reason?: string): void {
    const peer = this.peers.get(conn);
    if (peer === undefined) return;
    this.peers.delete(conn);
    this.wire.post(peer.socket, { c: peer.conn, k: 'close', ...(reason !== undefined ? { reason } : {}) } as Any);
  }

  /** The line is dead: both ends hear of it. */
  drop(): void {
    for (const [conn, peer] of [...this.peers]) {
      this.peers.delete(conn);
      this.wire.post(peer.socket, { c: peer.conn, k: 'close', reason: 'gone' } as Any);
      this.wire.post(this, { c: conn, k: 'close', reason: 'gone' } as Any);
    }
  }

  buffered(): number {
    return 0;
  }
}

/** One machine of the game. */
export class Machine {
  /** What is held on its first player's controls. */
  hold: Record<string, Any> = {};
  /** The other players' at this machine, by slot. */
  others: Record<string, Record<string, Any>> = {};
  /** What somebody here just did in a document (it goes with the next frame). */
  did: UiEventRecord[] = [];
  /** The frames it ran on. */
  readonly frames: ActionFrame[] = [];
  readonly problems: string[] = [];
  readonly lines: string[] = [];
  game!: HeadlessGame;

  /** `since`: the time it was made at, and the frames everybody had run by then; `options`: what it was made with. */
  constructor(readonly socket: Socket, readonly since: { readonly seconds: number; readonly frames: number }, readonly options: Any) {}

  get rt(): Any {
    return this.game.runtime;
  }

  get state(): string {
    return this.rt.online.view().state;
  }

  /** Where an object is drawn now (null: it is not here). */
  at(id: string): number[] | null {
    const p = [0, 0, 0];
    return this.rt.readInterpolated(id, p, [0, 0, 0, 1], [1, 1, 1]) === true ? p : null;
  }

  /** The object a player drives here (null: none). */
  character(slot: number): string | null {
    return this.rt.players.view().find((p: Any) => p.slot === slot)?.entityId ?? null;
  }

  /** What went wrong here. */
  errors(): Any[] {
    return this.rt.getDiagnostics().diagnostics.errors.filter((e: Any) => e.code !== 'behavior_log');
  }
}

const RULES: ServerRules = { name: 'Test server', message: 'Hello', password: '', maxPlayers: 8, options: {}, sendHz: 30 };

/** Machines of one build and the time they share. */
export class Party {
  readonly wire: Wire;
  readonly machines: Machine[] = [];
  private readonly dir: string;
  private seconds = 1;
  private steps = 0;

  private constructor(latency: number) {
    this.wire = new Wire(latency);
    this.dir = mkdtempSync(join(testTempBase(), 'tl-online-'));
  }

  static async of(source: GameFolderSource, latency = 40): Promise<Party> {
    const party = new Party(latency);
    await writeGameFolder(party.dir, source);
    return party;
  }

  /** The same with a build of a whole project (its content closure). */
  static ofBuild(closure: Any, latency = 40): Party {
    const party = new Party(latency);
    writeBuild(party.dir, closure);
    return party;
  }

  private async machine(ahead: number, o: Any, recorded?: readonly ActionFrame[]): Promise<Machine> {
    const m = new Machine(this.wire.socket(ahead), { seconds: this.seconds, frames: this.steps }, o);
    const { createRecordedActionSource } = await import('@thirdlight/runtime');
    const live = {
      sample: (stepIndex: number): ActionFrame => {
        const players: Record<string, PlayerInput> = Object.fromEntries(Object.entries(m.others).map(([slot, actions]) => [slot, { actions }]));
        const { did } = m;
        m.did = [];
        return { stepIndex, actions: { ...m.hold }, ...(Object.keys(players).length > 0 ? { players } : {}), ...(did.length > 0 ? { ui: did } : {}) } as ActionFrame;
      },
      record: (frame: ActionFrame) => void m.frames.push(frame),
    };
    m.game = await runGame(await openGameFolder(this.dir), { actions: recorded !== undefined ? createRecordedActionSource(recorded) : live, onProblem: (code, message) => void m.problems.push(`${code}: ${message}`), ...o, online: { port: m.socket, log: (text: string) => void m.lines.push(text), ...o.online } });
    if (recorded === undefined) this.machines.push(m);
    return m;
  }

  /** The server: nobody plays at it (`more`: how its game is started). */
  async serve(rules: Partial<ServerRules> = {}, more: Any = {}): Promise<Machine> {
    const m = await this.machine(50_000, { ...more, roster: [], online: { server: { ...RULES, ...rules } } });
    this.wire.server = m.socket;
    return m;
  }

  /** A player's machine, on its own until it joins; it was switched on long before. */
  player(playerId: string, more: Any = {}): Promise<Machine> {
    return this.machine(61_000 * this.machines.length, { ...more, online: { playerId, ...more.online } });
  }

  /** What a machine ran on, played again with no connection up to where it is now. */
  async replay(m: Machine): Promise<Machine> {
    const again = await this.machine(0, m.options, m.frames.map((f) => ({ ...f })));
    let { seconds } = m.since;
    for (let i = 0; i < this.steps - m.since.frames; i += 1) {
      again.game.frame((seconds += DT));
      if (i % 10 === 0) await new Promise((r) => setImmediate(r));
    }
    return again;
  }

  /** Every machine runs for this long (seconds of game time); scenes are read in between. */
  async run(seconds: number, each?: (step: number) => void): Promise<void> {
    for (let i = 0; i < Math.round(seconds / DT); i += 1) {
      this.seconds += DT;
      this.steps += 1;
      this.wire.pass(1000 * DT);
      for (const m of [...this.machines]) if (!m.game.frame(this.seconds)) await this.over(m);
      each?.(this.steps);
      if (i % 10 === 0) await new Promise((r) => setImmediate(r));
    }
  }

  /** A game that was quit is closed, as its host does it; any other end is a mistake. */
  private async over(m: Machine): Promise<void> {
    if (m.game.ended !== 'quit') throw new Error(`a machine stopped: ${JSON.stringify(m.errors()).slice(0, 2000)}`);
    this.machines.splice(this.machines.indexOf(m), 1);
    await m.game.dispose();
  }

  /** Run until something is so (at most `seconds`). */
  async until(what: string, is: () => boolean, seconds = 10): Promise<void> {
    for (let t = 0; t < seconds; t += 0.1) {
      if (is()) return;
      await this.run(0.1);
      await new Promise((r) => setTimeout(r, 1));
    }
    throw new Error(`it never happened: ${what} (${this.machines.map((m) => `${m.state}: ${JSON.stringify(m.rt.online.view())} ${m.problems.join(' | ')} ${m.lines.join(' | ')}`).join('\n')})`);
  }

  /** Players join the server and are in. */
  async gather(...players: Machine[]): Promise<void> {
    for (const p of players) if (p.rt.online.join({ address: 'here' }) !== null) throw new Error('it could not join');
    await this.until('everybody is in', () => players.every((p) => p.state === 'in' && p.rt.players.view().some((x: Any) => x.local && x.entityId !== null)));
  }

  async end(): Promise<void> {
    for (const m of this.machines) await m.game.dispose();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
