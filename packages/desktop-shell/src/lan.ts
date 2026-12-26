/**
 * Games on the local network. Whoever looks for them asks everybody on the
 * network at once (a UDP broadcast to the game's port), and every server of
 * the same game answers whoever asked: its name, how many play at it and the
 * port to join it by. Nothing is said unasked, so a network with nobody who
 * looks stays quiet.
 *
 * Anybody on the network can send either, so both sides read what comes as
 * they would a stranger's: short, checked field by field, and only from
 * inside the network. An answer is not much longer than its question and
 * goes out a bounded number of times a second.
 *
 * Node's sockets only: a game's server and the desktop shell's main process
 * both run this.
 */
import { randomBytes } from 'node:crypto';
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

import { isNearHost, isPlainObject } from '@thirdlight/shared';

/** The first bytes of every message, with the version of the rest. */
const HEAD = 'thirdlight-lan-1 ';
/** A longer message is somebody else's. Well below what a network carries in one piece. */
const MESSAGE_MAX = 1200;
const NAME_MAX = 64;
/** Answers a second at most, to everybody together. */
const ANSWERS_PER_SECOND = 50;
/** How often everybody is asked, and how long a server is listed after its last answer (ms): three questions may get lost. */
const ASK_MS = 2000;
const FORGET_MS = 7000;
/** Games listed at once (one in several networks counts once for each). */
const GAMES_MAX = 64;

/** What a server tells of itself. */
export interface LanGame {
  /** The build it runs: only the same one can join. */
  readonly build: string;
  readonly name: string;
  readonly players: number;
  readonly maxPlayers: number;
  /** It asks for a password. */
  readonly locked: boolean;
  /** The port players connect to (TCP). */
  readonly port: number;
}

/** A server somebody found. */
export interface LanFound extends LanGame {
  /** Its address on this network, with the port. */
  readonly address: string;
}

const packed = (o: Readonly<Record<string, unknown>>): Buffer => Buffer.from(HEAD + JSON.stringify(o), 'utf8');

function unpacked(data: Buffer): Record<string, unknown> | null {
  if (data.length > MESSAGE_MAX || data.toString('latin1', 0, HEAD.length) !== HEAD) return null;
  try {
    const o: unknown = JSON.parse(data.toString('utf8', HEAD.length));
    return isPlainObject(o) ? o : null;
  } catch {
    return null;
  }
}

const count = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** An answer's game (null: it is none). */
function gameOf(o: Record<string, unknown>): LanGame | null {
  const { build, name, players, max, locked, port } = o;
  if (typeof build !== 'string' || build.length > 128 || typeof name !== 'string' || !count(players, 9999) || !count(max, 9999) || typeof locked !== 'boolean' || !count(port, 65_535) || port === 0) return null;
  // One line, in the direction of the others: it stands in a list.
  const line = name.replace(/[\p{Cc}\s\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim().slice(0, NAME_MAX);
  return { build, name: line, players, maxPlayers: max, locked, port };
}

/** Open a UDP socket at a port others at this machine may be at too (0: any free one). */
function openSocket(port: number, address?: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createSocket({ type: 'udp4', reuseAddr: port !== 0 });
    socket.once('error', (e) => {
      socket.close();
      reject(e);
    });
    socket.bind({ port, ...(address !== undefined ? { address } : {}) }, () => {
      socket.removeAllListeners('error');
      // A message that could not be sent (a network that went away) is lost, as any may be.
      socket.on('error', () => undefined);
      resolve(socket);
    });
  });
}

/**
 * Answer whoever looks for `project`'s games at UDP `port`. `game` says what
 * is told (asked with every answer). Resolves once it listens, to what stops it.
 */
export async function answerLan(port: number, project: string, game: () => LanGame): Promise<() => void> {
  const socket = await openSocket(port);
  // Which server this is, however many addresses it is reached by.
  const server = randomBytes(8).toString('hex');
  let second = 0;
  let sent = 0;
  socket.on('message', (data: Buffer, from: RemoteInfo) => {
    const ask = unpacked(data);
    if (ask === null || ask['ask'] !== project || !count(ask['number'], 0xffff_ffff) || !isNearHost(from.address)) return;
    const now = Math.floor(performance.now() / 1000);
    if (now !== second) [second, sent] = [now, 0];
    if ((sent += 1) > ANSWERS_PER_SECOND) return;
    const { build, name, players, maxPlayers, locked, port: at } = game();
    socket.send(packed({ game: project, number: ask['number'], server, build, name: name.slice(0, NAME_MAX), players, max: maxPlayers, locked, port: at }), from.port, from.address);
  });
  return () => socket.close();
}

/** Where everybody is asked: each network this machine is in, the one it sends by itself, and this machine. */
function everybody(): string[] {
  const out = new Set(['255.255.255.255', '127.0.0.1']);
  for (const addresses of Object.values(networkInterfaces())) {
    for (const a of addresses ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const mask = a.netmask.split('.').map(Number);
      out.add(a.address.split('.').map((x, i) => (Number(x) | (~mask[i]! & 255)) & 255).join('.'));
    }
  }
  return [...out];
}

/** This machine's addresses on its networks, for whoever tells others how to reach it. */
export function lanAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((addresses) => (addresses ?? []).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address));
}

const isOwn = (g: LanFound): boolean => g.address.startsWith('127.');

/**
 * Look for `project`'s games whose servers answer at UDP `port`, until
 * stopped. `changed` gets the whole list whenever something in it changes, by
 * name. Resolves once it looks, to what stops it.
 */
export async function lookOnLan(port: number, project: string, changed: (games: readonly LanFound[]) => void, { askMs = ASK_MS, forgetMs = FORGET_MS } = {}): Promise<() => void> {
  const socket = await openSocket(0);
  socket.setBroadcast(true);
  // Answers to somebody else's questions, or to none, are not for this game.
  const number = randomBytes(4).readUInt32LE();
  // By the server and the address it answered from: one in several networks answers from each.
  const found = new Map<string, { server: string; game: LanFound; at: number }>();
  let told = '[]';
  const tell = (): void => {
    const best = new Map<string, LanFound>();
    // A server keeps the address it was first found at; at this machine, its own is the sure way to it.
    for (const { server, game } of found.values()) if (!best.has(server) || (isOwn(game) && !isOwn(best.get(server)!))) best.set(server, game);
    const games = [...best.values()].sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address));
    const text = JSON.stringify(games);
    if (text === told) return;
    told = text;
    changed(games);
  };
  socket.on('message', (data: Buffer, from: RemoteInfo) => {
    const answer = unpacked(data);
    if (answer === null || answer['game'] !== project || answer['number'] !== number || !isNearHost(from.address)) return;
    const { server } = answer;
    const game = gameOf(answer);
    if (game === null || typeof server !== 'string' || server.length > 32) return;
    const key = `${server} ${from.address}`;
    if (!found.has(key) && found.size >= GAMES_MAX) return;
    found.set(key, { server, game: { ...game, address: `${from.address}:${game.port}` }, at: performance.now() });
    tell();
  });
  const ask = packed({ ask: project, number });
  const round = (): void => {
    const now = performance.now();
    for (const [key, f] of found) if (now - f.at > forgetMs) found.delete(key);
    tell();
    for (const address of everybody()) socket.send(ask, port, address, () => undefined);
  };
  const timer = setInterval(round, askMs);
  round();
  return () => {
    clearInterval(timer);
    socket.close();
  };
}
