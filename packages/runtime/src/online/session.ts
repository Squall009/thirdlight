/**
 * An online game's connections: who comes in, who leaves, whose clock is
 * right, and the news of the objects (`Replica`) going back and forth.
 *
 * The server's side (`ServerSession`) lets machines in, gives each a number
 * and its players their slots, waits until a machine has the run's scenes
 * loaded, then tells it everything and brings its players in. A player's side
 * (`PlayerSession`) introduces itself, starts the server's run, keeps an
 * estimate of the server's clock and tries again when the connection is lost.
 *
 * Both only see what the input frame of a step brings (`NetEventRecord`) and
 * the frame's local time, and only ask things of the port, so a recording
 * plays an online game again without a connection.
 */
import type { NetEventRecord } from '../net';
import { NetClocks } from '../net-clock';
import { LedClock } from './clock';
import { cleanName, encodeMessage, HELLO_MAX_BYTES, MSG, ONLINE_PROTOCOL, publicId, readHello, readPing, readReady, readRefusal, readSay, readTimes, readWelcome, SAY_MAX, type Hello, type OnlinePlayer, type Ping, type Ready, type Refusal, type RefusalCode, type Welcome } from './messages';
import { MACHINES_MAX } from './numbers';
import { EVENTS_WAITING_MAX, SERVER, type Replica, type Told } from './replica';
import { WireError, WireReader, WireWriter } from './wire';

/** The sockets of an online game: the host (a page's worker, the server program) carries them. */
export interface SessionPort {
  /** Where what the sockets report goes (bound once, at the start). */
  bind(sink: (event: NetEventRecord) => void): void;
  /** Connect to a server (a player's machine; the number is the runtime's). */
  open(connection: number, address: string): void;
  send(connection: number, bytes: Uint8Array): void;
  close(connection: number, code?: number, reason?: string): void;
  /** Bytes that wait to leave on a connection. */
  buffered(connection: number): number;
  /** The clock the events are stamped with (ms). */
  now(): number;
  dispose?(): void;
}

/** The close code of a connection that was not even tried: its reason is a sentence for the player. */
export const SESSION_NOT_TRIED = 4000;

/** How a server runs its game (its configuration). */
export interface ServerRules {
  readonly name: string;
  readonly message: string;
  /** '' for none. */
  readonly password: string;
  readonly maxPlayers: number;
  readonly options: Readonly<Record<string, unknown>>;
  /** Times a second news goes out. */
  readonly sendHz: number;
}

/** What the server's side reaches of its game. */
export interface ServerHost {
  readonly build: string;
  /** Fixed steps a second. */
  readonly hz: number;
  /** The scenes a machine loads before it takes part (plain data). */
  scenes(): unknown;
  /** These players' machine has the scenes loaded: they come in. (A new run keeps who is in: it is said once.) */
  arrive(players: readonly OnlinePlayer[]): void;
  /** They are gone (`why`: a line for the server's log). */
  depart(players: readonly OnlinePlayer[], why: string): void;
  log(text: string): void;
}

/** A connection that says nothing of itself is closed after this (ms). */
const HELLO_WAIT_MS = 10_000;
/** A connection not heard for this long is dead (ms): a page in the background still speaks once a second. */
const SILENCE_MS = 20_000;
/** A machine that took no news for this long is too slow to play (ms). */
const STUCK_MS = 20_000;
/** With this much waiting to leave (bytes) a machine is told nothing more until it drained: it gets the newest then. */
const BUFFERED_MAX_BYTES = 128 * 1024;
/** News goes out in messages of about this size at most (bytes). */
const MESSAGE_BYTES = 256 * 1024;

/** The news for a machine as messages: the run, then sections. */
function newsMessages(run: number, sections: readonly Uint8Array[]): Uint8Array[] {
  const out: Uint8Array[] = [];
  let w: WireWriter | null = null;
  for (const s of sections) {
    if (w !== null && w.length + s.byteLength > MESSAGE_BYTES) {
      out.push(w.take());
      w = null;
    }
    if (w === null) {
      w = new WireWriter(s.byteLength + 16);
      w.u8(MSG.news);
      w.uint(run);
    }
    w.raw(s);
  }
  if (w !== null) out.push(w.take());
  return out;
}

/** Every how many steps news goes out. */
const stepsBetweenNews = (hz: number, sendHz: number): number => Math.max(1, Math.round(hz / sendHz));

interface Peer {
  readonly conn: number;
  /** 'new': said nothing yet; 'loading': let in, its machine loads the run's scenes; 'in': it plays. */
  state: 'new' | 'loading' | 'in';
  machine: number;
  id: string;
  players: readonly OnlinePlayer[];
  /** Its players came into the game (they stay in it while their machine loads a new run). */
  arrived: boolean;
  told: Told;
  /** The scenes it has loaded: which time each was. */
  scenes: Map<number, number>;
  readonly openedAt: number;
  heardAt: number;
  /** The way to it and back as it measured it (ms; null: not yet). */
  ping: number | null;
  /** Since when it takes no news (ms; null: it does). */
  stuckAt: number | null;
}

/** A player's place on the server, for whoever runs it. */
export interface OnlineSeat {
  readonly slot: number;
  readonly name: string;
  /** The connection of their machine. */
  readonly connection: number;
  /** ms (null: not measured yet). */
  readonly ping: number | null;
  /** They are in the game (false: still on their way in). */
  readonly playing: boolean;
}

export class ServerSession {
  private readonly peers = new Map<number, Peer>();
  /** The players in the game, by slot. */
  private readonly roster = new Map<number, OnlinePlayer>();
  private readonly banned = new Set<string>();
  /** The slots a player had when their machine left: they get them back. */
  private readonly hadSlots = new Map<string, readonly number[]>();
  private readonly clock = new LedClock();
  private readonly every: number;
  private run = 1;
  private lastMachine = 0;
  private local = 0;
  private steps = 0;

  constructor(private readonly port: SessionPort, private readonly host: ServerHost, private readonly rules: ServerRules, readonly replica: Replica) {
    this.every = stepsBetweenNews(host.hz, rules.sendHz);
  }

  /** The game's time (ms). */
  get now(): number {
    return this.clock.now ?? 0;
  }

  /** The players in the game, by slot. */
  get players(): readonly OnlinePlayer[] {
    return [...this.roster.values()].sort((a, b) => a.slot - b.slot);
  }

  /** Whether a machine has the run and plays in it (false: it is still on its way in). */
  plays(machine: number): boolean {
    for (const p of this.peers.values()) if (p.machine === machine) return p.state === 'in';
    return false;
  }

  /** Whether a machine's line takes more news now (undefined: it is not in the game). */
  room(machine: number): boolean | undefined {
    for (const p of this.peers.values()) if (p.machine === machine && p.state === 'in') return this.port.buffered(p.conn) <= BUFFERED_MAX_BYTES;
    return undefined;
  }

  /** Nobody is here, and nobody is on their way in. */
  get empty(): boolean {
    return this.peers.size === 0;
  }

  /** The players' places, by their numbers. */
  get seats(): readonly OnlineSeat[] {
    return [...this.peers.values()].flatMap((p) => p.players.map((x) => ({ slot: x.slot, name: x.name, connection: p.conn, ping: p.ping, playing: p.state === 'in' }))).sort((a, b) => a.slot - b.slot);
  }

  /** Machines let in (they may still be loading). */
  get machines(): number {
    let n = 0;
    for (const p of this.peers.values()) if (p.state !== 'new') n += 1;
    return n;
  }

  // ---- A step ----------------------------------------------------------------

  /** A step begins: what the connections brought, at the local time `local`, `dt` ms after the last. */
  receive(events: readonly NetEventRecord[] | undefined, local: number, dt: number): void {
    this.steps += 1;
    this.local = local;
    const now = this.clock.step(dt, local)!;
    for (const e of events ?? []) this.heard(e, now);
    this.replica.step(dt, now);
    for (const p of [...this.peers.values()]) {
      if (p.state === 'new' && local - p.openedAt > HELLO_WAIT_MS) this.drop(p, 'invalid', 'it did not say who it is');
      else if (local - p.heardAt > SILENCE_MS) this.drop(p, 'closed', 'nothing was heard of it any more');
    }
  }

  /** The step's end: the news of the objects goes to whoever can take it. */
  send(): void {
    if (this.steps % this.every === 0) this.replica.capture(this.now);
    const told = new Map<number, Told>();
    for (const p of [...this.peers.values()]) {
      if (p.state !== 'in') continue;
      told.set(p.machine, p.told);
      if (this.port.buffered(p.conn) > BUFFERED_MAX_BYTES) {
        p.stuckAt ??= this.local;
        if (this.local - p.stuckAt > STUCK_MS || this.replica.waiting > EVENTS_WAITING_MAX) this.drop(p, 'slow', 'its connection is too slow');
        continue;
      }
      p.stuckAt = null;
      for (const m of newsMessages(this.run, this.replica.news(p.machine, p.told))) this.port.send(p.conn, m);
    }
    this.replica.tidy(told);
  }

  // ---- Coming in -------------------------------------------------------------

  private heard(e: NetEventRecord, now: number): void {
    if (e.k === 'open') {
      this.peers.set(e.c, { conn: e.c, state: 'new', machine: -1, id: '', players: [], arrived: false, told: new Map(), scenes: new Map(), openedAt: e.t, heardAt: e.t, ping: null, stuckAt: null });
      return;
    }
    const p = this.peers.get(e.c);
    if (p === undefined) return;
    if (e.k === 'close') return this.gone(p, e.reason === undefined || e.reason === '' ? 'the connection closed' : e.reason);
    if (e.k !== 'message' || e.d === undefined) return;
    p.heardAt = e.t;
    try {
      this.message(p, e.d, e.t, now);
    } catch (err) {
      if (!(err instanceof WireError)) throw err;
      this.drop(p, 'invalid', `it sent something that is no message: ${err.message}`);
    }
  }

  private message(p: Peer, bytes: Uint8Array, at: number, now: number): void {
    const r = new WireReader(bytes);
    const kind = r.u8();
    if (p.state === 'new') {
      if (kind !== MSG.hello || bytes.byteLength > HELLO_MAX_BYTES) throw new WireError('it has to say who it is first');
      return this.hello(p, readHello(r), at);
    }
    if (kind === MSG.news) {
      if (r.uint() === this.run && p.state === 'in') this.replica.read(r, p.machine, now);
    } else if (kind === MSG.ping) {
      const asked = readPing(r);
      p.ping = asked.rtt;
      this.port.send(p.conn, encodeMessage(MSG.pong, { at: asked.at, came: at, left: this.local }));
    }
    else if (kind === MSG.ready) this.ready(p, readReady(r));
    else if (kind === MSG.bye) {
      this.port.close(p.conn, 1000, 'left');
      this.gone(p, 'left');
    } else throw new WireError(`unknown message ${kind}`);
  }

  private hello(p: Peer, h: Hello, at: number): void {
    const refuse = (code: RefusalCode, message: string): void => this.drop(p, code, message, h.names.join(', '));
    if (h.protocol !== ONLINE_PROTOCOL) return refuse('protocol', 'This server and your game speak a different version of online play.');
    if (h.build !== this.host.build) return refuse('build', 'This server runs another version of the game.');
    if (this.banned.has(h.id)) return refuse('banned', 'You cannot play on this server.');
    if (this.rules.password !== '' && h.password !== this.rules.password) return refuse('password', h.password === '' ? 'This server asks for a password.' : 'That is not the password.');
    // The same player again: the connection before is dead, or they moved to this one.
    for (const other of [...this.peers.values()]) if (other !== p && other.id === h.id) this.drop(other, 'elsewhere', 'the same player joined again');
    const slots = this.slotsFor(h.id, h.names.length);
    const machine = this.machineNumber();
    if (slots === null || machine === null) return refuse('full', 'This server is full.');
    p.state = 'loading';
    p.machine = machine;
    p.id = h.id;
    const id = publicId(h.id);
    p.players = h.names.map((name, i) => Object.freeze({ slot: slots[i]!, name: this.freeName(name === '' ? `Player ${slots[i]!}` : name), id: i === 0 ? id : `${id}.${i + 1}`, machine }));
    const welcome: Welcome = {
      machine,
      players: [...this.players, ...p.players],
      name: this.rules.name,
      message: this.rules.message,
      options: this.rules.options,
      sendHz: this.rules.sendHz,
      run: this.run,
      scenes: this.host.scenes(),
      serial: this.replica.serialAfter(machine),
      at: h.at,
      came: at,
      left: this.local,
    };
    this.port.send(p.conn, encodeMessage(MSG.welcome, welcome));
  }

  /** The lowest free slots, or the ones a returning player had; null: not enough room. */
  private slotsFor(id: string, count: number): number[] | null {
    const taken = new Set<number>();
    for (const p of this.peers.values()) for (const x of p.players) taken.add(x.slot);
    if (taken.size + count > this.rules.maxPlayers) return null;
    const had = this.hadSlots.get(id);
    if (had !== undefined && had.length === count && had.every((s) => !taken.has(s))) return [...had];
    const out: number[] = [];
    for (let s = 1; out.length < count; s += 1) if (!taken.has(s)) out.push(s);
    return out;
  }

  /** A machine's number, the one used longest ago (null: none is free). */
  private machineNumber(): number | null {
    const taken = new Set([...this.peers.values()].map((p) => p.machine));
    for (let i = 0; i < MACHINES_MAX - 1; i += 1) {
      const n = ((this.lastMachine + i) % (MACHINES_MAX - 1)) + 1;
      if (taken.has(n)) continue;
      this.lastMachine = n;
      return n;
    }
    return null;
  }

  private freeName(name: string): string {
    const taken = new Set<string>();
    for (const p of this.peers.values()) for (const x of p.players) taken.add(x.name.toLowerCase());
    let out = name;
    for (let n = 2; taken.has(out.toLowerCase()); n += 1) out = `${cleanName(name).slice(0, 27)} (${n})`;
    return out;
  }

  private ready(p: Peer, r: Ready): void {
    // Of a run that is over: the machine starts the next one already.
    if (r.run !== this.run) return;
    const fresh = new Set<number>();
    const had = p.scenes;
    p.scenes = new Map(r.scenes);
    for (const [scene, time] of p.scenes) if (had.get(scene) !== time) fresh.add(scene);
    if (p.state === 'in') {
      if (fresh.size > 0) for (const m of newsMessages(this.run, this.replica.scenes(p.machine, fresh))) this.port.send(p.conn, m);
      return;
    }
    p.state = 'in';
    p.told = new Map();
    if (p.arrived) return;
    p.arrived = true;
    for (const x of p.players) this.roster.set(x.slot, x);
    this.host.log(`${namesOf(p)} joined`);
    this.host.arrive(p.players);
  }

  // ---- Leaving ---------------------------------------------------------------

  private drop(p: Peer, code: RefusalCode, message: string, names = namesOf(p)): void {
    // What went wrong with its connection is for the log; why it may not play is for the player.
    const said: Refusal = { code, message };
    this.port.send(p.conn, encodeMessage(p.state === 'new' ? MSG.refused : MSG.bye, said));
    this.port.close(p.conn, 1000, code);
    if (p.state === 'new' && names !== '') this.host.log(`${names} was not let in: ${message}`);
    this.gone(p, message);
  }

  private gone(p: Peer, why: string): void {
    if (this.peers.get(p.conn) !== p) return;
    this.peers.delete(p.conn);
    if (p.state === 'new') return;
    this.hadSlots.set(p.id, p.players.map((x) => x.slot));
    p.state = 'new';
    // Its objects first: the game decides what becomes of them once they are its own.
    this.replica.leave(p.machine);
    if (!p.arrived) return;
    for (const x of p.players) this.roster.delete(x.slot);
    this.host.log(`${namesOf(p)} left (${why})`);
    this.host.depart(p.players, why);
  }

  /** Remove a player's machine from the game (by slot); `ban`: it cannot come back while the server runs. */
  kick(slot: number, reason: string, ban = false): boolean {
    for (const p of this.peers.values()) {
      if (!p.players.some((x) => x.slot === slot)) continue;
      if (ban) this.banned.add(p.id);
      this.drop(p, ban ? 'banned' : 'kicked', reason === '' ? 'You were removed from the game.' : reason);
      return true;
    }
    return false;
  }

  /** Words for everybody, from whoever runs the server. */
  say(text: string): void {
    const message = encodeMessage(MSG.say, { text: text.slice(0, SAY_MAX) });
    for (const p of this.peers.values()) if (p.state !== 'new') this.port.send(p.conn, message);
  }

  /** The game started over: every machine starts the new run and says when it has it loaded. */
  restarted(): void {
    this.run += 1;
    for (const p of this.peers.values()) {
      if (p.state === 'new') continue;
      p.state = 'loading';
      p.scenes = new Map();
      this.port.send(p.conn, encodeMessage(MSG.run, { run: this.run, scenes: this.host.scenes() }));
    }
  }

  /** The server stops: everybody is told. */
  close(message: string): void {
    for (const p of [...this.peers.values()]) {
      this.port.send(p.conn, encodeMessage(MSG.bye, { code: 'closed', message }));
      this.port.close(p.conn, 1001, 'closed');
    }
    this.peers.clear();
  }
}

const namesOf = (p: Peer): string => p.players.map((x) => x.name).join(', ');

// ---- A player's machine --------------------------------------------------------

/** Who joins, and where. */
export interface JoinRequest {
  readonly address: string;
  readonly id: string;
  readonly names: readonly string[];
  readonly password: string;
}

/** 'connecting': no answer yet; 'loading': let in, the run is being loaded; 'in': playing; 'lost': the connection is gone and tried again; 'over': out. */
export type JoinState = 'connecting' | 'loading' | 'in' | 'lost' | 'over';

/** What a player's side reaches of its game. */
export interface PlayerHost {
  readonly build: string;
  readonly hz: number;
  /** Let in: this machine's run starts over as the server's. Returns the table its objects go into. */
  enter(welcome: Welcome): Replica;
  /** The server started a new run. */
  again(scenes: unknown): void;
  /** Out of the game for good. */
  out(why: Refusal): void;
}

/** How long a lost connection is tried again (ms), and the waits between the tries. */
const REJOIN_MS = 60_000;
const RETRY_MS: readonly number[] = [250, 1000, 2000, 4000];
/** No answer from an address in this time: nobody is there (ms). */
export const SESSION_CONNECT_MS = 10_000;
/** What the player reads then (`reason`: what the connection said, when it said something). */
export const nobodyAnswers = (reason = ''): string => (reason === '' ? 'No server answers there.' : `No server answers there (${reason}).`);
/** The first pings come quickly, so the clock is right by the time the game shows. */
const FIRST_PINGS = 8;
const FIRST_PING_MS = 100;
const PING_MS = 1000;
const SESSION = 'session';

export class PlayerSession {
  state: JoinState = 'connecting';
  /** Why it is out (state 'over'). */
  why: Refusal | null = null;
  welcome: Welcome | null = null;
  /** What the server said last, and how often it said something (null: nothing yet). */
  said: { readonly text: string; readonly number: number } | null = null;
  private replica: Replica | null = null;
  private told: Told = new Map();
  private readonly clocks = new NetClocks();
  private readonly clock = new LedClock();
  private conn = 0;
  private run = 0;
  private isReady = false;
  private every = 1;
  private steps = 0;
  private local = 0;
  private openedAt = 0;
  private heardAt = 0;
  private pinged = 0;
  private pingAt = 0;
  /** When the connection was lost, how often it was tried since and when it is tried next (ms). */
  private lostAt = 0;
  private tries = 0;
  private tryAt = 0;

  constructor(private readonly port: SessionPort, private readonly host: PlayerHost, private readonly who: JoinRequest, local: number, private readonly nextConnection: () => number) {
    this.local = local;
    this.connect();
  }

  /** The server's time now (ms; null: not known yet). */
  get now(): number | null {
    return this.clock.now;
  }

  /** The way to the server and back (ms; null: not measured yet). */
  get rtt(): number | null {
    return this.clocks.rtt(SESSION);
  }

  private connect(): void {
    this.conn = this.nextConnection();
    this.openedAt = this.local;
    this.port.open(this.conn, this.who.address);
  }

  receive(events: readonly NetEventRecord[] | undefined, local: number, dt: number): void {
    this.steps += 1;
    this.local = local;
    for (const e of events ?? []) {
      if (e.c !== this.conn || this.state === 'over') continue;
      if (e.k === 'open') this.port.send(this.conn, encodeMessage(MSG.hello, { protocol: ONLINE_PROTOCOL, build: this.host.build, id: this.who.id, names: this.who.names, password: this.who.password, at: local } satisfies Hello));
      else if (e.k === 'close') this.lost(e.reason ?? '', e.code);
      else if (e.k === 'message' && e.d !== undefined) {
        this.heardAt = local;
        try {
          this.message(e.d, e.t, dt);
        } catch (err) {
          if (!(err instanceof WireError)) throw err;
          this.port.close(this.conn, 1000, 'invalid');
          this.end({ code: 'invalid', message: `The server sent something that is no message: ${err.message}` });
        }
      }
    }
    const target = this.clocks.serverTime(SESSION, local);
    const now = this.clock.step(dt, target);
    if (this.replica !== null && now !== null) this.replica.step(dt, now);
    this.keepUp(local);
  }

  private keepUp(local: number): void {
    if (this.state === 'lost') {
      if (local - this.lostAt > REJOIN_MS) this.end({ code: 'closed', message: 'The connection to the server was lost.' });
      else if (this.tryAt > 0 && local >= this.tryAt) {
        this.tryAt = 0;
        this.connect();
      }
    }
    if (this.state === 'over') return;
    const opening = this.state === 'connecting' || (this.state === 'lost' && this.tryAt === 0);
    if (opening ? local - this.openedAt > SESSION_CONNECT_MS : this.state !== 'lost' && local - this.heardAt > SILENCE_MS) {
      this.port.close(this.conn, 1000, 'silent');
      this.lost('');
    }
    if ((this.state === 'loading' || this.state === 'in') && local >= this.pingAt) {
      this.port.send(this.conn, encodeMessage(MSG.ping, { at: local, rtt: this.rtt } satisfies Ping));
      this.pinged += 1;
      this.pingAt = local + (this.pinged < FIRST_PINGS ? FIRST_PING_MS : PING_MS);
    }
  }

  private message(bytes: Uint8Array, at: number, dt: number): void {
    const r = new WireReader(bytes);
    const kind = r.u8();
    if (kind === MSG.news) {
      if (this.replica === null || !this.isReady || r.uint() !== this.run) return;
      this.replica.read(r, SERVER, this.clock.now ?? this.clock.step(dt, this.clocks.serverTime(SESSION, at)) ?? 0);
      if (this.state === 'loading') this.state = 'in';
    } else if (kind === MSG.pong) {
      const p = readTimes(r);
      // What the server took to answer is not part of the way.
      this.clocks.add(SESSION, p.at, Math.max(p.at, at - (p.left - p.came)), p.came);
    } else if (kind === MSG.welcome) {
      const w = readWelcome(r);
      this.clocks.add(SESSION, w.at, Math.max(w.at, at - (w.left - w.came)), w.came);
      this.clock.reset();
      this.clock.step(dt, this.clocks.serverTime(SESSION, at));
      this.welcome = w;
      this.run = w.run;
      this.every = stepsBetweenNews(this.host.hz, w.sendHz);
      this.state = 'loading';
      this.isReady = false;
      this.tries = 0;
      this.pinged = 0;
      this.pingAt = 0;
      this.replica = this.host.enter(w);
    } else if (kind === MSG.run) {
      const v = r.json() as { run?: unknown; scenes?: unknown };
      if (!Number.isSafeInteger(v?.run)) throw new WireError('a run has a number');
      this.run = v.run as number;
      this.state = 'loading';
      this.isReady = false;
      this.host.again(v.scenes);
    } else if (kind === MSG.say) this.said = { text: readSay(r), number: (this.said?.number ?? 0) + 1 };
    else if (kind === MSG.refused || kind === MSG.bye) {
      const why = readRefusal(r);
      this.port.close(this.conn, 1000, 'bye');
      this.end(why);
    } else throw new WireError(`unknown message ${kind}`);
  }

  /** The run's scenes that are loaded here (said again whenever that changes). */
  ready(scenes: Ready['scenes']): void {
    if (this.state !== 'loading' && this.state !== 'in') return;
    if (!this.isReady) this.told = new Map();
    this.isReady = true;
    this.port.send(this.conn, encodeMessage(MSG.ready, { run: this.run, scenes } satisfies Ready));
  }

  /** News leaves in this step. */
  get due(): boolean {
    return this.replica !== null && this.isReady && (this.state === 'loading' || this.state === 'in') && this.clock.now !== null && this.steps % this.every === 0;
  }

  send(): void {
    if (!this.due || this.replica === null) return;
    this.replica.capture(this.clock.now!);
    if (this.port.buffered(this.conn) > BUFFERED_MAX_BYTES) return;
    for (const m of newsMessages(this.run, this.replica.news(SERVER, this.told))) this.port.send(this.conn, m);
    this.replica.tidy(new Map([[SERVER, this.told]]));
  }

  private lost(reason: string, code?: number): void {
    if (code === SESSION_NOT_TRIED) return this.end({ code: 'closed', message: reason });
    if (this.state === 'connecting') return this.end({ code: 'closed', message: nobodyAnswers(reason) });
    if (this.state !== 'lost') {
      this.state = 'lost';
      this.lostAt = this.local;
      this.tries = 0;
      this.isReady = false;
    }
    this.tryAt = this.local + RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)]!;
    this.tries += 1;
  }

  private end(why: Refusal): void {
    this.state = 'over';
    this.why = why;
    this.isReady = false;
    this.host.out(why);
  }

  /** The player leaves. */
  leave(): void {
    this.giveUp('');
  }

  /** This machine cannot go on in the game (`message`: why, for the player). */
  giveUp(message: string): void {
    if (this.state === 'over') return;
    this.port.send(this.conn, Uint8Array.of(MSG.bye));
    this.port.close(this.conn, 1000, 'left');
    this.end({ code: 'closed', message });
  }
}

