/**
 * The sequencer's track evaluation, easing, bindings, wait-for-input,
 * skip end states and events, over a recording fake host.
 */
import { describe, expect, it } from 'vitest';

import { canonicalTimeline, timelineRefs, validateTimeline, type ModelErrorV2, type TimelineAsset } from '@thirdlight/project-model';

import type { ActionFrame } from './actions';
import { dialogueForRuntime } from '@thirdlight/project-model';
import { DialogueRunner } from './dialogue';
import { SpriteSystem } from './sprite-system';
import { evaluateTimelineAt, timelineEase, transformTrackAt, valueTrackAt, TimelineSystem, type TimelineHost, type TimelineTransformPose } from './timeline';

const HZ = 60;

function fakeHost(): { host: TimelineHost; log: string[]; poses: Map<string, TimelineTransformPose>; visible: Map<string, boolean>; signals: Set<string>; forced: { id: string | null; blend: unknown }[]; progress: Map<string, number>; materials: Map<string, unknown>; playingSounds: Set<number> } {
  const log: string[] = [];
  const poses = new Map<string, TimelineTransformPose>();
  const visible = new Map<string, boolean>();
  const signals = new Set<string>();
  const forced: { id: string | null; blend: unknown }[] = [];
  const progress = new Map<string, number>();
  const materials = new Map<string, unknown>();
  const playingSounds = new Set<number>();
  let handle = 0;
  const host: TimelineHost = {
    writeTransform: (id, pose) => {
      if (id === 'missing') return false;
      poses.set(id, { ...poses.get(id), ...pose });
      return true;
    },
    cameraOverride: (id, blend) => void forced.push({ id, blend }),
    cameraProgress: (id, p) => void progress.set(id, p),
    cameraActivate: (id) => void log.push(`activate ${id}`),
    animator: (id) =>
      id === 'actor'
        ? {
            set: (n, v) => (log.push(`set ${n}=${String(v)}`), true),
            trigger: (n) => (log.push(`trigger ${n}`), true),
            play: (st, fade) => (log.push(`play ${st} ${fade}`), true),
          }
        : null,
    audio: {
      music: (a, f) => void log.push(`music ${a} ${f}`),
      releaseMusic: (f) => void log.push(`release ${f}`),
      stinger: (a) => (log.push(`stinger ${a}`), ++handle),
      play: (a) => {
        log.push(`sfx ${a}`);
        playingSounds.add(++handle);
        return handle;
      },
      stop: (h, f) => {
        log.push(`stop sound ${h} ${f}`);
        playingSounds.delete(h);
      },
      playing: (h) => playingSounds.has(h),
    },
    effects: { play: (e) => (log.push(`effect ${e}`), ++handle), stop: (h) => void log.push(`stop effect ${h}`) },
    setVisible: (id, v) => void visible.set(id, v),
    emitSignal: (n) => void log.push(`signal ${n}`),
    signaled: (n) => signals.has(n),
    setMaterial: (id, p, v) => (materials.set(`${id}.${p}`, v), true),
    swapMaterials: (id, m) => (id === 'actor' ? (log.push(`swap ${id} ${JSON.stringify(m)}`), null) : 'it wears no materials'),
    switchMode: (m, t) => (log.push(`mode ${m} ${t.blend ?? ''}`), m !== 'nope'),
    warn: (m) => void log.push(`warn ${m}`),
  };
  return { host, log, poses, visible, signals, forced, progress, materials, playingSounds };
}

/** A neutral six-shot sequence over 3 s. */
function sequence(): TimelineAsset {
  return canonicalTimeline({
    timelineId: 'intro',
    name: 'Intro',
    duration: 3,
    slots: [{ name: 'actor', entity: 'actor' }, { name: 'camA', entity: 'cam-a' }, { name: 'camB', entity: 'cam-b' }, { name: 'rail', entity: 'cam-rail' }],
    markers: [{ name: 'halfway', time: 1.5 }],
    skipAction: 'skip',
    tracks: [
      {
        trackId: 'cams',
        type: 'camera',
        keys: [
          { time: 0, camera: 'camA' },
          { time: 0.5, camera: 'camB', blend: 'eased', blendTime: 0.25 },
          { time: 1, camera: 'rail', progress: [0, 1] },
          { time: 2, camera: 'camA', blend: 'linear', blendTime: 0.5 },
        ],
        endBlend: 'eased',
        endBlendTime: 0.5,
      },
      { trackId: 'move', type: 'transform', target: 'actor', keys: [{ time: 0, position: [0, 0, 0] }, { time: 2, position: [4, 0, 0], easing: 'easeInOut' }] },
      { trackId: 'anim', type: 'animator', target: 'actor', keys: [{ time: 0.2, kind: 'set', name: 'speed', value: 1 }, { time: 0.4, kind: 'trigger', name: 'wave' }, { time: 2.5, kind: 'set', name: 'speed', value: 0 }, { time: 2.6, kind: 'play', name: 'Idle', fade: 0.2 }] },
      { trackId: 'music', type: 'audio', keys: [{ time: 0, kind: 'music', asset: 'calm', fade: 0.5 }, { time: 1.5, kind: 'stinger', asset: 'hit' }, { time: 2.2, kind: 'music', asset: 'tense', fade: 1 }, { time: 2.4, kind: 'sfx', asset: 'door' }] },
      { trackId: 'sig', type: 'signal', keys: [{ time: 1.5, name: 'gate_open' }, { time: 2.8, name: 'cosmetic', onSkip: 'drop' }] },
      { trackId: 'vis', type: 'activation', target: 'actor', keys: [{ time: 2.9, active: false }] },
      { trackId: 'fade', type: 'fade', keys: [{ time: 0, value: 1 }, { time: 0.5, value: 0 }, { time: 2.5, value: 0 }, { time: 3, value: 1, color: '#102030' }] },
      { trackId: 'bars', type: 'letterbox', keys: [{ time: 0, value: 0.12 }] },
    ],
  });
}

function frame(stepIndex: number, pressed: string[] = []): ActionFrame {
  return { stepIndex, moveX: 0, jump: 'none', actions: Object.fromEntries(pressed.map((n) => [n, { v: 1, p: 'pressed' as const }])) } as ActionFrame;
}

describe('timeline data', () => {
  it('validates a neutral sequence and refuses unbound slots, bad keys and out-of-range times', () => {
    const errors: ModelErrorV2[] = [];
    validateTimeline(sequence(), '', errors);
    expect(errors).toEqual([]);
    const bad = structuredClone(sequence()) as unknown as Record<string, unknown>;
    (bad['tracks'] as Record<string, unknown>[])[1]!['target'] = 'nobody';
    ((bad['tracks'] as Record<string, unknown>[])[0]!['keys'] as Record<string, unknown>[])[0]!['time'] = 9;
    ((bad['tracks'] as Record<string, unknown>[])[2]!['keys'] as Record<string, unknown>[])[0]!['bogus'] = 1;
    const e2: ModelErrorV2[] = [];
    validateTimeline(bad, '', e2);
    expect(e2.map((e) => e.code).sort()).toEqual(['field_unexpected', 'field_value', 'reference_missing'].sort());
  });

  it('character keys: place or walk with a position, a turn, on/off; run only on a walk; playerInput on the track', () => {
    const tl = (keys: unknown[], extra: Record<string, unknown> = {}): ModelErrorV2[] => {
      const errors: ModelErrorV2[] = [];
      validateTimeline({ timelineId: 'c', name: 'C', duration: 4, slots: [{ name: 'hero', entity: 'player-0001' }], tracks: [{ trackId: 't', type: 'character', target: 'hero', keys, ...extra }] }, '', errors);
      return errors;
    };
    expect(tl([{ time: 0, mode: 'place', position: [0, 1, 0], facing: 90 }, { time: 1, mode: 'walk', position: [2, 1, 0], run: true }, { time: 2, facing: -90 }, { time: 3, enabled: false }], { playerInput: true })).toEqual([]);
    expect(tl([{ time: 0, mode: 'walk' }]).map((e) => e.path)).toEqual(['/tracks/0/keys/0/position']);
    expect(tl([{ time: 0, position: [0, 0, 0] }]).map((e) => e.path)).toEqual(['/tracks/0/keys/0/mode']);
    expect(tl([{ time: 0, mode: 'place', position: [0, 0, 0], run: true }]).map((e) => e.path)).toEqual(['/tracks/0/keys/0/run']);
    expect(tl([{ time: 0 }]).map((e) => e.code)).toEqual(['field_missing']);
    expect(tl([{ time: 0, mode: 'fly', position: [0, 0, 0], facing: 720 }]).map((e) => e.path).sort()).toEqual(['/tracks/0/keys/0/facing', '/tracks/0/keys/0/mode']);
    expect(tl([{ time: 0, facing: 0 }], { playerInput: 'yes' }).map((e) => e.path)).toEqual(['/tracks/0/playerInput']);
  });

  it('canonical form sorts keys by time (stable) and markers', () => {
    const c = canonicalTimeline({ timelineId: 'a', name: 'A', duration: 2, tracks: [{ trackId: 't', type: 'signal', keys: [{ time: 1, name: 'b' }, { time: 0.5, name: 'a' }, { time: 1, name: 'c' }] }] });
    expect(c.tracks[0]!.keys.map((k) => k.name)).toEqual(['a', 'b', 'c']);
  });
});

describe('evaluation', () => {
  it('easing curves', () => {
    expect(timelineEase('linear', 0.25)).toBe(0.25);
    expect(timelineEase('easeIn', 0.5)).toBe(0.25);
    expect(timelineEase('easeOut', 0.5)).toBe(0.75);
    expect(timelineEase('easeInOut', 0.25)).toBe(0.125);
    expect(timelineEase('step', 0.99)).toBe(0);
    expect(timelineEase('step', 1)).toBe(1);
  });

  it('transform, value and colour tracks; nothing before the first key; the last value after the last', () => {
    const tl = sequence();
    const move = tl.tracks.find((t) => t.trackId === 'move')!;
    expect(transformTrackAt(move, 1).position![0]).toBeCloseTo(2, 9); // easeInOut at the middle
    expect(transformTrackAt(move, 0.5).position![0]).toBeCloseTo(4 * 0.125, 9);
    expect(transformTrackAt(move, 2.7).position).toEqual([4, 0, 0]);
    const fade = tl.tracks.find((t) => t.trackId === 'fade')!;
    expect(valueTrackAt(fade, 0.25)).toBeCloseTo(0.5, 9);
    expect(valueTrackAt(fade, 2.75)).toBeCloseTo(0.5, 9);
    const late = { trackId: 'x', type: 'material' as const, target: 'actor', param: 'tint', keys: [{ time: 1, value: '#000000' }, { time: 2, value: '#ff0080' }] };
    expect(valueTrackAt(late, 0.5)).toBeUndefined();
    expect(valueTrackAt(late, 1.5)).toBe('#800040');
    const p = evaluateTimelineAt(tl, 1.5);
    expect(p.camera).toEqual({ entityId: 'cam-rail', progress: 0.5 });
    expect(p.transforms.get('actor')!.position![0]).toBeCloseTo(4 * (1 - 2 * 0.25 * 0.25), 9);
    expect(p.markers).toEqual(['halfway']);
    // Bindings: another actor.
    const other = evaluateTimelineAt(tl, 1, new Map([['actor', 'someone'], ['camA', 'cam-a']]));
    expect([...other.transforms.keys()]).toEqual(['someone']);
  });
});

describe('the character track preview', () => {
  it('a place key puts it there, a walk slides it to its mark by the next key, a facing turns it', () => {
    const tl: TimelineAsset = { timelineId: 'c', name: 'C', duration: 4, slots: [{ name: 'hero', entity: 'player-0001' }], tracks: [{ trackId: 't', type: 'character', target: 'hero', keys: [{ time: 1, mode: 'place', position: [0, 1, 0], facing: 90 }, { time: 2, mode: 'walk', position: [4, 1, 0] }, { time: 3, facing: 180 }] }] };
    expect(evaluateTimelineAt(tl, 0.5).transforms.size).toBe(0);
    expect(evaluateTimelineAt(tl, 1).transforms.get('player-0001')?.position).toEqual([0, 1, 0]);
    expect(evaluateTimelineAt(tl, 2.5).transforms.get('player-0001')?.position).toEqual([2, 1, 0]);
    const end = evaluateTimelineAt(tl, 3.5).transforms.get('player-0001')!;
    expect(end.position).toEqual([4, 1, 0]);
    expect(end.rotation![1]).toBeCloseTo(1, 6);
  });
});

describe('the system', () => {
  it('plays to the end: cameras with their blends, keys in order, markers and events, the end releases the camera', () => {
    const f = fakeHost();
    const sys = new TimelineSystem([sequence()], HZ, f.host);
    const h = sys.play('intro');
    expect(h).toBe(1);
    const events: string[] = [];
    for (let s = 1; s <= 3 * HZ + 2; s += 1) {
      sys.step(s, frame(s));
      for (const e of sys.events()) events.push(`${e.kind}:${e.name}${e.reason}@${e.stepIndex}`);
    }
    expect(events).toEqual(['started:@1', 'marker:halfway@91', `ended:finished@${3 * HZ + 1}`]);
    expect(f.forced.map((x) => x.id)).toEqual(['cam-a', 'cam-b', 'cam-rail', 'cam-a', null]);
    expect(f.forced[1]!.blend).toEqual({ blend: 'eased', time: 0.25 });
    expect(f.forced[4]!.blend).toEqual({ blend: 'eased', time: 0.5 });
    // The rail rode its key's span (0 → 1) until the next cut.
    expect(f.progress.get('cam-rail')).toBeCloseTo(59 / 60, 9);
    expect(f.log.filter((l) => !l.startsWith('warn'))).toEqual(['music calm 0.5', 'set speed=1', 'trigger wave', 'stinger hit', 'signal gate_open', 'music tense 1', 'sfx door', 'set speed=0', 'play Idle 0.2', 'signal cosmetic']);
    expect(f.visible.get('actor')).toBe(false);
    expect(f.poses.get('actor')!.position).toEqual([4, 0, 0]);
    expect(sys.state(h)).toBe('ended');
    // The fade is cleared at the end (no hold); the screen view shows none.
    expect(sys.view()!.screen.opacity).toBe(0);
  });

  it('skip mid-way applies the end states: final camera released by a cut, transforms at the end, the last music, remaining signals except dropped ones, no stingers/sfx/triggers', () => {
    const f = fakeHost();
    const sys = new TimelineSystem([sequence()], HZ, f.host);
    const h = sys.play('intro');
    for (let s = 1; s <= 40; s += 1) sys.step(s, frame(s));
    f.log.length = 0;
    sys.skip(h);
    sys.step(41, frame(41));
    expect(f.log.filter((l) => !l.startsWith('warn'))).toEqual(['signal gate_open', 'music tense 1', 'set speed=0', 'play Idle 0']);
    expect(f.poses.get('actor')!.position).toEqual([4, 0, 0]);
    expect(f.visible.get('actor')).toBe(false);
    expect(f.forced.at(-1)).toEqual({ id: null, blend: { blend: 'cut', time: 0 } });
    expect(sys.events().map((e) => `${e.kind}${e.reason}`)).toEqual(['endedskipped']);
    expect(sys.state(h)).toBe('ended');
  });

  it('skip stops the sounds the timeline started; the skip action skips too', () => {
    const f = fakeHost();
    const sys = new TimelineSystem([sequence()], HZ, f.host);
    sys.play('intro');
    for (let s = 1; s <= 150; s += 1) sys.step(s, frame(s));
    expect(f.playingSounds.size).toBe(1); // the door sfx (2.4 s)
    sys.step(151, frame(151, ['skip']));
    expect(f.log).toContain('stop sound 2 0.1');
    expect(sys.view()!.playing).toEqual([]);
  });

  it('wait-for-input holds the time until the action is pressed (or the timeout)', () => {
    const f = fakeHost();
    const tl = canonicalTimeline({
      timelineId: 'talk',
      name: 'Talk',
      duration: 1,
      tracks: [
        { trackId: 'w', type: 'wait', keys: [{ time: 0.5, action: 'confirm' }, { time: 0.75, action: 'confirm', timeout: 0.1 }] },
        { trackId: 's', type: 'signal', keys: [{ time: 0.6, name: 'after' }] },
      ],
    });
    const sys = new TimelineSystem([tl], HZ, f.host);
    const h = sys.play('talk');
    for (let s = 1; s <= 200; s += 1) sys.step(s, frame(s));
    expect(sys.state(h)).toBe('waiting');
    expect(sys.time(h)).toBeCloseTo(0.5, 9);
    expect(f.log).not.toContain('signal after');
    sys.step(201, frame(201, ['confirm']));
    expect(sys.state(h)).toBe('playing');
    let steps = 0;
    while (sys.state(h) !== 'ended' && steps < 400) sys.step(202 + steps, frame(202 + (steps++)));
    expect(f.log).toContain('signal after');
    // The second wait timed out after 6 steps: 0.25 s + 0.1 s + 0.25 s ≈ 36 steps (plus the end step).
    expect(steps).toBeGreaterThan(30);
    expect(steps).toBeLessThan(45);
  });

  it('bindings from the play call override the slot defaults; pause holds, seek jumps without firing keys', () => {
    const f = fakeHost();
    const sys = new TimelineSystem([sequence()], HZ, f.host);
    const h = sys.play('intro', { actor: 'actor', camA: 'cam-z' });
    sys.step(1, frame(1));
    expect(f.forced.at(-1)!.id).toBe('cam-z');
    sys.pause(h);
    for (let s = 2; s <= 20; s += 1) sys.step(s, frame(s));
    expect(sys.state(h)).toBe('paused');
    expect(sys.time(h)).toBe(0);
    sys.resume(h);
    sys.seek(h, 2.2);
    f.log.length = 0;
    sys.step(21, frame(21));
    expect(sys.time(h)).toBeCloseTo(2.2, 9);
    expect(f.log.filter((l) => !l.startsWith('warn'))).toEqual([]);
    expect(f.forced.at(-1)).toEqual({ id: 'cam-z', blend: { blend: 'cut', time: 0 } });
  });

  it('plays on a signal and when a run starts; reset stops everything', () => {
    const f = fakeHost();
    const a = canonicalTimeline({ timelineId: 'a', name: 'A', duration: 1, playOnStart: true, tracks: [] });
    const b = canonicalTimeline({ timelineId: 'b', name: 'B', duration: 1, playOnSignal: 'go', tracks: [] });
    const sys = new TimelineSystem([a, b], HZ, f.host);
    sys.step(1, null);
    expect(sys.isPlaying('a')).toBe(true);
    expect(sys.isPlaying('b')).toBe(false);
    f.signals.add('go');
    sys.step(2, null);
    expect(sys.isPlaying('b')).toBe(true);
    sys.reset();
    expect(sys.isPlaying('a')).toBe(false);
    f.signals.clear();
    sys.step(3, null);
    expect(sys.isPlaying('a')).toBe(true);
  });

  it('a new run hands out the same handles again, so a restarted run reaches the same digest', () => {
    const f = fakeHost();
    const a = canonicalTimeline({ timelineId: 'a', name: 'A', duration: 1, tracks: [] });
    const sys = new TimelineSystem([a], HZ, f.host);
    const first = sys.play('a');
    sys.step(1, null);
    const digest = sys.digestState();
    sys.reset();
    expect(sys.play('a')).toBe(first);
    sys.step(1, null);
    expect(sys.digestState()).toBe(digest);
  });

  it('mode keys switch the game mode; skip applies only the last remaining one (cut)', () => {
    const f = fakeHost();
    const tl = canonicalTimeline({ timelineId: 'm', name: 'M', duration: 2, tracks: [{ trackId: 'modes', type: 'mode', keys: [{ time: 0.5, mode: 'cutscene', blend: 'eased' }, { time: 1, mode: 'explore' }, { time: 1.5, mode: 'battle', blend: 'linear' }] }] });
    const sys = new TimelineSystem([tl], HZ, f.host);
    const h = sys.play('m');
    for (let s = 1; s <= 32; s += 1) sys.step(s, frame(s));
    expect(f.log).toEqual(['mode cutscene eased']);
    sys.skip(h);
    sys.step(33, frame(33));
    expect(f.log.slice(1)).toEqual(['mode explore cut', 'mode battle cut']);
  });

  it('material swap keys swap the bound object\'s materials in order; skip applies the remaining ones; a refusal warns once', () => {
    const f = fakeHost();
    const tl = canonicalTimeline({ timelineId: 's', name: 'S', duration: 2, slots: [{ name: 'house', entity: 'actor' }, { name: 'post', entity: 'post' }], tracks: [
      { trackId: 'burn', type: 'materialSwap', target: 'house', keys: [{ time: 0.5, materials: { roof: 'mat-burnt' } }, { time: 1, materials: { '*': 'mat-ash' } }, { time: 1.5, materials: { roof: null } }] },
      { trackId: 'other', type: 'materialSwap', target: 'post', keys: [{ time: 0.25, materials: { '*': 'mat-ash' } }, { time: 0.75, materials: { '*': 'mat-ash' } }] },
    ] });
    const errors: unknown[] = [];
    validateTimeline(tl, '', errors as never);
    expect(errors).toEqual([]);
    const sys = new TimelineSystem([tl], HZ, f.host);
    const h = sys.play('s');
    for (let s = 1; s <= 50; s += 1) sys.step(s, frame(s));
    expect(f.log.filter((l) => l.startsWith('swap'))).toEqual(['swap actor {"roof":"mat-burnt"}']);
    expect(f.log.filter((l) => l.startsWith('warn'))).toHaveLength(1);
    sys.skip(h);
    sys.step(51, frame(51));
    expect(f.log.filter((l) => l.startsWith('swap')).slice(1)).toEqual(['swap actor {"*":"mat-ash"}', 'swap actor {"roof":null}']);
    // The data rules: a slot maps to a material id or null; at least one slot.
    const bad: unknown[] = [];
    validateTimeline({ ...tl, tracks: [{ trackId: 'x', type: 'materialSwap', target: 'house', keys: [{ time: 0, materials: {} }, { time: 1, materials: { roof: 'Not An Id!' } }] }] }, '', bad as never);
    expect(bad.map((e) => (e as { path: string }).path)).toEqual(['/tracks/0/keys/0/materials', '/tracks/0/keys/1/materials/roof']);
    expect(timelineRefs([tl]).materials).toEqual(['mat-ash', 'mat-burnt']);
  });

  it('sprite keys play, hold, slow and turn the bound sprite; what is wrong with one is refused; an object without a sprite warns once', () => {
    const errors = (key: Record<string, unknown>): string[] => {
      const found: ModelErrorV2[] = [];
      validateTimeline({ timelineId: 't', name: 'T', duration: 3, slots: [{ name: 'actor' }], tracks: [{ trackId: 's', type: 'sprite', target: 'actor', keys: [{ time: 0, ...key }] }] }, '', found);
      return found.map((e) => `${e.code} ${e.path}`);
    };
    for (const ok of [{ animation: 'Walk left' }, { frame: 'barrel' }, { speed: 0 }, { direction: 'movement' }, { animation: 'walk', speed: 2, direction: 'back-left' }]) expect(errors(ok), JSON.stringify(ok)).toEqual([]);
    expect(errors({})).toEqual(['field_missing /tracks/0/keys/0']);
    expect(errors({ animation: 'walk', frame: 'barrel' })).toEqual(['field_unexpected /tracks/0/keys/0/frame']);
    expect(errors({ speed: 11, direction: 'up' })).toEqual(['field_value /tracks/0/keys/0/speed', 'field_value /tracks/0/keys/0/direction']);
    expect(errors({ animation: 'walk', fade: 1 })).toEqual(['field_unexpected /tracks/0/keys/0/fade']);

    const f = fakeHost();
    f.host.sprite = { cue: (id, k) => (f.log.push(`cue ${id} ${k.animation ?? k.frame ?? ''} ${k.speed ?? ''}`), id === 'actor'), pass: (id, steps) => void f.log.push(`pass ${id} ${steps}`) };
    const tl = canonicalTimeline({ timelineId: 't', name: 'T', duration: 1, slots: [{ name: 'a', entity: 'actor' }, { name: 'b', entity: 'other' }], tracks: [{ trackId: 's', type: 'sprite', target: 'a', keys: [{ time: 0.1, animation: 'walk', speed: 2 }, { time: 0.5, frame: 'barrel' }] }, { trackId: 'o', type: 'sprite', target: 'b', keys: [{ time: 0.2, speed: 1 }, { time: 0.3, speed: 2 }] }] });
    const sys = new TimelineSystem([tl], HZ, f.host);
    sys.play('t');
    for (let i = 0; i < 61; i++) sys.step(i, null);
    expect(f.log).toEqual(['cue actor walk 2', 'cue other  1', 'warn timeline "t": "other" has no sprite', 'cue other  2', 'cue actor barrel ']);
  });

  it('a skipped timeline leaves its sprites where watching it would have, wherever it is skipped', () => {
    const sheet = { sheetId: 'hero', animations: [{ name: 'idle', loop: true as const, steps: [[70], [90]] as [number][] }, { name: 'open', steps: [[100], [150], [300]] as [number][] }] };
    const tl = canonicalTimeline({ timelineId: 't', name: 'T', duration: 2, slots: [{ name: 'door', entity: 'door' }], tracks: [{ trackId: 's', type: 'sprite', target: 'door', keys: [{ time: 0.5, animation: 'open' }, { time: 1.4, animation: 'idle', speed: 1.5, direction: 'left' }] }] });
    /** The door's picture and its place in it, some steps after the timeline has ended. */
    const played = (skipAt: number): unknown => {
      const sprites = new SpriteSystem([sheet], { hz: HZ, seed: 0, inactive: () => new Set(), stepIndex: () => 0, worldMatrix: () => false, warn: () => {} });
      sprites.add([{ id: 'door', components: { sprite: { sheet: 'hero' } } } as never]);
      const sys = new TimelineSystem([tl], HZ, { ...fakeHost().host, sprite: sprites.timelinePort });
      const h = sys.play('t');
      let i = 0;
      const step = (): void => {
        // The timelines step before the sprites, as in the game.
        sys.step(i++, null);
        sprites.step([]);
      };
      while (sys.state(h) !== 'ended') {
        if (i === skipAt) sys.skip(h);
        step();
      }
      for (let k = 0; k < 7; k++) step();
      return [sprites.pictures.get('door'), sprites.saveState()['door']];
    };
    const watched = played(-1);
    expect(watched).toMatchObject([{ animation: 'idle', direction: 'left' }, { speed: 1.5 }]);
    for (const at of [0, 1, 20, 29, 30, 31, 60, 83, 84, 85, 119]) expect(played(at), `skipped at step ${at}`).toEqual(watched);
  });

  it('environment keys switch presets through the port; skip applies them at once', () => {
    const f = fakeHost();
    const applied: string[] = [];
    const host: TimelineHost = { ...f.host, environment: { apply: (id, blend) => (applied.push(`${id} ${blend}`), true) } };
    const tl = canonicalTimeline({ timelineId: 'e', name: 'E', duration: 2, tracks: [{ trackId: 'env', type: 'environment', keys: [{ time: 0.5, preset: 'night', blendTime: 2 }, { time: 1.5, preset: 'day', blendTime: 1 }] }] });
    const sys = new TimelineSystem([tl], HZ, host);
    const h = sys.play('e');
    for (let s = 1; s <= 32; s += 1) sys.step(s, frame(s));
    expect(applied).toEqual(['night 2']);
    sys.skip(h);
    sys.step(33, frame(33));
    expect(applied.slice(1)).toEqual(['day 0']);
  });

  it('dialogue keys run a node through the dialogue runner and wait until the conversation ends', () => {
    const f = fakeHost();
    const graph = {
      nodes: [
        { id: 'start', type: 'start', position: [0, 0] as [number, number] },
        { id: 'hi', type: 'line', position: [0, 100] as [number, number], data: { text: 'Hi {$who}.' } },
      ],
      edges: [{ id: 'w', from: { node: 'start', port: 'next' }, to: { node: 'hi', port: 'in' } }],
    };
    const runner = new DialogueRunner(dialogueForRuntime({ dialogues: [{ dialogueId: 'talk', name: 'Talk', graph }] }), null, null, HZ, () => null);
    const host: TimelineHost = { ...f.host, dialogue: runner.timelinePort() };
    const tl = canonicalTimeline({ timelineId: 'd', name: 'D', duration: 2, tracks: [{ trackId: 'talk', type: 'dialogue', keys: [{ time: 0.5, dialogue: 'talk', node: 'hi' }] }] });
    const sys = new TimelineSystem([tl], HZ, host);
    sys.play('d');
    const stepBoth = (s: number): void => {
      sys.step(s, frame(s));
      runner.endStep();
    };
    for (let s = 1; s <= 40; s += 1) stepBoth(s);
    expect(runner.api.current()).toMatchObject({ dialogueId: 'talk', nodeId: 'hi', text: 'Hi .' });
    expect(sys.digestState()).toContain('waiting');
    // The timeline holds while the line is up; an advance ends the conversation and the timeline goes on.
    for (let s = 41; s <= 200; s += 1) stepBoth(s);
    expect(runner.api.isRunning()).toBe(true);
    runner.api.advance();
    for (let s = 201; s <= 400; s += 1) stepBoth(s);
    expect(runner.api.isRunning()).toBe(false);
    expect(sys.digestState() ?? '').not.toContain('waiting');
  });

  it('same inputs, same state: two systems agree step by step', () => {
    const run = (): string[] => {
      const f = fakeHost();
      const sys = new TimelineSystem([sequence()], HZ, f.host);
      sys.play('intro');
      const out: string[] = [];
      for (let s = 1; s <= 200; s += 1) {
        sys.step(s, frame(s, s === 120 ? ['skip'] : []));
        out.push(sys.digestState() ?? '');
      }
      return out;
    };
    expect(run()).toEqual(run());
  });
});
