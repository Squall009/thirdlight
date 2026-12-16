/**
 * `ctx.system`, the player's browser and system families, through the production game host in both threading
 * modes (on the page's thread and in a real simulation worker):
 *
 * - A Play (the host given no families, as every Play page is) reads `other` for both, frozen, on every step.
 * - An export's start (the families its page classified) reads them on every step.
 * - A recording carries them in its header; read back, a replay given the recorded families steps to the same
 *   digests, while one started on another browser's families does not (the scripts' state follows what they read).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import { createLocalSimAccess, RelayActionSource, type SimAccess } from '@thirdlight/game-host';
import { parseRecording, recordingText, type ActionFrame } from '@thirdlight/runtime';
import { classifySystem, SYSTEM_UNKNOWN, type SystemFamilies } from '@thirdlight/shared';

import { MODES, behaviorModule, startHarness, type Harness, type Mode } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const FRAMES = 40;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: HZ };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const CHROME_ON_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_ON_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

/** Reads ctx.system every step: notes any change, counts the steps, and lets a counter (in the digest) follow it. */
const PROBE = `
export default {
  instantiate() { return { first: null, changed: 0, unfrozen: 0, steps: 0, keys: '' }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    const sys = ctx.system;
    const key = sys.browser + '/' + sys.os;
    if (s.first === null) s.first = key;
    if (key !== s.first) s.changed += 1;
    if (!Object.isFrozen(sys)) s.unfrozen += 1;
    s.keys = Object.keys(sys).sort().join(',');
    s.steps += 1;
    ctx.game.add('system', sys.browser === 'Chrome' ? 3 : 1);
    ctx.save.set('probe', { first: s.first, changed: s.changed, unfrozen: s.unfrozen, steps: s.steps, keys: s.keys });
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'probe-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'probe', values: {} } } },
  ];
  return { snapshotId: 'sys@r1', projectId: 'sys', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function play(h: Harness, frames: number): Promise<void> {
  let now = 0;
  for (let i = 0; i < frames; i++) {
    now += FRAME;
    await h.tick(now);
    await sleep(2);
  }
}

/** A run as its page starts it (`system` absent: a Play), with a relay so a tool can record it. */
async function start(mode: Mode, extra: { system?: SystemFamilies; replay?: readonly ActionFrame[] }): Promise<{ h: Harness; access: SimAccess }> {
  const base = { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('probe', PROBE)], storage: true, digestSteps: true, ...extra };
  if (mode === 'worker' || extra.replay !== undefined) {
    const h = await startHarness(mode, base);
    return { h, access: h.access };
  }
  const relay = new RelayActionSource({ sample: (stepIndex: number) => ({ stepIndex }) });
  const input = {
    sample: (stepIndex: number) => relay.sample(stepIndex),
    record: (f: ActionFrame) => relay.record(f),
    sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
    markConfirmConsumed: () => undefined,
    dispose: () => undefined,
  };
  const h = await startHarness(mode, { ...base, input });
  return { h, access: createLocalSimAccess({ runtime: h.rt, relay, stepHz: HZ }) };
}

describe('ctx.system', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(testTempBase(), 'system-families-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  for (const mode of MODES) {
    it(`${mode}: a Play reads "other" for both on every step, frozen, two names only`, async () => {
      const { h } = await start(mode, {});
      try {
        await play(h, FRAMES);
        const probe = (await h.storage())['probe'] as Any;
        expect(probe.first).toBe('other/other');
        expect(probe.changed).toBe(0);
        expect(probe.unfrozen).toBe(0);
        expect(probe.keys).toBe('browser,os');
        expect(probe.steps).toBeGreaterThan(FRAMES);
      } finally {
        await h.dispose();
      }
    }, 60_000);

    it(`${mode}: an export reads its page's families on every step; the recording's header carries them and its replay matches`, async () => {
      const chrome = classifySystem(CHROME_ON_WINDOWS, 0);
      const { h, access } = await start(mode, { system: chrome });
      let liveDigests: string[] = [];
      let frames: readonly ActionFrame[] = [];
      try {
        expect(await access.recording('start')).toEqual({ ok: true });
        await play(h, FRAMES);
        const stopped = (await access.recording('stop')) as Any;
        expect(stopped.ok).toBe(true);
        frames = stopped.recording.frames;
        liveDigests = [...h.digests];
        const probe = (await h.storage())['probe'] as Any;
        expect(probe.first).toBe('Chrome/Windows');
        expect(probe.changed).toBe(0);
      } finally {
        await h.dispose();
      }
      // Every step that ran is in it.
      expect(frames.length).toBe(liveDigests.length);
      expect(frames.length).toBeGreaterThan(10);
      // No frame carries the families (they are a start argument, not input).
      expect(JSON.stringify(frames)).not.toMatch(/Chrome|Windows/);

      const file = join(dir, 'run.json');
      writeFileSync(file, recordingText(frames, { system: chrome }));
      const text = readFileSync(file, 'utf8');
      expect(text).not.toContain(CHROME_ON_WINDOWS);
      const read = parseRecording(text);
      expect(read.start).toEqual({ system: { browser: 'Chrome', os: 'Windows' } });
      expect(read.frames).toHaveLength(frames.length);

      // A replay on another browser (its page would classify Firefox on Linux) given the recorded families: the same digests.
      const firefox = classifySystem(FIREFOX_ON_LINUX, 0);
      expect(firefox).toEqual({ browser: 'Firefox', os: 'Linux' });
      const replayed = await start(mode, { system: read.start?.system ?? firefox, replay: read.frames as ActionFrame[] });
      try {
        await play(replayed.h, FRAMES);
        expect(replayed.h.digests.slice(0, liveDigests.length)).toEqual(liveDigests);
      } finally {
        await replayed.h.dispose();
      }
      // Started on that browser's own families instead, the scripts' state parts from the recorded run.
      const own = await start(mode, { system: firefox, replay: read.frames as ActionFrame[] });
      try {
        await play(own.h, FRAMES);
        expect(own.h.digests.slice(0, liveDigests.length)).not.toEqual(liveDigests);
      } finally {
        await own.h.dispose();
      }
    }, 120_000);
  }

  it('a recording from before the header reads as a bare list, with no start arguments', () => {
    const frames = [{ stepIndex: 1 }, { stepIndex: 2 }] as ActionFrame[];
    const read = parseRecording(recordingText(frames));
    expect(read.start).toBeNull();
    expect(read.frames).toEqual(frames);
    expect(parseRecording(recordingText(frames, { system: SYSTEM_UNKNOWN })).start).toEqual({ system: { browser: 'other', os: 'other' } });
  });
});
