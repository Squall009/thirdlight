import { quatMultiply } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { rotate3 } from '../geometry3';
import { yawRotation } from '../net-motion';
import { EVERYBODY, Replica, SERVER, type CopyNews, type Told } from './replica';
import { TestWorld as World } from './test-world';
import { WireError, WireReader, WireWriter } from './wire';

const HZ = 60;
const STEP = 1000 / HZ;

interface Machine {
  readonly n: number;
  readonly world: World;
  readonly told: Told;
  /** Messages on their way to it: when they arrive, from whom. */
  readonly mail: { at: number; from: number; bytes: Uint8Array }[];
  /** The way to and from the server (ms). */
  lag: number;
  slow: boolean;
}

/** A server and its players' machines on one clock, each with the scene's objects, exchanging news every other step. */
class Game {
  now = 1000;
  steps = 0;
  readonly server: Machine;
  readonly players = new Map<number, Machine>();
  constructor(readonly scene: readonly { id: string; at?: [number, number, number]; root?: string }[]) {
    this.server = this.machine(SERVER);
  }

  private machine(n: number): Machine {
    const world = new World();
    world.replica = new Replica(world, n);
    for (const o of this.scene) world.put(o.id, o.at);
    world.replica.add(this.scene.map((o, i) => ({ id: o.id, ref: i * 2, scene: 0, root: o.root ?? o.id })), SERVER);
    return { n, world, told: new Map(), mail: [], lag: 30, slow: false };
  }

  join(n: number, lag = 30): Machine {
    const m = this.machine(n);
    m.lag = lag;
    this.players.set(n, m);
    return m;
  }

  /** One step everywhere: `act` changes what each machine decides. */
  step(act?: (m: Machine) => void): void {
    this.steps += 1;
    this.now += STEP;
    for (const m of [this.server, ...this.players.values()]) {
      const { replica } = m.world;
      while (m.mail.length > 0 && m.mail[0]!.at <= this.now) {
        const mail = m.mail.shift()!;
        replica.read(new WireReader(mail.bytes), mail.from, this.now);
      }
      replica.step(STEP, this.now);
      replica.pose();
      act?.(m);
    }
    const tick = this.steps % 2 === 0;
    if (tick) for (const m of [this.server, ...this.players.values()]) m.world.replica.capture(this.now);
    for (const m of this.players.values()) {
      if (!m.slow) this.send(this.server.world.replica.news(m.n, m.told), m, SERVER, m.lag);
      this.send(m.world.replica.news(SERVER, this.toServer(m)), this.server, m.n, m.lag);
    }
    this.server.world.replica.tidy(new Map([...this.players.values()].map((m) => [m.n, m.told])));
    for (const m of this.players.values()) m.world.replica.tidy(new Map([[SERVER, this.toServer(m)]]));
  }

  private readonly up = new Map<number, Told>();
  private toServer(m: Machine): Told {
    let t = this.up.get(m.n);
    if (t === undefined) this.up.set(m.n, (t = new Map()));
    return t;
  }

  private send(sections: Uint8Array[], to: Machine, from: number, lag: number): void {
    const w = new WireWriter();
    for (const s of sections) w.raw(s);
    if (w.length > 0) to.mail.push({ at: this.now + lag, from, bytes: w.take() });
  }

  run(steps: number, act?: (m: Machine) => void): void {
    for (let i = 0; i < steps; i += 1) this.step(act);
  }
}

const copy = (serial: number, at: [number, number, number] = [0, 0, 0], prefabId = 'box'): CopyNews => ({ prefabId, serial, position: at, rotation: [0, 0, 0, 1], scale: [1, 1, 1], extra: null });

describe('objects kept the same on every machine', () => {
  it('shows what the server moves between the places it told of, evenly and a moment late', () => {
    const g = new Game([{ id: 'lift' }]);
    const p = g.join(1);
    let at = 0;
    const seen: number[] = [];
    g.run(120, (m) => {
      if (m.n === SERVER) m.world.objects.get('lift')!.t.position[0] = at += 0.1;
      else if (g.steps > 40) seen.push(p.world.at('lift')[0]!);
    });
    const moves = seen.slice(2).map((v, i) => v - seen[i + 1]!);
    // 0.1 m a step on the server is 0.1 m a step here, whatever the time between two messages.
    for (const d of moves) expect(d).toBeCloseTo(0.1, 1);
    expect(at - seen.at(-1)!).toBeGreaterThan(0.2);
    expect(at - seen.at(-1)!).toBeLessThan(1.2);
    expect(p.world.here.get('lift')).toBe(false);
    expect(g.server.world.here.get('lift')).toBe(true);
    // It stops where the server's stops.
    g.run(60);
    expect(p.world.at('lift')[0]).toBeCloseTo(at, 2);
  });

  it('tells a player who comes late what is no longer as authored, and nothing else', () => {
    const g = new Game([{ id: 'door' }, { id: 'rock', at: [5, 0, 0] }, { id: 'lamp', root: 'door' }]);
    g.run(4);
    const { objects } = g.server.world;
    objects.get('door')!.t.position[1] = 3;
    objects.get('door')!.t.scale[0] = 2;
    objects.get('door')!.word = 'open';
    objects.get('lamp')!.health = 1;
    g.server.world.total = 7;
    g.run(10);
    const p = g.join(1);
    g.run(20);
    expect(p.world.at('door')).toEqual([0, 3, 0]);
    expect(p.world.objects.get('door')!.t.scale).toEqual([2, 1, 1]);
    expect(p.world.objects.get('door')!.word).toBe('open');
    expect(p.world.objects.get('lamp')!.health).toBe(1);
    expect(p.world.at('rock')).toEqual([5, 0, 0]);
    expect(p.world.total).toBe(7);
    const fresh = g.server.world.replica.news(9, new Map());
    // One place, one size, one word, one health, one total: a few bytes, the rock not among them.
    expect(fresh.reduce((n, s) => n + s.byteLength, 0)).toBeLessThan(70);
  });

  it('lets a player\'s machine decide an object it is given, seen by the server and the others', () => {
    const g = new Game([{ id: 'hero' }]);
    const a = g.join(1, 20);
    const b = g.join(2, 60);
    g.run(6);
    g.server.world.objects.get('hero')!.word = 'ready';
    g.server.world.replica.give('hero', 1);
    g.run(20);
    // It has what the server changed just before, told to nobody yet.
    expect(a.world.objects.get('hero')!.word).toBe('ready');
    expect([g.server, a, b].map((m) => m.world.here.get('hero'))).toEqual([false, true, false]);
    let x = 0;
    g.run(60, (m) => {
      if (m.n === 1) {
        m.world.objects.get('hero')!.t.position[2] = x += 0.05;
        if (g.steps % 20 === 0) m.world.objects.get('hero')!.health -= 1;
      }
    });
    const health = a.world.objects.get('hero')!.health;
    g.run(30);
    for (const m of [g.server, b]) {
      expect(m.world.at('hero')[2]).toBeCloseTo(x, 2);
      expect(m.world.objects.get('hero')!.health).toBe(health);
    }
    // Its player leaves: the server goes on from the last place.
    g.players.delete(1);
    g.server.world.replica.leave(1);
    expect(g.server.world.here.get('hero')).toBe(true);
    g.server.world.objects.get('hero')!.t.position[2] = 50;
    g.run(30);
    expect(b.world.at('hero')[2]).toBeCloseTo(50, 2);
  });

  it('takes an object back while its player is still moving it, and nobody keeps an old value', () => {
    const g = new Game([{ id: 'hero' }]);
    const a = g.join(1, 80);
    g.run(6);
    g.server.world.replica.give('hero', 1);
    g.run(30, (m) => {
      if (m.n === 1 && m.world.here.get('hero') === true) m.world.objects.get('hero')!.word = `step ${g.steps}`;
    });
    g.server.world.replica.give('hero', SERVER);
    g.server.world.objects.get('hero')!.word = 'mine again';
    g.run(40, (m) => {
      if (m.n === 1 && m.world.here.get('hero') === true) m.world.objects.get('hero')!.word = `step ${g.steps}`;
    });
    expect(a.world.here.get('hero')).toBe(false);
    expect(a.world.objects.get('hero')!.word).toBe('mine again');
    expect(g.server.world.objects.get('hero')!.word).toBe('mine again');
  });

  it('keeps somebody on a moving floor on it, however late either is shown', () => {
    const g = new Game([{ id: 'floor' }, { id: 'hero' }]);
    const a = g.join(1, 20);
    const b = g.join(2, 90);
    g.run(6);
    g.server.world.replica.give('hero', 1);
    g.run(20);
    let gap = 0;
    g.run(120, (m) => {
      const floor = m.world.objects.get('floor')!.t.position;
      const hero = m.world.objects.get('hero')!.t.position;
      if (g.steps > 100 && m !== a) gap = Math.max(gap, Math.abs(hero[0] - floor[0] - 0.5));
      // Ten metres a second.
      if (m.n === SERVER) floor[0] = g.now / 100;
      if (m.n === 1) {
        // Standing half a metre from its middle, where this machine shows the floor.
        m.world.under.set('hero', 'floor');
        hero[0] = floor[0] + 0.5;
        hero[1] = 1;
      }
    });
    expect(gap).toBeLessThan(0.01);
    expect(b.world.at('floor')[0]).toBeLessThan(g.server.world.at('floor')[0]! - 0.5);
  });

  it('keeps the foot of somebody upright on a rocking floor in its place on it, and turns them with it', () => {
    const g = new Game([{ id: 'raft' }, { id: 'hero' }]);
    const a = g.join(1, 20);
    const b = g.join(2, 90);
    for (const m of [g.server, a, b]) m.world.foots.set('hero', 1);
    g.run(6);
    g.server.world.replica.give('hero', 1);
    g.run(20);
    const foot = [1.5, 0.2, -0.5] as const;
    let gap = 0;
    let lean = 0;
    let turn = 0;
    let rocked = 0;
    g.run(160, (m) => {
      const raft = m.world.objects.get('raft')!.t;
      const hero = m.world.objects.get('hero')!.t;
      const [qx, qy, qz, qw] = raft.rotation;
      const heading = 2 * Math.atan2(qy, qw);
      const on = rotate3([qx, qy, qz, qw], foot);
      if (g.steps > 100 && m !== a) {
        gap = Math.max(gap, ...on.map((v, i) => Math.abs(hero.position[i]! - raft.position[i]! - v - (i === 1 ? 1 : 0))));
        lean = Math.max(lean, Math.abs(hero.rotation[0]), Math.abs(hero.rotation[2]));
        turn = Math.max(turn, Math.abs(2 * Math.atan2(hero.rotation[1], hero.rotation[3]) - heading - 0.3));
        rocked = Math.max(rocked, Math.abs(qz));
      }
      if (m.n === SERVER) {
        // It rocks by 23 degrees to either side, and turns slowly.
        const rock = Math.sin(g.now / 200) / 5;
        const heads = [0, 0, 0, 1];
        yawRotation(g.now / 2000, heads);
        raft.rotation = quatMultiply(heads, [0, 0, Math.sin(rock), Math.cos(rock)]);
      }
      if (m.n !== 1) return;
      m.world.under.set('hero', 'raft');
      hero.position = [raft.position[0] + on[0], raft.position[1] + on[1] + 1, raft.position[2] + on[2]];
      yawRotation(heading + 0.3, hero.rotation);
    });
    expect(rocked).toBeGreaterThan(0.15);
    expect(gap).toBeLessThan(0.02);
    expect(lean).toBeLessThan(0.001);
    expect(turn).toBeLessThan(0.01);
  });

  it('keeps somebody behind what they push, however that rolls', () => {
    const g = new Game([{ id: 'ball' }, { id: 'hero' }]);
    const a = g.join(1, 20);
    g.join(2, 90);
    g.run(6);
    g.server.world.replica.give('hero', 1);
    g.run(20);
    let gap = 0;
    g.run(120, (m) => {
      const ball = m.world.objects.get('ball')!.t;
      const hero = m.world.objects.get('hero')!.t;
      if (g.steps > 100 && m !== a) {
        gap = Math.max(gap, Math.abs(hero.position[0] - ball.position[0] + 0.8), Math.abs(hero.position[1] - 1), Math.abs(hero.rotation[2]));
      }
      if (m.n === SERVER) {
        ball.position[0] = g.now / 500;
        ball.rotation = [0, 0, Math.sin(-g.now / 500), Math.cos(-g.now / 500)];
      }
      if (m.n !== 1) return;
      m.world.ahead.set('hero', 'ball');
      hero.position = [ball.position[0] - 0.8, 1, 0];
    });
    expect(gap).toBeLessThan(0.01);
  });

  it('makes and takes away copies everywhere, whoever made them', () => {
    const g = new Game([{ id: 'hero' }]);
    const a = g.join(1);
    const b = g.join(2);
    g.run(6);
    g.server.world.make(copy(128, [1, 0, 0]), SERVER);
    g.server.world.objects.get('spawn-128')!.word = 'new';
    a.world.make(copy(129, [2, 0, 0]), 1);
    // Only made, not kept the same: a puff of smoke.
    a.world.make(copy(513, [3, 0, 0]), 1, true);
    g.run(20);
    for (const m of [g.server, a, b]) expect([...m.world.objects.keys()].sort()).toEqual(['hero', 'spawn-128', 'spawn-129', 'spawn-256', 'spawn-257', 'spawn-513', 'spawn-641']);
    expect(b.world.objects.get('spawn-128')!.word).toBe('new');
    expect(b.world.here.has('spawn-513')).toBe(false);
    expect(g.server.world.here.get('spawn-129')).toBe(false);
    // Late: the copies there are, not the ones there were.
    g.server.world.take('spawn-128');
    g.run(1);
    const c = g.join(3);
    g.run(20);
    expect([...c.world.objects.keys()].sort()).toEqual(['hero', 'spawn-129', 'spawn-257', 'spawn-513', 'spawn-641']);
    a.world.take('spawn-129');
    g.run(20);
    for (const m of [g.server, a, b, c]) expect(m.world.objects.has('spawn-129')).toBe(false);
    // Nothing waits once everybody was told.
    expect(g.server.world.replica.waiting).toBe(0);
  });

  it('hears what happened once, in the step its time is reached, and only whom it is for', () => {
    const g = new Game([{ id: 'hero' }]);
    const a = g.join(1);
    const b = g.join(2);
    g.run(6);
    g.server.world.replica.tell(1, 'boom');
    a.world.replica.tell(2, { hit: 'hero' }, SERVER);
    a.world.replica.tell(3, 'hello');
    b.world.replica.tell(4, 'psst', 1);
    g.run(20);
    expect(g.server.world.heard).toEqual([[2, { hit: 'hero' }, 1], [3, 'hello', 1]]);
    for (const m of [g.server, a, b]) expect(m.world.replica.waiting).toBe(0);
    expect(a.world.heard.sort()).toEqual([[1, 'boom', 0], [4, 'psst', 2]]);
    expect(b.world.heard.sort()).toEqual([[1, 'boom', 0], [3, 'hello', 1]]);
    // Whoever comes later was not there.
    const c = g.join(3);
    g.run(20);
    expect(c.world.heard).toEqual([]);
  });

  it('gives a machine that could not be sent anything the newest state, not every state between', () => {
    const g = new Game([{ id: 'lift' }]);
    const a = g.join(1);
    g.run(20);
    a.slow = true;
    g.run(200, (m) => {
      if (m.n !== SERVER) return;
      m.world.objects.get('lift')!.t.position[0] += 0.01;
      m.world.objects.get('lift')!.word = `at ${g.steps}`;
      if (g.steps % 50 === 0) m.world.replica.tell(1, g.steps);
    });
    a.slow = false;
    g.step();
    // One message brings it up to date.
    expect(a.mail.filter((m) => m.at > g.now)).toHaveLength(1);
    expect(a.mail.at(-1)!.bytes.byteLength).toBeLessThan(80);
    g.run(30);
    expect(a.world.objects.get('lift')!.word).toBe(g.server.world.objects.get('lift')!.word);
    expect(a.world.at('lift')[0]).toBeCloseTo(g.server.world.at('lift')[0]!, 2);
    expect(a.world.heard.map((h) => h[1])).toEqual([50, 100, 150, 200]);
  });

  it('tells a scene that was loaded again in full', () => {
    const g = new Game([{ id: 'door' }]);
    const a = g.join(1);
    g.server.world.objects.get('door')!.word = 'open';
    g.run(20);
    a.world.replica.remove(['door']);
    a.world.put('door');
    a.world.replica.add([{ id: 'door', ref: 0, scene: 0, root: 'door' }], SERVER);
    g.run(20);
    expect(a.world.objects.get('door')!.word).toBe('');
    const w = new WireWriter();
    for (const s of g.server.world.replica.scenes(1, new Set([0]))) w.raw(s);
    a.world.replica.read(new WireReader(w.take()), SERVER, g.now);
    g.run(10);
    expect(a.world.objects.get('door')!.word).toBe('open');
  });

  it('sends a big state in several pieces that belong together', () => {
    const scene = Array.from({ length: 3000 }, (_, i) => ({ id: `o${i}` }));
    const g = new Game(scene);
    for (const o of g.server.world.objects.values()) {
      o.t.position[0] = 4;
      o.word = 'a word of some length';
    }
    g.run(2);
    const a = g.join(1);
    g.run(1);
    expect(g.server.world.replica.news(5, new Map()).length).toBeGreaterThan(1);
    g.run(20);
    for (const o of a.world.objects.values()) expect([o.t.position[0], o.word]).toEqual([4, 'a word of some length']);
  });

  it('refuses news a player\'s machine has no say in', () => {
    const g = new Game([{ id: 'door' }, { id: 'hero' }]);
    const a = g.join(1);
    g.run(6);
    const { replica } = g.server.world;
    // Not its object: not heeded.
    a.world.objects.get('door')!.word = 'mine';
    a.world.replica.give('door', 1);
    g.run(10);
    expect(g.server.world.objects.get('door')!.word).toBe('');
    const message = (write: (w: WireWriter) => void): (() => void) => () => {
      const w = new WireWriter();
      write(w);
      replica.read(new WireReader(w.take()), 1, g.now);
    };
    const section = (machine: number, body: (w: WireWriter) => void) => (w: WireWriter): void => {
      w.u8(machine);
      w.u8(0);
      w.f64(g.now + 1000);
      body(w);
      w.u8(0);
    };
    // Another's name, the whole game's state, whose an object is, a copy numbered as another's, an unknown word, half a message.
    expect(message(section(2, () => undefined))).toThrow(WireError);
    expect(message(section(SERVER, () => undefined))).toThrow(WireError);
    expect(message(section(1, (w) => { w.u8(6); w.u8(0); w.blob(Uint8Array.of(1, 57)); }))).toThrow(WireError);
    expect(message(section(1, (w) => { w.u8(3); w.uint(0); w.u8(1); }))).toThrow(WireError);
    expect(message(section(1, (w) => { w.u8(4); w.uint(257); w.u8(1); w.bool(false); w.text('box'); w.uint(128); w.place([0, 0, 0]); w.turn([0, 0, 0, 1]); w.place([1, 1, 1]); w.json(null); }))).toThrow(WireError);
    expect(message(section(1, (w) => w.u8(77)))).toThrow(WireError);
    expect(message((w) => { w.u8(1); w.u8(0); })).toThrow(WireError);
    // A prefab this game does not have is passed over.
    expect(message(section(1, (w) => { w.u8(4); w.uint(1283); w.u8(1); w.bool(false); w.text('missing'); w.uint(641); w.place([0, 0, 0]); w.turn([0, 0, 0, 1]); w.place([1, 1, 1]); w.json(null); }))).not.toThrow();
    expect(EVERYBODY).toBe(255);
  });

  it('keeps the whole game\'s named values, each told by itself, and what is gone is gone', () => {
    const g = new Game([{ id: 'hero' }]);
    const a = g.join(1);
    const { counters } = g.server.world;
    counters.set('shells', 3);
    counters.set('keys', 1);
    g.run(20);
    expect([...a.world.counters]).toEqual([['shells', 3], ['keys', 1]]);
    // One of many changes: that one is told.
    for (let i = 0; i < 200; i += 1) counters.set(`door ${i}`, i);
    g.run(20);
    counters.set('shells', 4);
    counters.delete('keys');
    g.run(1);
    const told = g.server.world.replica.news(1, new Map(a.told));
    g.run(20);
    expect([a.world.counters.get('shells'), a.world.counters.has('keys'), a.world.counters.size]).toEqual([4, false, 201]);
    expect(told.reduce((n, s) => n + s.byteLength, 0)).toBeLessThan(60);
    const b = g.join(2);
    g.run(20);
    expect([...b.world.counters].sort()).toEqual([...counters].sort());
    // One that comes back is told again, with the value it had before too.
    counters.set('keys', 1);
    g.run(20);
    for (const m of [a, b]) expect(m.world.counters.get('keys')).toBe(1);
  });

  it('tells what was done to an object nobody decides, and leaves the rest of it to every machine', () => {
    const g = new Game([{ id: 'hero' }]);
    const add = (m: Machine): void => {
      m.world.put('sign', [7, 0, 0]);
      m.world.own.set(100, 'sign');
    };
    const a = g.join(1);
    for (const m of [g.server, a]) add(m);
    g.run(6);
    // Every machine writes on it by itself; the server's script also hurts it, once.
    const words = (m: Machine): void => {
      const sign = m.world.objects.get('sign');
      if (sign !== undefined) sign.word = `mine ${m.n}`;
    };
    const { replica, objects } = g.server.world;
    const sign = { id: 'sign', ref: 100, scene: 0, root: 'sign' };
    objects.get('sign')!.health = 2;
    replica.touch(sign, 'health');
    g.run(20, words);
    expect([a.world.objects.get('sign')!.health, a.world.objects.get('sign')!.word, a.world.at('sign')[0]]).toEqual([2, 'mine 1', 7]);
    expect([replica.has('sign'), replica.ownerOf('sign'), replica.refOf('sign'), a.world.here.has('sign')]).toEqual([false, null, 0, false]);
    // Where it is, once that was touched too; and who comes later learns both.
    objects.get('sign')!.t.position[0] = 9;
    g.run(20, words);
    expect(a.world.at('sign')[0]).toBe(7);
    replica.touch(sign, 'place');
    // Told at once the first time and once a second after that: the others' own scripts mostly do the same.
    g.run(60, words);
    expect(a.world.at('sign')[0]).toBe(9);
    const b = g.join(2);
    add(b);
    g.run(20, words);
    expect([b.world.objects.get('sign')!.health, b.world.objects.get('sign')!.word, b.world.at('sign')[0]]).toEqual([2, 'mine 2', 9]);
    // A player's machine has no say in that.
    a.world.objects.get('sign')!.health = 77;
    a.world.replica.touch(sign, 'health');
    g.run(60, words);
    expect(objects.get('sign')!.health).toBe(2);
  });

  it('tells only who comes later of what every machine did to an object by itself', () => {
    const g = new Game([{ id: 'hero' }]);
    const add = (m: Machine): void => {
      m.world.put('door', [7, 0, 0]);
      m.world.own.set(100, 'door');
    };
    const a = g.join(1);
    for (const m of [g.server, a]) add(m);
    g.run(6);
    const door = { id: 'door', ref: 100, scene: 0, root: 'door' };
    // Everybody's scripts open it; this machine's have gone on since.
    for (const m of [g.server, a]) m.world.objects.get('door')!.word = 'open';
    g.server.world.replica.touch(door, 'word', true);
    g.run(3);
    a.world.objects.get('door')!.word = 'open and creaking';
    g.run(90);
    expect(a.world.objects.get('door')!.word).toBe('open and creaking');
    const b = g.join(2);
    add(b);
    g.run(20);
    expect(b.world.objects.get('door')!.word).toBe('open');
    // What the server alone does to it is told to everybody again.
    g.server.world.objects.get('door')!.word = 'shut';
    g.server.world.replica.touch(door, 'word');
    g.run(60);
    for (const m of [a, b]) expect(m.world.objects.get('door')!.word).toBe('shut');
  });

  it('tells what was done to a copy that is only made for everybody, whoever made it', () => {
    const g = new Game([{ id: 'hero' }]);
    const a = g.join(1);
    const b = g.join(2);
    g.run(6);
    a.world.make(copy(129, [3, 0, 0]), 1, true);
    g.run(20);
    g.server.world.objects.get('spawn-129')!.health = 1;
    g.server.world.replica.touch({ id: 'spawn-129', ref: 259, scene: -1, root: 'spawn-129' }, 'health');
    g.run(20);
    for (const m of [a, b]) expect(m.world.objects.get('spawn-129')!.health).toBe(1);
    // It goes everywhere when it goes on the server.
    g.server.world.take('spawn-129');
    g.run(20);
    for (const m of [a, b]) expect(m.world.objects.has('spawn-129')).toBe(false);
  });

  it('says how long ago something came to be so, also to who comes late or is handed the object', () => {
    const g = new Game([{ id: 'door' }]);
    const a = g.join(1);
    g.run(6);
    g.server.world.objects.get('door')!.word = 'opening';
    g.run(60);
    const [[, , soon]] = a.world.late as [[string, string, number]];
    expect(soon).toBeGreaterThanOrEqual(0);
    expect(soon).toBeLessThan(2 * STEP);
    const b = g.join(2);
    g.run(20);
    const late = b.world.late[0]![2];
    expect(late).toBeGreaterThan(55 * STEP);
    expect(late).toBeLessThan(75 * STEP);
    // The one it is given to has its clock from the server's; the third machine is still told when it was.
    g.server.world.replica.give('door', 1);
    g.run(60);
    const c = g.join(3);
    g.run(20);
    const later = c.world.late[0]![2];
    expect(later).toBeGreaterThan(130 * STEP);
    expect(later).toBeLessThan(165 * STEP);
  });

  it('drops a copy there is no room for, and what is told of it', () => {
    const g = new Game([{ id: 'hero' }]);
    const a = g.join(1);
    a.world.room = false;
    g.run(6);
    g.server.world.make(copy(128), SERVER);
    g.run(20, (m) => {
      if (m.n === SERVER) m.world.objects.get('spawn-128')!.word = `at ${g.steps}`;
    });
    expect(a.world.objects.has('spawn-128')).toBe(false);
    expect(a.world.replica.size).toBe(1);
  });
});
