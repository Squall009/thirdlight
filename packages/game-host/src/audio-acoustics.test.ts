/**
 * Walls and rooms over a fake Web Audio graph: each sound with a place has
 * its own low-pass, which follows what the simulation answers, and goes to
 * the echo of the place it is heard in.
 */
import { describe, expect, it } from 'vitest';

import { createGameAudioOwner, type AudioCommandLike } from './audio';
import { ASKED_AT_ONCE, muffledSettings } from './audio-acoustics';
import { ECHO_ROOMS, echoShares, impulse } from './audio-echo';

type Any = any;

const SPATIAL = { distanceModel: 'linear', refDistance: 2, maxDistance: 30, rolloff: 1 } as const;
const HOUSE = { seconds: 0.8, level: 0.4, enclosed: 0.98, hard: 0.6 };
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A context whose nodes know where they go; a glide arrives at once and is counted. */
function fakeContext() {
  const made: Any[] = [];
  const param = (v: number): Any => {
    const p: Any = { value: v, glides: 0, setTargetAtTime: (to: number) => { p.value = to; p.glides += 1; } };
    return p;
  };
  const node = (kind: string, rest: Any = {}): Any => {
    const n: Any = { kind, to: [] as Any[], connect: (t: Any) => n.to.push(t), disconnect: () => { n.to = []; }, ...rest };
    made.push(n);
    return n;
  };
  const ctx: Any = {
    state: 'running',
    currentTime: 0,
    sampleRate: 1000,
    resume: async () => undefined,
    suspend: async () => undefined,
    close: async () => undefined,
    decodeAudioData: async () => ({ duration: 4, sampleRate: 48000, length: 192000 }),
    createBufferSource: () => node('source', { buffer: null, onended: null, loop: false, playbackRate: param(1), start() {}, stop() {} }),
    createGain: () => node('gain', { gain: param(1) }),
    createBiquadFilter: () => node('filter', { type: '', frequency: param(350), Q: param(1) }),
    createConvolver: () => node('convolver', { buffer: null }),
    createBuffer: (channels: number, length: number) => { const c = Array.from({ length: channels }, () => new Float32Array(length)); return { getChannelData: (i: number) => c[i] }; },
    createPanner: () => node('panner', { panningModel: '', distanceModel: 'linear', refDistance: 1, maxDistance: 1, rolloffFactor: 1, positionX: param(0), positionY: param(0), positionZ: param(0) }),
    destination: { kind: 'destination', to: [] },
  };
  /** The way from a sound's source to each node it reaches, by kind. */
  const wayOf = (s: Any): string[] => {
    const out: string[] = [];
    const walk = (n: Any, way: string): void => {
      if (n.to.length === 0) out.push(way);
      for (const t of n.to) walk(t, `${way} ${t.kind}`);
    };
    walk(s, 'source');
    return out;
  };
  return { ctx, made, wayOf, of: (kind: string) => made.filter((n) => n.kind === kind) };
}

async function ready(views = 1) {
  const f = fakeContext();
  const owner = createGameAudioOwner({ contextFactory: () => f.ctx, maxVoices: 32 });
  owner.registerCue('shot', new Uint8Array([1]));
  await owner.unlock();
  await flush();
  const hear = (at = 0): void => owner.spatialFrame!(Array.from({ length: views }, (_, i) => ({ view: `v${i}`, position: [at + i * 100, 0, 0], rotation: [0, 0, 0, 1] })), () => null);
  hear();
  return { ...f, owner, hear };
}

/** The low-pass of a sound: past its source's gain. */
const filterOf = (source: Any): Any => source.to[0].to[0];

const play = (handle: number, x: number, extra: Partial<Extract<AudioCommandLike, { op: 'play' }>> = {}): AudioCommandLike => ({ op: 'play', stepIndex: 0, handle, assetId: 'shot', bus: 'sfx', volume: 1, loop: true, pitch: 1, fadeIn: 0, position: [x, 0, 0], spatial: SPATIAL, ...extra });

describe('a sound behind a wall', () => {
  it('starts as muffled as its command says, follows what is answered, and says so', async () => {
    const { owner, of } = await ready();
    owner.command!(play(1, 5, { muffled: 0.7 }));
    const filter = filterOf(of('source').at(-1));
    expect(filter.frequency.value).toBeCloseTo(muffledSettings(0.7).frequency);
    expect(filter.frequency.value).toBeLessThan(1500);
    expect(owner.observeAudio!()!.voices[0]).toMatchObject({ muffled: 0.7 });
    owner.surround!(() => ({ rooms: [HOUSE], muffled: [0] }));
    expect(filter.frequency.value).toBe(20000);
    expect(filter.frequency.glides).toBe(1);
    expect(owner.observeAudio!()).toMatchObject({ room: HOUSE, voices: [{ muffled: 0 }] });
    // The same answer again moves nothing.
    owner.surround!(() => ({ rooms: [HOUSE], muffled: [0.001] }));
    expect(filter.frequency.glides).toBe(1);
    owner.dispose();
  });

  it('asks about a few sounds at a time and about each in turn, with one question in the air', async () => {
    const { owner } = await ready();
    for (let h = 1; h <= 10; h += 1) owner.command!(play(h, h));
    const asked: number[] = [];
    const answers: (() => void)[] = [];
    const ask = (a: Any): Promise<Any> => {
      expect(a.sounds.length).toBeLessThanOrEqual(ASKED_AT_ONCE);
      asked.push(...a.sounds.map((s: Any) => s.at[0]));
      return new Promise((r) => answers.push(() => r({ rooms: [HOUSE], muffled: a.sounds.map(() => 0.5) })));
    };
    for (let i = 0; i < 5; i += 1) {
      owner.surround!(ask);
      owner.surround!(ask);
      expect(answers).toHaveLength(i + 1);
      answers[i]!();
      await flush();
    }
    expect(new Set(asked)).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    owner.dispose();
  });

  it('a sound with a muffle of its own keeps it and is not asked about; none of it needs no filter', async () => {
    const { owner, wayOf, of } = await ready();
    owner.command!(play(1, 5, { muffle: 0.4 }));
    owner.command!(play(2, 5, { muffle: 0 }));
    owner.surround!((a) => {
      expect(a.sounds).toEqual([]);
      return { rooms: [HOUSE], muffled: [] };
    });
    expect(owner.observeAudio!()!.voices.map((v) => v.muffled)).toEqual([0.4, 0]);
    expect(wayOf(of('source')[1]).every((w) => !w.startsWith('source gain filter'))).toBe(true);
    owner.dispose();
  });

  it('an audio source is closed until the first answer, and open where nothing can be asked', async () => {
    const { owner, of } = await ready();
    owner.setSpatialLoop!('fire', 'shot', 1, [5, 0, 0], SPATIAL);
    const filter = filterOf(of('source').at(-1));
    expect(filter.frequency.value).toBeCloseTo(300);
    owner.surround!(null);
    expect(filter.frequency.value).toBe(20000);
    owner.dispose();
  });
});

describe('the echo', () => {
  it('a sound with a place goes to it past its panner; one without does not, unless it asks', async () => {
    const { owner, wayOf, of } = await ready();
    owner.command!(play(1, 5));
    owner.command!(play(2, 0, { position: undefined, spatial: undefined } as Any));
    owner.command!(play(3, 0, { position: undefined, spatial: undefined, echo: 1 } as Any));
    const echoes = of('source').map((s) => wayOf(s).filter((w) => w.includes('convolver')));
    expect(echoes.map((e) => e.length)).toEqual([ECHO_ROOMS, 0, ECHO_ROOMS]);
    expect(echoes[0]![0]).toMatch(/^source gain filter gain panner gain gain filter gain convolver/);
    // Under water it is muffled with the effects: through their low-pass.
    expect(echoes[0]![0]).toMatch(/convolver filter gain destination$/);
    owner.dispose();
  });

  it('on a split screen each view has its own place, and a sound changes over with who hears it', async () => {
    const { owner, of } = await ready(2);
    owner.command!(play(1, 5));
    owner.surround!((a) => {
      expect(a.ears).toHaveLength(2);
      return { rooms: [HOUSE, { seconds: 0.2, level: 0, enclosed: 0, hard: 0.6 }], muffled: [0] };
    });
    // Its share, the last gain made for it, goes into the first view's input.
    const send = of('gain').find((g) => g.to[0]?.kind === 'gain' && g.to[0].to[0]?.to.length === ECHO_ROOMS)!;
    const first = send.to[0];
    owner.spatialFrame!([{ view: 'v0', position: [90, 0, 0], rotation: [0, 0, 0, 1] }, { view: 'v1', position: [6, 0, 0], rotation: [0, 0, 0, 1] }], () => null);
    owner.surround!(() => ({ rooms: [HOUSE, HOUSE], muffled: [0] }));
    expect(send.to).toHaveLength(1);
    expect(send.to[0]).not.toBe(first);
    owner.dispose();
  });

  it('is as loud as its bus', async () => {
    const { owner, of } = await ready();
    owner.command!(play(1, 5));
    const input = of('gain').find((g) => g.to[0]?.kind === 'filter' && g.to[0].to.length === ECHO_ROOMS)!;
    owner.setVolume!('sfx', 0.25);
    expect(input.gain.value).toBe(0.25);
    owner.dispose();
  });

  it('a small room, a hall and a street go to different rooms; between two of them to both', () => {
    const loudest = (r: Any): number => echoShares(r).indexOf(Math.max(...echoShares(r)));
    expect(loudest({ seconds: 0.4, level: 0.4, enclosed: 1, hard: 0.6 })).toBe(0);
    expect(loudest({ seconds: 4, level: 0.4, enclosed: 0.9, hard: 0.6 })).toBe(2);
    expect(loudest({ seconds: 2, level: 0.1, enclosed: 0.6, hard: 0.6 })).toBe(3);
    const [a, b] = echoShares({ seconds: 0.69, level: 0.4, enclosed: 1, hard: 0.6 });
    expect(a! ** 2 + b! ** 2).toBeCloseTo(0.16);
    expect(a!).toBeCloseTo(b!, 1);
    expect(echoShares({ seconds: 2, level: 0, enclosed: 0, hard: 0.6 }).every((v) => v === 0)).toBe(true);
  });

  it('an impulse response dies away and is the same in every play', () => {
    for (let which = 0; which < ECHO_ROOMS; which += 1) {
      const a = impulse(which, 0, 8000);
      expect(a).toEqual(impulse(which, 0, 8000));
      expect(a).not.toEqual(impulse(which, 1, 8000));
      const power = (from: number, to: number): number => a.slice(from * a.length, to * a.length).reduce((s, v) => s + v * v, 0);
      expect(power(0, 0.3)).toBeGreaterThan(power(0.7, 1) * 100);
      expect(a.every(Number.isFinite)).toBe(true);
    }
  });
});
