import { describe, expect, it } from 'vitest';
import type { NetEventRecord } from '../net';
import { publicId, type OnlinePlayer, type Refusal, type Welcome } from './messages';
import { Replica, SERVER, type CopyNews } from './replica';
import { PlayerSession, ServerSession, type PlayerHost, type ServerHost, type ServerRules, type SessionPort } from './session';
import { TestWorld } from './test-world';

const HZ = 60;
const STEP = 1000 / HZ;
const HERO = 128 * 1000;

/** The wires between the machines: every connection takes its time, keeps its order and can be cut. */
class Net {
  now = 50_000;
  /** Connections by the player's port and its number. */
  readonly links: { client: Port; conn: number; server: Port; at: number; lag: number; cut: boolean; mail: { to: Port; at: number; e: Omit<NetEventRecord, 't' | 'c'> }[] }[] = [];
  serial = 0;
  listening: Port | null = null;

  deliver(): void {
    for (const l of this.links) {
      while (l.mail.length > 0 && l.mail[0]!.at <= this.now) {
        const m = l.mail.shift()!;
        const conn = m.to === l.client ? l.conn : l.at;
        m.to.waiting.push({ ...m.e, c: conn, t: m.at + m.to.offset });
      }
    }
  }
}

class Port implements SessionPort {
  readonly waiting: NetEventRecord[] = [];
  lag = 20;
  full = false;
  constructor(private readonly net: Net, readonly offset: number) {}
  bind(): void {}
  now(): number {
    return this.net.now + this.offset;
  }
  buffered(): number {
    return this.full ? 1e9 : 0;
  }
  open(conn: number, address: string): void {
    const { listening } = this.net;
    if (listening === null || address !== 'here') {
      this.waiting.push({ c: conn, k: 'close', t: this.now(), reason: 'refused' });
      return;
    }
    const at = this.net.now + this.lag;
    const link = { client: this as Port, conn, server: listening, at: ++this.net.serial, lag: this.lag, cut: false, mail: [{ to: listening, at, e: { k: 'open' as const } }, { to: this as Port, at: at + this.lag, e: { k: 'open' as const } }] };
    this.net.links.push(link);
  }
  private link(conn: number): Net['links'][number] | undefined {
    return this.net.links.find((l) => (l.client === this ? l.conn === conn : l.server === this && l.at === conn));
  }
  send(conn: number, bytes: Uint8Array): void {
    const l = this.link(conn);
    if (l === undefined || l.cut) return;
    const to = l.client === this ? l.server : l.client;
    l.mail.push({ to, at: this.net.now + l.lag, e: { k: 'message', d: bytes } });
  }
  close(conn: number, code = 1000, reason = ''): void {
    const l = this.link(conn);
    if (l === undefined || l.cut) return;
    l.cut = true;
    l.mail.push({ to: l.client === this ? l.server : l.client, at: this.net.now + l.lag, e: { k: 'close', code, reason } });
  }
}

const RULES: ServerRules = { name: 'Test', message: 'Hello there', password: '', maxPlayers: 4, options: { friendlyFire: false }, sendHz: 30 };
const SCENES = [[0, 1]];

class Server implements ServerHost {
  readonly build = 'game-1';
  readonly hz = HZ;
  readonly log_: string[] = [];
  readonly world = new TestWorld();
  readonly port: Port;
  readonly session: ServerSession;
  readonly heroes = new Map<number, string>();
  constructor(readonly net: Net, rules: Partial<ServerRules> = {}) {
    this.port = new Port(net, 7_000);
    net.listening = this.port;
    this.world.replica = new Replica(this.world, SERVER);
    this.fill();
    this.session = new ServerSession(this.port, this, { ...RULES, ...rules }, this.world.replica);
  }
  private fill(): void {
    this.world.put('door');
    this.world.replica.add([{ id: 'door', ref: 0, scene: 0, root: 'door' }], SERVER);
  }
  restart(): void {
    this.world.objects.clear();
    this.world.replica.clear();
    this.heroes.clear();
    this.fill();
    // Who is in the game stays in it, and gets a new hero.
    this.arrive(this.session.players);
    this.session.restarted();
  }
  scenes = (): unknown => SCENES;
  arrive = (players: readonly OnlinePlayer[]): void => {
    for (const p of players) {
      const serial = HERO + this.net.serial++ * 256;
      const c: CopyNews = { prefabId: 'hero', serial, position: [p.slot, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], extra: { slot: p.slot } };
      this.world.make(c, SERVER);
      this.world.replica.give(`spawn-${serial}`, p.machine);
      this.heroes.set(p.slot, `spawn-${serial}`);
    }
  };
  depart = (players: readonly OnlinePlayer[]): void => {
    for (const p of players) this.world.take(this.heroes.get(p.slot)!);
  };
  log = (text: string): void => void this.log_.push(text);
}

class Player implements PlayerHost {
  readonly hz = HZ;
  build = 'game-1';
  world = new TestWorld();
  readonly port: Port;
  readonly session: PlayerSession;
  readonly outs: Refusal[] = [];
  entered = 0;
  private conn = 0;
  private loadIn = -1;
  constructor(readonly net: Net, offset: number, id: string, names = [id], more: { password?: string; address?: string; build?: string; lag?: number } = {}) {
    this.port = new Port(net, offset);
    if (more.lag !== undefined) this.port.lag = more.lag;
    if (more.build !== undefined) this.build = more.build;
    this.session = new PlayerSession(this.port, this, { address: more.address ?? 'here', id, names, password: more.password ?? '' }, this.port.now(), () => ++this.conn);
  }
  private load(machine: number): Replica {
    this.world = new TestWorld();
    this.world.replica = new Replica(this.world, machine);
    this.world.put('door');
    this.world.replica.add([{ id: 'door', ref: 0, scene: 0, root: 'door' }], SERVER);
    this.loadIn = 5;
    return this.world.replica;
  }
  enter = (w: Welcome): Replica => {
    this.entered += 1;
    return this.load(w.machine);
  };
  again = (): void => {
    this.world.objects.clear();
    this.world.replica.clear();
    this.world.put('door');
    this.world.replica.add([{ id: 'door', ref: 0, scene: 0, root: 'door' }], SERVER);
    this.loadIn = 5;
  };
  out = (why: Refusal): void => void this.outs.push(why);
  loaded(): void {
    if (this.loadIn >= 0 && this.loadIn-- === 0) this.session.ready(SCENES as [number, number][]);
  }
  /** The heroes here: by where they stand on x. */
  heroes(): number[] {
    return [...this.world.objects].filter(([id]) => id.startsWith('spawn-') && Number(id.slice(6)) % 256 === 0).map(([, o]) => Math.round(o.t.position[0]! * 10) / 10).sort((a, b) => a - b);
  }
}

function run(net: Net, server: Server | null, players: readonly Player[], steps: number, act?: () => void): void {
  for (let i = 0; i < steps; i += 1) {
    net.now += STEP;
    net.deliver();
    if (server !== null) {
      server.session.receive(server.port.waiting.splice(0), server.port.now(), STEP);
      server.world.replica.pose();
    }
    for (const p of players) {
      p.session.receive(p.port.waiting.splice(0), p.port.now(), STEP);
      p.loaded();
      p.world.replica?.pose();
    }
    act?.();
    server?.session.send();
    for (const p of players) p.session.send();
  }
}

describe('joining an online game', () => {
  it('lets machines in, gives their players slots, and shows them each other', () => {
    const net = new Net();
    const s = new Server(net);
    const a = new Player(net, 5_000, 'ann');
    const b = new Player(net, -9_000, 'bo', ['Bo', ''], { lag: 60 });
    run(net, s, [a, b], 60);
    expect([a.session.state, b.session.state]).toEqual(['in', 'in']);
    // What a machine calls itself is told to nobody: whoever knows it could take its place.
    expect(s.session.players.map((p) => [p.slot, p.name, p.id, p.machine])).toEqual([[1, 'ann', publicId('ann'), 1], [2, 'Bo', publicId('bo'), 2], [3, 'Player 3', `${publicId('bo')}.2`, 2]]);
    expect(publicId('ann')).not.toContain('ann');
    expect(b.session.welcome).toMatchObject({ name: 'Test', message: 'Hello there', options: { friendlyFire: false }, machine: 2 });
    for (const p of [a, b]) expect(p.heroes()).toEqual([1, 2, 3]);
    // Both know the server's time, whatever their own clocks say.
    expect(Math.abs(a.session.now! - s.session.now)).toBeLessThan(STEP);
    expect(Math.abs(b.session.now! - s.session.now)).toBeLessThan(STEP);
    expect(b.session.rtt!).toBeGreaterThan(110);
    // Each moves their own; everybody sees all of it.
    const mine = (p: Player): string[] => p.world.replica.ownedBy(p.world.replica.machine);
    expect([mine(a).length, mine(b).length]).toEqual([1, 2]);
    run(net, s, [a, b], 60, () => {
      a.world.objects.get(mine(a)[0]!)!.t.position[0] += 0.05;
      b.world.objects.get(mine(b)[1]!)!.t.position[0] += 0.1;
    });
    run(net, s, [a, b], 40);
    for (const p of [a, b]) expect(p.heroes()).toEqual([2, 4, 9]);
    expect(s.log_).toEqual(['ann joined', 'Bo, Player 3 joined']);
  });

  it('says why somebody is not let in', () => {
    const net = new Net();
    const s = new Server(net, { password: 'pear', maxPlayers: 2 });
    const tries = [
      new Player(net, 0, 'old', ['old'], { build: 'game-0', password: 'pear' }),
      new Player(net, 0, 'none'),
      new Player(net, 0, 'wrong', ['w'], { password: 'apple' }),
      new Player(net, 0, 'many', ['1', '2', '3'], { password: 'pear' }),
      new Player(net, 0, 'ok', ['1', '2'], { password: 'pear' }),
      new Player(net, 0, 'late', ['1'], { password: 'pear', lag: 40 }),
      new Player(net, 0, 'lost', ['1'], { address: 'nowhere' }),
    ];
    run(net, s, tries, 40);
    expect(tries.map((p) => p.outs[0]?.code ?? p.session.state)).toEqual(['build', 'password', 'password', 'full', 'in', 'full', 'closed']);
    expect(tries[2]!.outs[0]!.message).toBe('That is not the password.');
    expect(s.session.machines).toBe(1);
    // Nonsense instead of a hello, and a connection that says nothing.
    const stray = new Port(net, 0);
    stray.open(1, 'here');
    const mute = new Port(net, 0);
    mute.open(1, 'here');
    run(net, s, tries, 3);
    stray.send(1, Uint8Array.of(5, 1, 2, 3));
    run(net, s, tries, 700);
    expect(stray.waiting.map((e) => e.k)).toEqual(['open', 'message', 'close']);
    expect(mute.waiting.map((e) => e.k)).toEqual(['open', 'message', 'close']);
    expect(s.session.machines).toBe(1);
  });

  it('takes a player out when they leave, and gives them their slot back', () => {
    const net = new Net();
    const s = new Server(net);
    const a = new Player(net, 0, 'ann');
    const b = new Player(net, 0, 'bo');
    run(net, s, [a, b], 40);
    a.session.leave();
    run(net, s, [b], 40);
    expect(s.session.players.map((p) => p.name)).toEqual(['bo']);
    expect(b.heroes()).toEqual([2]);
    const c = new Player(net, 0, 'cy');
    const a2 = new Player(net, 0, 'ann');
    run(net, s, [b, c, a2], 40);
    // Slot 1 was free, so a new player took it; whoever had it gets the next.
    expect(s.session.players.map((p) => [p.slot, p.name])).toEqual([[1, 'cy'], [2, 'bo'], [3, 'ann']]);
    b.session.leave();
    run(net, s, [c, a2], 40);
    const b2 = new Player(net, 0, 'bo');
    run(net, s, [c, a2, b2], 40);
    expect(s.session.players.map((p) => [p.slot, p.name])).toEqual([[1, 'cy'], [2, 'bo'], [3, 'ann']]);
    // The same player from another machine: the one before is out.
    const again = new Player(net, 0, 'bo');
    run(net, s, [c, a2, b2, again], 60);
    expect(b2.outs[0]!.code).toBe('elsewhere');
    expect(s.session.players.map((p) => p.name)).toEqual(['cy', 'bo', 'ann']);
    expect(again.session.state).toBe('in');
  });

  it('comes back by itself when the connection is lost, into the same slot and the game as it is by then', () => {
    const net = new Net();
    const s = new Server(net);
    const a = new Player(net, 0, 'ann');
    const b = new Player(net, 0, 'bo');
    run(net, s, [a, b], 40);
    const link = net.links.find((l) => l.client === b.port)!;
    link.cut = true;
    link.mail.push({ to: b.port, at: net.now, e: { k: 'close', code: 1006, reason: '' } }, { to: s.port, at: net.now, e: { k: 'close', code: 1006, reason: '' } });
    run(net, s, [a, b], 3);
    expect(b.session.state).toBe('lost');
    expect(s.session.players.map((p) => p.name)).toEqual(['ann']);
    s.world.objects.get('door')!.word = 'open';
    run(net, s, [a, b], 90);
    expect(b.session.state).toBe('in');
    expect(b.entered).toBe(2);
    expect(b.world.objects.get('door')!.word).toBe('open');
    expect(s.session.players.map((p) => [p.slot, p.name])).toEqual([[1, 'ann'], [2, 'bo']]);
    // The server is gone for good: it gives up after a minute.
    net.listening = null;
    for (const l of net.links) l.cut = true;
    run(net, null, [b], 60 * 22);
    expect(b.session.state).toBe('lost');
    run(net, null, [b], 60 * 62);
    expect(b.outs.map((o) => o.code)).toEqual(['closed']);
  });

  it('starts everybody over with the server, and forgets the run before', () => {
    const net = new Net();
    const s = new Server(net);
    const a = new Player(net, 0, 'ann');
    run(net, s, [a], 40);
    s.world.objects.get('door')!.word = 'open';
    run(net, s, [a], 20);
    expect(a.world.objects.get('door')!.word).toBe('open');
    s.restart();
    run(net, s, [a], 4);
    expect(a.session.state).toBe('loading');
    run(net, s, [a], 40);
    expect(a.session.state).toBe('in');
    expect(a.world.objects.get('door')!.word).toBe('');
    expect(a.heroes()).toEqual([1]);
    expect(s.session.players.map((p) => p.name)).toEqual(['ann']);
    expect(s.log_).toEqual(['ann joined']);
    // Gone while their machine still loads the new run: they are out of the game all the same.
    s.restart();
    run(net, s, [a], 1);
    a.session.leave();
    run(net, s, [a], 10);
    expect(s.session.players).toEqual([]);
    expect([...s.world.objects.keys()]).toEqual(['door']);
    expect(s.log_).toEqual(['ann joined', 'ann left (left)']);
  });

  it('removes a player on request, for good when they are banned', () => {
    const net = new Net();
    const s = new Server(net);
    const a = new Player(net, 0, 'ann');
    run(net, s, [a], 40);
    expect(s.session.kick(2, '')).toBe(false);
    expect(s.session.kick(1, 'Be nice.')).toBe(true);
    run(net, s, [a], 10);
    expect(a.outs).toEqual([{ code: 'kicked', message: 'Be nice.' }]);
    const back = new Player(net, 0, 'ann');
    run(net, s, [back], 40);
    expect(back.session.state).toBe('in');
    s.session.kick(1, '', true);
    run(net, s, [back], 10);
    const banned = new Player(net, 0, 'ann');
    run(net, s, [banned], 40);
    expect(banned.outs[0]!.code).toBe('banned');
  });

  it('tells a machine that cannot keep up nothing until it can, and lets it go when it never does', () => {
    const net = new Net();
    const s = new Server(net);
    const a = new Player(net, 0, 'ann');
    run(net, s, [a], 40);
    s.port.full = true;
    run(net, s, [a], 60, () => void (s.world.objects.get('door')!.word = `at ${net.now}`));
    const word = s.world.objects.get('door')!.word;
    expect(a.world.objects.get('door')!.word).not.toBe(word);
    s.port.full = false;
    run(net, s, [a], 40);
    expect(a.world.objects.get('door')!.word).toBe(word);
    s.port.full = true;
    run(net, s, [], 60 * 21);
    expect(s.log_.at(-1)).toMatch(/^ann left/);
    expect(s.session.machines).toBe(0);
  });

  it('tells everybody when the server stops', () => {
    const net = new Net();
    const s = new Server(net);
    const a = new Player(net, 0, 'ann');
    run(net, s, [a], 40);
    s.session.close('The server is closing.');
    run(net, null, [a], 10);
    expect(a.outs).toEqual([{ code: 'closed', message: 'The server is closing.' }]);
  });
});
