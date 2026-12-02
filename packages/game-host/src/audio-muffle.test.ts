/**
 * The listener's first filter: a low-pass on the sfx and voice buses while the listener is in a fluid, its cutoff
 * from the fluid's muffle (audio-buses.ts), decided by the listener's state; and where the owner's graph puts it.
 * No AudioContext runs in Node: the graph is a fake that records connections and the settings the owner gives it.
 */
import { describe, expect, it } from 'vitest';

import { createGameAudioOwner } from './audio';
import { MUFFLE_CLOSED_HZ, MUFFLE_OPEN_HZ, MUFFLE_Q, MUFFLE_SECONDS, muffleSettings } from './audio-buses';
import { createHostAudio } from './host-audio';

type Any = any;

function fakeContext(filters = true) {
  const gains: Any[] = [];
  const biquads: Any[] = [];
  const ctx: Any = {
    state: 'running',
    currentTime: 3,
    resume: async () => undefined,
    suspend: async () => undefined,
    close: async () => undefined,
    decodeAudioData: async () => ({ duration: 2, sampleRate: 48000, length: 96000 }),
    createBufferSource: () => ({ buffer: null, onended: null, connect() {}, start() {}, stop() {} }),
    createGain: () => {
      const g: Any = { gain: { value: 1 }, to: null, connect(t: Any) { g.to = t; } };
      gains.push(g);
      return g;
    },
    destination: { connect() {} },
  };
  if (filters) {
    ctx.createBiquadFilter = () => {
      const f: Any = { type: 'peaking', Q: { value: 1 }, to: null, targets: [] as number[][], connect(t: Any) { f.to = t; } };
      f.frequency = { value: 350, setTargetAtTime: (v: number, t: number, c: number) => (f.targets.push([v, t, c]), (f.frequency.value = v)) };
      biquads.push(f);
      return f;
    };
  }
  return { ctx, gains, biquads };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("the listener's muffle", () => {
  it('decides the cutoff by the listener\'s state: everything passes out of a fluid and at no muffle; in one it falls with the muffle on a log scale', () => {
    expect(muffleSettings(null)).toEqual({ frequency: MUFFLE_OPEN_HZ, q: MUFFLE_Q, muffled: false });
    expect(muffleSettings(0)).toEqual({ frequency: MUFFLE_OPEN_HZ, q: MUFFLE_Q, muffled: false });
    expect(muffleSettings(1)).toMatchObject({ frequency: MUFFLE_CLOSED_HZ, muffled: true });
    // Water's default (0.7): about 930 Hz, the high end of speech gone; half a muffle the octaves' geometric middle.
    expect(muffleSettings(0.7).frequency).toBeCloseTo(20000 * (250 / 20000) ** 0.7, 6);
    expect(muffleSettings(0.5).frequency).toBeCloseTo(Math.sqrt(MUFFLE_OPEN_HZ * MUFFLE_CLOSED_HZ), 6);
    let last = Infinity;
    for (let m = 0.05; m <= 1; m += 0.05) {
      const f = muffleSettings(m).frequency;
      expect(f).toBeLessThan(last);
      last = f;
    }
    // Past the field's range it holds at the closed end.
    expect(muffleSettings(3).frequency).toBe(MUFFLE_CLOSED_HZ);
  });

  it('filters the sfx and voice buses only, gliding to the fluid\'s cutoff while the listener is in it and back to open out of it', async () => {
    const f = fakeContext();
    const owner = createGameAudioOwner({ contextFactory: () => f.ctx });
    owner.registerCue('beep', new Uint8Array([9]));
    await owner.unlock();
    await flush();
    expect(owner.playSound!('beep', 1)).toBe(true);
    const [master, music, sfx, ui, voice] = f.gains;
    expect(f.biquads).toHaveLength(2);
    const [sfxLow, voiceLow] = f.biquads;
    expect([sfxLow.type, voiceLow.type]).toEqual(['lowpass', 'lowpass']);
    expect([sfx.to, voice.to, sfxLow.to, voiceLow.to]).toEqual([sfxLow, voiceLow, master, master]);
    expect([music.to, ui.to]).toEqual([master, master]);
    // Out of every fluid: open.
    expect([sfxLow.frequency.value, sfxLow.Q.value]).toEqual([MUFFLE_OPEN_HZ, MUFFLE_Q]);
    owner.setMuffle!(0.7);
    for (const lp of f.biquads) expect(lp.targets.at(-1)).toEqual([muffleSettings(0.7).frequency, 3, MUFFLE_SECONDS]);
    owner.setMuffle!(null);
    for (const lp of f.biquads) expect(lp.targets.at(-1)).toEqual([MUFFLE_OPEN_HZ, 3, MUFFLE_SECONDS]);
  });

  it('a muffle told before the context exists is the graph\'s first setting; a context with no filters plays unfiltered', async () => {
    const f = fakeContext();
    const owner = createGameAudioOwner({ contextFactory: () => f.ctx });
    owner.setMuffle!(1);
    owner.registerCue('beep', new Uint8Array([9]));
    await owner.unlock();
    await flush();
    owner.playSound!('beep', 1);
    expect(f.biquads.map((b: Any) => b.frequency.value)).toEqual([MUFFLE_CLOSED_HZ, MUFFLE_CLOSED_HZ]);
    const plain = fakeContext(false);
    const other = createGameAudioOwner({ contextFactory: () => plain.ctx });
    other.registerCue('beep', new Uint8Array([9]));
    await other.unlock();
    await flush();
    other.playSound!('beep', 1);
    const [master, , sfx, , voice] = plain.gains;
    expect([sfx.to, voice.to]).toEqual([master, master]);
    other.setMuffle!(0.7);
  });

  it("the host tells the owner the listener's muffle each frame only when it changes", () => {
    const told: (number | null)[] = [];
    let now: number | null = null;
    const host = createHostAudio({
      audio: { setMuffle: (m: number | null) => told.push(m) } as Any,
      snapshot: { scene: { entities: [] } },
      panner: false,
      listenerMuffle: () => now,
      readTransform: () => false,
      live: () => true,
    });
    const rt: Any = {};
    host.frame(rt);
    now = 0.7;
    host.frame(rt);
    host.frame(rt);
    now = null;
    host.frame(rt);
    expect(told).toEqual([0.7, null]);
  });
});
