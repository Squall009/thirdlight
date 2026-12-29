/**
 * More sounds than voices, over a fake Web Audio graph: the audio sources and
 * the script sounds that are loudest where the game is heard from play, the
 * others wait or are left out.
 */
import { describe, expect, it } from 'vitest';

import { createGameAudioOwner, type AudioCommandLike } from './audio';
import { AUDIO_LOOP_VOICES } from './audio-loops';

type Any = any;

const SPATIAL = { distanceModel: 'linear', refDistance: 2, maxDistance: 30, rolloff: 1 } as const;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A context whose sources end when their stop time has come (`to` moves its clock). */
function fakeContext() {
  const sources: Any[] = [];
  const param = (v: number): Any => ({ value: v });
  const ctx: Any = {
    state: 'running',
    currentTime: 0,
    resume: async () => undefined,
    suspend: async () => undefined,
    close: async () => undefined,
    decodeAudioData: async () => ({ duration: 4, sampleRate: 48000, length: 192000 }),
    createBufferSource: () => {
      const s: Any = { buffer: null, onended: null, loop: false, playbackRate: param(1), from: null, end: null, over: false, connect() {}, start(_when?: number, offset = 0) { s.from = offset; }, stop(when = ctx.currentTime) { s.end = when; } };
      sources.push(s);
      return s;
    },
    createGain: () => ({ gain: param(1), connect() {}, disconnect() {} }),
    createPanner: () => ({ panningModel: '', distanceModel: 'linear', refDistance: 1, maxDistance: 1, rolloffFactor: 1, positionX: param(0), positionY: param(0), positionZ: param(0), connect() {}, disconnect() {} }),
    destination: { connect() {} },
  };
  const to = (t: number): void => {
    ctx.currentTime = t;
    for (const s of sources) {
      if (s.over || s.end === null || s.end > t) continue;
      s.over = true;
      s.onended?.();
    }
  };
  return { ctx, sources, to, live: () => sources.filter((s) => s.end === null).length };
}

async function ready(maxVoices = 2) {
  const f = fakeContext();
  const owner = createGameAudioOwner({ contextFactory: () => f.ctx, maxVoices });
  for (const id of ['fire', 'shot', 'line']) owner.registerCue(id, new Uint8Array([1]));
  await owner.unlock();
  await flush();
  const hear = (x: number, objects: Record<string, readonly number[]> = {}): void => owner.spatialFrame!([{ view: 'main', position: [x, 0, 0], rotation: [0, 0, 0, 1] }], (id) => objects[id] ?? null);
  return { ...f, owner, hear };
}

const play = (handle: number, x: number, extra: Partial<Extract<AudioCommandLike, { op: 'play' }>> = {}): AudioCommandLike => ({ op: 'play', stepIndex: 0, handle, assetId: 'shot', bus: 'sfx', volume: 1, loop: false, pitch: 1, fadeIn: 0, position: [x, 0, 0], spatial: SPATIAL, ...extra });

describe('more audio sources than voices', () => {
  /** 23 fires in a row, 10 m apart, told in the scene's order as the host does each frame. */
  const fires = (owner: Any): void => {
    for (let i = 0; i < 23; i += 1) owner.setSpatialLoop(`fire-${i}`, 'fire', 1, [i * 10, 0, 0], SPATIAL);
  };

  it('those beside the listener play, wherever they stand in the scene', async () => {
    const { owner, hear, live } = await ready();
    hear(220);
    fires(owner);
    hear(220);
    const on = Object.keys(owner.loops!());
    expect(on).toHaveLength(AUDIO_LOOP_VOICES);
    expect(on).toEqual(expect.arrayContaining(['fire-20', 'fire-21', 'fire-22']));
    expect(live()).toBe(AUDIO_LOOP_VOICES);
    expect(owner.report!().playing).toMatchObject({ loops: AUDIO_LOOP_VOICES, loopsWaiting: 7 });
    // Back at the other end, the first ones have their voices again.
    hear(0);
    expect(Object.keys(owner.loops!())).toEqual(expect.arrayContaining(['fire-0', 'fire-1', 'fire-2']));
    owner.dispose();
  });

  it('a standing listener changes nothing: no voice is started or stopped again', async () => {
    const { owner, hear, sources } = await ready();
    for (let i = 0; i < 5; i += 1) {
      hear(115);
      fires(owner);
    }
    const made = sources.length;
    for (let i = 0; i < 20; i += 1) {
      hear(115);
      fires(owner);
    }
    expect(sources.length).toBe(made);
    owner.dispose();
  });

  it('a loop that waited plays on where it would be by now', async () => {
    const { owner, hear, sources, to } = await ready();
    hear(0);
    fires(owner);
    to(1);
    hear(220);
    to(5.5);
    const before = sources.length;
    hear(0);
    const again = sources.slice(before).map((s) => s.from);
    expect(again.length).toBeGreaterThan(0);
    // 5.5 s into a 4 s file.
    for (const from of again) expect(from).toBeCloseTo(1.5);
    owner.dispose();
  });

  it('switching a playing one off gives its voice to one that waits', async () => {
    const { owner, hear } = await ready();
    hear(0);
    fires(owner);
    owner.setLoop!('fire-0', null, 0);
    hear(170);
    expect(owner.report!().playing).toMatchObject({ loops: AUDIO_LOOP_VOICES, loopsWaiting: 6 });
    owner.dispose();
  });
});

describe('more script sounds than voices', () => {
  const handles = (owner: Any): number[] => owner.observeAudio().voices.filter((v: Any) => v.state === 'playing').map((v: Any) => v.handle);

  it('a shot beside the player takes the voice of the most distant one', async () => {
    const { owner, hear } = await ready();
    hear(0);
    owner.command!(play(1, 20));
    owner.command!(play(2, 25));
    owner.command!(play(3, 1));
    expect(handles(owner)).toEqual([1, 3]);
    expect(owner.report!().skipped).toEqual({ voice_cap: 1 });
    owner.dispose();
  });

  it('a sound about as loud, or quieter, is dropped', async () => {
    const { owner, hear } = await ready();
    hear(0);
    owner.command!(play(1, 5));
    owner.command!(play(2, 5));
    owner.command!(play(3, 4));
    owner.command!(play(4, 28));
    expect(handles(owner)).toEqual([1, 2]);
    owner.dispose();
  });

  it('a sound on an object is judged where the object is, from its first moment', async () => {
    const { owner, hear } = await ready();
    hear(0, { gun: [29, 0, 0] });
    owner.command!(play(1, 5));
    owner.command!(play(2, 5));
    // Its offset alone would put it in the player's ear.
    owner.command!(play(3, 0, { entityId: 'gun' }));
    expect(handles(owner)).toEqual([1, 2]);
    owner.dispose();
  });

  it('dialogue always gets a voice and keeps it', async () => {
    const { owner, hear } = await ready();
    hear(0);
    owner.command!(play(1, 1));
    owner.command!(play(2, 1));
    const line = { bus: 'voice', assetId: 'line', volume: 0.1 } as const;
    owner.command!(play(3, 29, line));
    owner.command!(play(4, 29, line));
    expect(handles(owner)).toEqual([3, 4]);
    owner.command!(play(5, 0));
    expect(handles(owner)).toEqual([3, 4]);
    owner.dispose();
  });

  it('a loop that loses its voice waits and plays on when one is free', async () => {
    const { owner, hear, sources, to } = await ready();
    hear(0);
    owner.command!(play(1, 20, { loop: true, assetId: 'fire' }));
    owner.command!(play(2, 1));
    to(1);
    owner.command!(play(3, 1));
    expect(handles(owner)).toEqual([2, 3]);
    for (let i = 0; i < 10; i += 1) hear(0);
    // Waiting is told once, not in every frame.
    expect(owner.report!().skipped).toEqual({ voice_cap: 1 });
    to(2);
    sources[1].onended();
    hear(0);
    expect(handles(owner)).toEqual([1, 3]);
    expect(sources.at(-1).from).toBeCloseTo(2);
    // Stopped by its script while it waits, it does not come back.
    owner.command!(play(4, 1));
    owner.command!({ op: 'stop', stepIndex: 1, handle: 1, fade: 0 });
    sources[2].onended();
    hear(0);
    expect(handles(owner)).toEqual([4]);
    owner.dispose();
  });
});
