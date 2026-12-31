import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Precompile } from './environment-nodes';
import { FIRST_PICTURE_LATE_MS, PRECOMPILE_STALL_MS, PRECOMPILE_WAIT_MS } from './adapter-types';
import { PrecompileGate, type BackgroundNeed } from './precompile-gate';

/** A precompile settled by hand. */
function job(): { job: Precompile; settle(): void } {
  let settle: () => void = () => undefined;
  const done = new Promise<void>((r) => (settle = r));
  return { job: { done, lastProgressAt: () => performance.now(), aside: (draw) => draw(), release: () => undefined }, settle };
}

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

describe('the precompile gate', () => {
  it('builds each group of a run alone when one of them fails the run', async () => {
    const gate = new PrecompileGate(() => false);
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    gate.holds(() => false, null);
    gate.presented();
    const [good, bad] = [[{ n: 1 }], [{ n: 2 }]];
    const ran: unknown[][] = [];
    const compile = (objects: unknown[]): Precompile => {
      ran.push(objects);
      return { ...job().job, done: objects.includes(bad[0]) ? Promise.reject(new Error('gone')) : Promise.resolve() };
    };
    const told: unknown[] = [];
    gate.wantBackground([good] as never, (ok) => void told.push(['good', ok]));
    gate.wantBackground([bad] as never, (ok) => void told.push(['bad', ok]));
    for (let i = 0; i < 12 && !gate.idle(); i += 1) {
      gate.holds(() => false, compile as never);
      await flush();
    }
    expect(gate.idle()).toBe(true);
    expect(ran[0]).toHaveLength(2);
    expect(ran.slice(1).every((g) => g.length === 1)).toBe(true);
    expect(told).toContainEqual(['good', true]);
    expect(told).toContainEqual(['bad', false]);
    expect(told).toHaveLength(2);
  });

  it('holds no frame for what arrives once frames are presented: built meanwhile, what a draw waits for first', async () => {
    const gate = new PrecompileGate(() => false);
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    expect(gate.holds(() => false, null)).toBe(false);
    gate.presented();
    const [arriving, awaited] = [[{ n: 1 }], [{ n: 2 }]];
    const ran: unknown[] = [];
    const jobs = [job(), job()];
    const compile = (objects: unknown): Precompile => jobs[ran.push(objects) - 1]!.job;
    const built: unknown[] = [];
    gate.wantGroups([arriving] as never);
    gate.wantBackground([awaited] as never, () => void built.push(awaited), 'missing');
    expect(gate.idle()).toBe(false);
    expect(gate.holds(() => false, compile as never)).toBe(false);
    expect(ran).toEqual([awaited]);
    jobs[0]!.settle();
    await flush();
    expect(built).toEqual([awaited]);
    expect(gate.holds(() => false, compile as never)).toBe(false);
    expect(ran).toEqual([awaited, arriving]);
    jobs[1]!.settle();
    await flush();
    expect(gate.idle()).toBe(true);
  });

  it('builds what the picture lacks before what is kept from it, and that before the rest: those of one need together, first come first', async () => {
    let unseen = false;
    const gate = new PrecompileGate(() => false, () => false, () => undefined, () => unseen);
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    gate.holds(() => false, null);
    gate.presented();
    const ran: string[][] = [];
    const compile = (objects: { name: string }[]): Precompile => (ran.push(objects.map((o) => o.name)), { ...job().job, done: Promise.resolve() });
    const shadows = (objects: { name: string }[]): Precompile => compile(objects);
    const want = (need: BackgroundNeed, ...names: string[]): void => gate.wantBackground(names.map((name) => [{ name }]) as never, undefined, need);
    const frame = async (): Promise<void> => {
      gate.holds(() => false, compile as never, shadows as never);
      await flush();
    };
    const toTheEnd = async (): Promise<string[][]> => {
      for (let i = 0; i < 20 && !gate.idle(); i += 1) await frame();
      return ran.splice(0);
    };
    want('ahead', 'spark', 'smoke');
    want('kept', 'crate');
    want('missing', 'sleeve');
    want('missing', 'glass', 'wire');
    want('kept', 'fern');
    expect(await toTheEnd()).toEqual([['sleeve', 'glass', 'wire'], ['crate', 'fern'], ['spark', 'smoke']]);
    // A shadow's turn comes as it was handed, but never before what the picture lacks.
    gate.wantShadows([[{ name: 'shadow' }]] as never, true);
    want('kept', 'crate');
    want('missing', 'sleeve');
    expect(await toTheEnd()).toEqual([['sleeve'], ['shadow'], ['crate']]);
    // No picture is seen: all of it at once, the most urgent first.
    unseen = true;
    want('ahead', 'spark');
    want('missing', 'sleeve');
    want('kept', 'crate');
    expect(await toTheEnd()).toEqual([['sleeve', 'crate', 'spark']]);
  });

  it('asks for a frame each time something was built while frames present: a view that draws only when asked goes on to the end', async () => {
    // Its next frame, once it was asked for one.
    let asked = 0;
    const gate = new PrecompileGate(() => false, () => false, () => void (asked += 1));
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    gate.holds(() => false, null);
    gate.presented();
    // The first picture's own wait asks for nothing: a held frame is asked for again by whoever skipped it.
    expect(asked).toBe(0);
    const made: (() => void)[] = [];
    const broken = { n: 0 };
    const compile = (objects: readonly unknown[]): Precompile => {
      if (objects.includes(broken)) throw new Error('no program');
      return { ...job().job, done: Promise.resolve() };
    };
    const shadows = (): Precompile => ({ ...compile([]), pipelines: new Promise<void>((r) => void made.push(r)) });
    const told: string[] = [];
    for (const [name, object] of [['first', { n: 1 }], ['broken', broken], ['second', { n: 2 }]] as const) gate.wantBackground([[object]] as never, () => void told.push(name), 'ahead', true);
    gate.wantShadows([[{ n: 3 }]] as never, true, () => void told.push('shadow'));
    // One frame is asked for when they are handed; from there on each is asked for by what was built.
    let frames = 0;
    for (asked = 1; asked > 0 && frames < 20; frames += 1) {
      asked = 0;
      gate.holds(() => false, compile as never, shadows as never);
      await flush();
      if (made.length > 0 && asked === 0) {
        made.pop()!();
        await flush();
      }
    }
    expect(told).toEqual(['first', 'broken', 'second', 'shadow']);
    expect(gate.idle()).toBe(true);
    expect(frames).toBeLessThan(20);
  });

  it('compiles a group handed alone by itself, as it was handed, among those that share a run', async () => {
    const gate = new PrecompileGate(() => false);
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    gate.holds(() => false, null);
    gate.presented();
    const groups = [[{ n: 1 }], [{ n: 2 }], [{ n: 3 }], [{ n: 4 }], [{ n: 5 }]];
    const [a, b, alone, c, d] = groups;
    const ran: unknown[] = [];
    const compile = (objects: unknown): Precompile => (ran.push(objects), { ...job().job, done: Promise.resolve() });
    const done: unknown[] = [];
    gate.wantBackground([a, b] as never, () => void done.push('others'));
    gate.wantBackground([alone] as never, () => void done.push('alone'), 'ahead', true);
    gate.wantBackground([c, d] as never, () => void done.push('others'));
    for (let i = 0; i < 12 && !gate.idle(); i += 1) {
      gate.holds(() => false, compile as never);
      await flush();
    }
    expect(ran).toEqual([[...a!, ...b!], alone, [...c!, ...d!]]);
    // The very list that was handed: whoever asked for it knows it by that.
    expect(ran[1]).toBe(alone);
    expect(done).toEqual(['others', 'others', 'alone', 'others', 'others']);
  });

  it('reports a shadow group once the pipelines it left to the device are there: meanwhile frames present and the next group is built', async () => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const gate = new PrecompileGate(() => false);
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    gate.holds(() => false, null);
    gate.presented();
    const made: (() => void)[] = [];
    const ran: unknown[] = [];
    const told: unknown[] = [];
    const shadows = (objects: unknown): Precompile => {
      ran.push(objects);
      return { ...job().job, done: Promise.resolve(), pipelines: new Promise<void>((r) => void made.push(r)) };
    };
    const [one, two, never] = [[{ n: 1 }], [{ n: 2 }], [{ n: 3 }]];
    for (const g of [one, two, never]) gate.wantShadows([g] as never, true, (ok) => void told.push([g, ok]));
    for (let i = 0; i < 3; i += 1) {
      expect(gate.running(now)).toBe(false);
      expect(gate.holds(() => false, () => job().job, shadows as never)).toBe(false);
      await flush();
    }
    expect(ran).toEqual([one, two, never]);
    expect(told).toEqual([]);
    expect(gate.idle()).toBe(false);
    made[1]!();
    await flush();
    expect(told).toEqual([[two, true]]);
    made[0]!();
    await flush();
    expect(told).toEqual([[two, true], [one, true]]);
    expect(gate.idle()).toBe(false);
    // One the device never answers for is waited for as long as any precompile, no longer.
    now += PRECOMPILE_WAIT_MS;
    expect(gate.running(now)).toBe(false);
    expect(told.at(-1)).toEqual([never, true]);
    expect(gate.idle()).toBe(true);
    made[2]!();
    await flush();
    expect(told).toHaveLength(3);
    vi.restoreAllMocks();
  });

  describe('a group given up on while frames present', () => {
    /** Frames present; each compile is one of `runs`, in the order they were started, and moves only when it is settled by hand. */
    async function presenting() {
      vi.useFakeTimers({ toFake: ['performance'], now: 0 });
      let asked = 0;
      const gate = new PrecompileGate(() => false, () => false, () => void (asked += 1));
      const start = job();
      gate.holds(() => false, () => start.job);
      start.settle();
      await flush();
      gate.holds(() => false, null);
      gate.presented();
      const runs: { readonly names: string[]; released: boolean; settle(): void; fail(): void }[] = [];
      const compile = (objects: { name: string }[]): Precompile => {
        const run = { names: objects.map((o) => o.name), released: false, settle: () => undefined as void, fail: () => undefined as void };
        const done = new Promise<void>((resolve, reject) => {
          run.settle = resolve;
          run.fail = () => reject(new Error('refused'));
        });
        const startedAt = performance.now();
        runs.push(run);
        return { done, lastProgressAt: () => startedAt, aside: (draw) => draw(), release: () => void (run.released = true) };
      };
      const told: string[] = [];
      const want = (name: string, alone = true): void => gate.wantBackground([[{ name }]] as never, (ok) => void told.push(`${name} ${ok ? 'there' : 'not there'}`), 'ahead', alone);
      const frame = async (ms: number): Promise<boolean> => {
        vi.advanceTimersByTime(ms);
        const held = gate.holds(() => false, compile as never);
        await flush();
        return held;
      };
      return { gate, runs, told, want, frame, asked: () => asked };
    }

    it('is reported once its programs are there all the same: the groups after it do not wait for it, nor does the gate', async () => {
      const g = await presenting();
      g.want('slow');
      g.want('next');
      expect(await g.frame(16)).toBe(false);
      expect(await g.frame(PRECOMPILE_STALL_MS - 1)).toBe(false);
      expect(g.runs.map((r) => r.names)).toEqual([['slow']]);
      expect(await g.frame(1)).toBe(false);
      expect(g.runs.map((r) => [r.names, r.released])).toEqual([[['slow'], true], [['next'], false]]);
      g.runs[1]!.settle();
      await flush();
      expect(g.told).toEqual(['next there']);
      expect(g.gate.idle()).toBe(true);
      const asked = g.asked();
      g.runs[0]!.settle();
      await flush();
      expect(g.told).toEqual(['next there', 'slow there']);
      expect(g.asked(), 'a view that draws only when asked shows it too').toBe(asked + 1);
      expect(g.gate.diagnostics()?.gaveUp).toBe(1);
      await g.frame(PRECOMPILE_WAIT_MS);
      expect(g.told, 'told once').toHaveLength(2);
    });

    it('is reported as not there where its programs never come, one wait after it was begun', async () => {
      const g = await presenting();
      g.want('never');
      await g.frame(16);
      await g.frame(PRECOMPILE_STALL_MS);
      await g.frame(PRECOMPILE_WAIT_MS - PRECOMPILE_STALL_MS - 1);
      expect(g.told).toEqual([]);
      await g.frame(1);
      expect(g.told).toEqual(['never not there']);
      g.runs[0]!.settle();
      await flush();
      expect(g.told).toHaveLength(1);
    });

    it('of several built in one run is built again alone where the run fails after all', async () => {
      const g = await presenting();
      g.want('good', false);
      g.want('bad', false);
      await g.frame(16);
      await g.frame(PRECOMPILE_STALL_MS);
      expect(g.runs.map((r) => r.names)).toEqual([['good', 'bad']]);
      g.runs[0]!.fail();
      await flush();
      expect(g.told).toEqual([]);
      await g.frame(16);
      g.runs[1]!.settle();
      await flush();
      await g.frame(16);
      g.runs[2]!.fail();
      await flush();
      expect(g.runs.slice(1).map((r) => r.names)).toEqual([['good'], ['bad']]);
      expect(g.told).toEqual(['good there', 'bad not there']);
    });

    it('is forgotten with a lost device', async () => {
      const g = await presenting();
      g.want('slow');
      await g.frame(16);
      await g.frame(PRECOMPILE_STALL_MS);
      g.gate.restart();
      g.runs[0]!.settle();
      await flush();
      await g.frame(PRECOMPILE_WAIT_MS);
      expect(g.told).toEqual([]);
    });
  });

  describe('what a start\'s compiles leave to the device', () => {
    /** Each compile is through at once but for its pipelines, which the device makes when the test says so. */
    function starting() {
      vi.useFakeTimers({ toFake: ['performance'], now: 0 });
      const gate = new PrecompileGate(() => false);
      const ran: string[] = [];
      const made: (() => void)[] = [];
      let movedAt = 0;
      const compile = (objects?: { name: string }[]): Precompile => {
        const names = objects?.map((o) => o.name).join('+') ?? 'start';
        ran.push(names);
        if (names === 'broken') throw new Error('no program');
        movedAt = performance.now();
        const pipelines = new Promise<void>((r) => void made.push(() => ((movedAt = performance.now()), r())));
        return { done: Promise.resolve(), lastProgressAt: () => movedAt, aside: (draw) => draw(), release: () => undefined, pipelines };
      };
      const told: string[] = [];
      const says = (name: string) => (ok: boolean) => void told.push(`${name} ${ok ? 'there' : 'not there'}`);
      const want = (name: string): void => gate.wantGroups([[{ name }]] as never, says(name));
      const wantShadow = (name: string): void => gate.wantShadows([[{ name }]] as never, false, says(name));
      const frame = async (ms = 16): Promise<boolean> => {
        vi.advanceTimersByTime(ms);
        const held = gate.holds(() => false, compile as never, compile as never);
        await flush();
        return held;
      };
      return { gate, ran, made, told, want, wantShadow, frame };
    }

    it('is made while the next one is built, and the first picture waits for the last of it', async () => {
      const g = starting();
      g.want('ground');
      g.gate.wantBackground([[{ name: 'spark' }]] as never);
      for (const ran of [['start'], ['start', 'ground'], ['start', 'ground', 'character']]) {
        expect(await g.frame()).toBe(true);
        expect(g.ran).toEqual(ran);
        // Handed once the ground's is on its way: a compile of its own.
        if (ran.length === 2) g.want('character');
      }
      // Nothing is begun beside it that no picture waits for.
      expect(await g.frame()).toBe(true);
      expect(g.ran).toHaveLength(3);
      expect([g.told, g.gate.idle()]).toEqual([[], false]);
      g.made[2]!();
      await flush();
      expect(g.told).toEqual(['character there']);
      g.made[0]!();
      expect(await g.frame()).toBe(true);
      g.made[1]!();
      await flush();
      expect(g.told).toEqual(['character there', 'ground there']);
      expect(g.gate.takeSettled()?.ms).toBeGreaterThan(0);
      expect(await g.frame()).toBe(false);
      expect(g.ran.at(-1)).toBe('spark');
    });

    it('comes ahead of what no picture waits for, though that was handed first, and is waited for beside one that cannot be built', async () => {
      const g = starting();
      g.gate.wantBackground([[{ name: 'spark' }]] as never);
      g.wantShadow('shadow of the grass');
      expect(await g.frame()).toBe(true);
      expect(await g.frame()).toBe(true);
      expect(g.ran).toEqual(['start', 'shadow of the grass']);
      g.want('broken');
      expect(await g.frame()).toBe(true);
      expect(g.told).toEqual(['broken not there']);
      for (const there of g.made) there();
      await flush();
      expect(g.told).toEqual(['broken not there', 'shadow of the grass there']);
      // Begun once nothing holds the picture; what comes before that picture is out has it wait after all.
      expect(await g.frame()).toBe(false);
      expect(g.ran.at(-1)).toBe('spark');
      const late = starting();
      late.gate.wantBackground([[{ name: 'spark' }]] as never);
      await late.frame();
      late.made[0]!();
      await flush();
      vi.advanceTimersByTime(16);
      const spark = job();
      expect(late.gate.holds(() => false, () => spark.job)).toBe(false);
      late.want('character');
      expect(await late.frame()).toBe(true);
      expect(late.ran).toEqual(['start']);
      spark.settle();
      await flush();
      expect(await late.frame()).toBe(true);
      expect(late.ran).toEqual(['start', 'character']);
    });

    it('is waited for as long as it moves, no longer', async () => {
      const g = starting();
      g.want('ground');
      expect(await g.frame()).toBe(true);
      expect(await g.frame()).toBe(true);
      expect(await g.frame(PRECOMPILE_STALL_MS - 100)).toBe(true);
      g.made[0]!();
      await flush();
      expect(await g.frame(PRECOMPILE_STALL_MS - 100)).toBe(true);
      expect(await g.frame(PRECOMPILE_STALL_MS)).toBe(false);
      expect(g.told).toEqual(['ground there']);
      expect(g.gate.diagnostics()?.gaveUp).toBe(1);
    });
  });

  it('waits for what is kept from the first picture where it comes with the start or right after, not for all that streams in', async () => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const gate = new PrecompileGate(() => false);
    const start = job();
    now += 60_000;
    expect(gate.awaitsHidden(), 'the start is still to come').toBe(true);
    gate.holds(() => false, () => start.job);
    now += 60_000;
    expect(gate.awaitsHidden(), 'it runs').toBe(true);
    start.settle();
    await flush();
    now += 60_000;
    expect(gate.awaitsHidden(), 'the first frame after it').toBe(true);
    now += FIRST_PICTURE_LATE_MS - 1;
    expect(gate.awaitsHidden()).toBe(true);
    now += 1;
    expect(gate.awaitsHidden()).toBe(false);
    // A lost device starts anew.
    gate.restart();
    expect(gate.awaitsHidden()).toBe(true);
    gate.presented();
    expect(gate.awaitsHidden()).toBe(false);
    vi.restoreAllMocks();
  });

  it('says of a group it gives up on before its turn that it is not there', async () => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const gate = new PrecompileGate(() => false);
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    const told: string[] = [];
    const want = (name: string): void => gate.wantGroups([[{ name }]] as never, (ok) => void told.push(`${name} ${ok ? 'there' : 'not there'}`));
    want('one');
    const one = job();
    gate.holds(() => false, () => one.job);
    want('two');
    now += PRECOMPILE_WAIT_MS - 1;
    one.settle();
    await flush();
    now += 1;
    expect(gate.holds(() => false, () => job().job)).toBe(false);
    expect(told).toEqual(['one there', 'two not there']);
    vi.restoreAllMocks();
  });

  it('builds nothing for what left the scene before its turn, and says so; what never was in a scene is built', async () => {
    const gate = new PrecompileGate(() => false);
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    gate.holds(() => false, null);
    gate.presented();
    const scene = new THREE.Scene();
    const hand = new THREE.Group();
    scene.add(hand);
    const mesh = (name: string, parent: THREE.Object3D | null): THREE.Mesh => {
      const m = new THREE.Mesh();
      m.name = name;
      parent?.add(m);
      return m;
    };
    const [stays, alone, half, shadow] = [mesh('stays', scene), mesh('alone', null), mesh('half', scene), mesh('shadow', hand)];
    const gun = mesh('gun', hand);
    const told: string[] = [];
    const say = (name: string) => (ok: boolean): void => void told.push(`${name} ${ok ? 'built' : 'not built'}`);
    const built: string[] = [];
    const compile = (objects?: readonly THREE.Object3D[]): Precompile => {
      built.push(...(objects ?? []).map((o) => o.name));
      return { ...job().job, done: Promise.resolve() };
    };
    gate.wantBackground([[gun]], say('gun'), 'ahead', true);
    gate.wantBackground([[stays]], say('stays'));
    gate.wantBackground([[half, mesh('its other half', hand)]], say('half'));
    gate.wantBackground([[alone]], say('alone'));
    gate.wantShadows([[shadow]], true, say('shadow'));
    scene.remove(hand);
    for (let i = 0; i < 12 && !gate.idle(); i += 1) {
      gate.holds(() => false, compile, compile);
      await flush();
    }
    expect(gate.idle()).toBe(true);
    expect(built.sort()).toEqual(['alone', 'half', 'stays']);
    expect(told.sort()).toEqual(['alone built', 'gun not built', 'half built', 'shadow not built', 'stays built']);
  });

  it('holds the first present for start content that arrives while the start compile runs', async () => {
    const gate = new PrecompileGate(() => false);
    const j = job();
    let held = false;
    // No content to wait for yet: the start's compile begins and the frame waits for it.
    expect(gate.holds(() => held, () => j.job)).toBe(true);
    held = true;
    j.settle();
    await flush();
    // The compile settled, but content came meanwhile: the first present still waits for it.
    expect(gate.holds(() => held, () => job().job)).toBe(true);
    held = false;
    expect(gate.holds(() => held, () => job().job)).toBe(false);
    // Once presented, later content never holds a frame.
    held = true;
    expect(gate.holds(() => held, () => job().job)).toBe(false);
  });

  it('says the start waits for its content while it does, not once it came or the wait ran out', () => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const gate = new PrecompileGate(() => false);
    let held = true;
    expect(gate.startWaits(() => held)).toBe(true);
    held = false;
    expect(gate.startWaits(() => held)).toBe(false);
    held = true;
    gate.holds(() => held, () => job().job);
    now += PRECOMPILE_WAIT_MS + 1;
    expect(gate.startWaits(() => held)).toBe(false);
    vi.restoreAllMocks();
  });

  it('builds what the first picture waits for as one compile, each group told of its own; alone where one of them cannot be built', async () => {
    const gate = new PrecompileGate(() => false);
    const [ground, broken, character] = [[{ n: 1 }], [{ n: 2 }], [{ n: 3 }, { n: 4 }]];
    const ran: unknown[] = [];
    const compile = (objects?: readonly unknown[]): Precompile => {
      ran.push(objects ?? 'start');
      return { ...job().job, done: objects?.includes(broken[0]) === true ? Promise.reject(new Error('no program')) : Promise.resolve() };
    };
    const told: unknown[] = [];
    // Handed over many frames, while the start's models came in.
    for (const g of [ground, character]) gate.wantGroups([g] as never, (ok) => void told.push([g, ok]));
    const frames = async (): Promise<void> => {
      for (let i = 0; i < 12 && !gate.idle(); i += 1) {
        gate.holds(() => false, compile as never);
        await flush();
      }
    };
    await frames();
    expect(ran).toEqual(['start', [...ground, ...character]]);
    expect(told).toEqual([[ground, true], [character, true]]);
    ran.length = told.length = 0;
    for (const g of [ground, broken]) gate.wantGroups([g] as never, (ok) => void told.push([g, ok]));
    await frames();
    expect(ran).toEqual([[...ground, ...broken], ground, broken]);
    expect(told).toEqual([[ground, true], [broken, false]]);
  });

  it('chains queued held groups and non-presenting shadow groups while chain() is true, preserves the first startedAt in takeSettled(), and stops on false or restart()', async () => {
    vi.useFakeTimers();
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const gate = new PrecompileGate(() => false);
    const events: string[] = [];
    const jobs: { settle(): void }[] = [];
    const compile = (objects?: readonly unknown[]): Precompile => {
      events.push(objects === undefined ? 'start' : `group:${objects.length}`);
      const j = job();
      jobs.push(j);
      return j.job;
    };
    const shadows = (objects: readonly unknown[]): Precompile => {
      events.push(`shadow:${objects.length}`);
      const j = job();
      jobs.push(j);
      return j.job;
    };
    let canChain = true;
    // More than one compile takes: they are two.
    const g1 = Array.from({ length: 64 }, () => ({}));
    const g2 = [{}, {}];
    const s1 = [{}];
    const s2 = [{}];
    const bg = [{}];
    gate.wantGroups([g1, g2] as never);
    gate.wantShadows([s1] as never, false);
    gate.wantShadows([s2] as never, true);
    gate.wantBackground([bg] as never);
    // Initial call starts the start compile.
    expect(gate.holds(() => false, compile as never, shadows as never, () => canChain)).toBe(true);
    expect(events).toEqual(['start']);
    // Settling start chains group 1 -> group 2 -> non-presenting shadow 1 without extra holds() calls.
    now = 120;
    jobs.shift()!.settle();
    await flush();
    await vi.runOnlyPendingTimersAsync();
    expect(events).toEqual(['start', 'group:64']);
    now = 135;
    jobs.shift()!.settle();
    await flush();
    await vi.runOnlyPendingTimersAsync();
    expect(events).toEqual(['start', 'group:64', 'group:2']);
    now = 155;
    jobs.shift()!.settle();
    await flush();
    await vi.runOnlyPendingTimersAsync();
    expect(events).toEqual(['start', 'group:64', 'group:2', 'shadow:1']);
    // Completing the last held shadow does not chain the presenting shadow or background group.
    now = 170;
    jobs.shift()!.settle();
    await flush();
    await vi.runOnlyPendingTimersAsync();
    expect(events).toEqual(['start', 'group:64', 'group:2', 'shadow:1']);
    // takeSettled preserves the first run's startedAt (100) through the final settle (170).
    expect(gate.takeSettled()).toEqual({ startedAt: 100, ms: 70 });
    expect(gate.takeSettled()).toBeNull();
    // Stops chaining when chain() becomes false.
    gate.wantGroups([g1, g2] as never);
    canChain = false;
    expect(gate.holds(() => false, compile as never, shadows as never, () => canChain)).toBe(true);
    now = 200;
    jobs.shift()!.settle();
    await flush();
    await vi.runOnlyPendingTimersAsync();
    expect(events).toEqual(['start', 'group:64', 'group:2', 'shadow:1', 'group:64']);
    // restart() clears a pending chain timer and resets settled state.
    canChain = true;
    gate.wantGroups([g2] as never);
    expect(gate.holds(() => false, compile as never, shadows as never, () => canChain)).toBe(true);
    now = 220;
    jobs.shift()!.settle();
    await flush();
    gate.restart();
    await vi.runOnlyPendingTimersAsync();
    // (What the chain left waiting is built with it.)
    expect(events).toEqual(['start', 'group:64', 'group:2', 'shadow:1', 'group:64', 'group:4']);
    expect(gate.takeSettled()).toBeNull();
    vi.restoreAllMocks();
  });

  /** A gate whose frames present, and whether what will be in the picture comes in unseen. */
  const presenting = async (): Promise<{ gate: PrecompileGate; now: { unseen: boolean } }> => {
    const now = { unseen: false };
    const gate = new PrecompileGate(() => false, () => true, undefined, () => now.unseen);
    const start = job();
    gate.holds(() => false, () => start.job);
    start.settle();
    await flush();
    gate.holds(() => false, null);
    gate.presented();
    return { gate, now };
  };

  it('holds the frames nobody sees for a change of the scene, as before the first picture, and lets them go once they are seen', async () => {
    const { gate, now } = await presenting();
    const ran: unknown[] = [];
    const whole = job();
    const compile = (objects: unknown, reason: unknown): Precompile => (ran.push([objects, reason]), whole.job);
    const holds = (): boolean => gate.holds(() => false, compile as never);
    // Seen: the frames go on with the programs they have.
    gate.turned();
    gate.arrived();
    expect([gate.goesOn(), holds(), ran]).toEqual([true, false, []]);
    now.unseen = true;
    gate.turned();
    gate.arrived();
    expect([gate.goesOn(), gate.presents(), holds(), ran]).toEqual([false, true, true, [[undefined, 'scene']]]);
    expect([holds(), gate.active()]).toEqual([true, true]);
    // The screen goes before all of it is there: the rest is built beside the frames.
    now.unseen = false;
    expect([holds(), gate.active(), gate.idle()]).toEqual([false, false, false]);
    whole.settle();
    await flush();
    expect([holds(), gate.idle(), ran.length]).toEqual([false, true, 1]);
  });

  it('builds what comes in unseen in long runs, one behind the other without a frame between them', async () => {
    const { gate, now } = await presenting();
    const ran: number[] = [];
    const compile = (objects: unknown[]): Precompile => (ran.push(objects.length), { ...job().job, done: Promise.resolve() });
    const goOn = async (): Promise<void> => {
      for (let i = 0; i < 10; i += 1) await new Promise((go) => setTimeout(go, 0));
    };
    const some = (n: number): never => Array.from({ length: n }, (_, i) => [{ i }]) as never;
    gate.wantBackground(some(80));
    const frame = (): boolean => gate.holds(() => false, compile as never, null, () => now.unseen);
    // Seen: a short run a frame.
    expect(frame()).toBe(false);
    await goOn();
    expect(ran).toHaveLength(1);
    const short = ran[0]!;
    expect(short).toBeLessThan(10);
    now.unseen = true;
    expect(frame()).toBe(false);
    await goOn();
    expect(ran).toEqual([short, 64, 80 - 64 - short]);
    expect(gate.idle()).toBe(true);
    // One that is to be built by itself is; and none goes on by itself once the picture is seen.
    gate.wantBackground(some(1), () => void (now.unseen = false), 'ahead', true);
    gate.wantBackground(some(2));
    frame();
    await goOn();
    expect(ran.slice(3)).toEqual([1]);
    expect(gate.idle()).toBe(false);
  });

  it('bumps generation and passes false to group done callbacks when a compile throws or rejects', async () => {
    const gate = new PrecompileGate(() => false);
    // Complete the initial 'start' compile so queued background groups run next.
    const start = job();
    expect(gate.holds(() => false, () => start.job)).toBe(true);
    start.settle();
    await flush();
    expect(gate.holds(() => false, () => job().job)).toBe(false);

    const g0 = gate.generation();
    const bg1 = [{}];
    const done1: boolean[] = [];
    gate.wantBackground([bg1] as never, (ok) => done1.push(ok));
    expect(gate.holds(() => false, () => {
      throw new Error('sync boom');
    })).toBe(false);
    expect(gate.generation()).toBe(g0 + 1);
    expect(done1).toEqual([false]);

    const g1 = gate.generation();
    const bg2 = [{}];
    const done2: boolean[] = [];
    let rejectJob!: (err: unknown) => void;
    const failing: Precompile = {
      done: new Promise<void>((_, rej) => {
        rejectJob = rej;
      }),
      lastProgressAt: () => performance.now(),
      aside: (draw) => draw(),
      release: () => undefined,
    };
    gate.wantBackground([bg2] as never, (ok) => done2.push(ok));
    expect(gate.holds(() => false, () => failing)).toBe(false);
    rejectJob(new Error('async boom'));
    await flush();
    expect(gate.generation()).toBe(g1 + 1);
    expect(done2).toEqual([false]);
    expect(gate.diagnostics()?.failed).toBe(2);
  });
});
