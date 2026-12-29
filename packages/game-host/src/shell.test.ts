/**
 * The game shell controller — its screens and their return
 * path, the engine pause it holds, New game / Continue / Next scene through
 * the host's seams, saves and loads of numbered slots, the volumes a player
 * sets (kept in storage), and a game mode that forbids the pause.
 */
import { describe, expect, it } from 'vitest';

import { graphicsFixture } from './graphics-fixture';
import { createShellController, type ShellConfigLike, type ShellDeps } from './shell';

const NONE = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };

function harness(shell: ShellConfigLike, over: Partial<ShellDeps> = {}) {
  const log: string[] = [];
  const state = { screen: null as string | null, hud: [] as readonly string[], paused: false, held: false, listed: 0, panel: false, allowed: true };
  const kv = new Map<string, string>();
  const slots: { slot: number; title: string; location: string; playSeconds: number; savedAt: string }[] = [];
  const deps: ShellDeps = {
    shell,
    showScreen: (d) => (state.screen = d),
    setHud: (ids) => (state.hud = ids),
    setPaused: (on) => (state.paused = on),
    setHold: (on) => (state.held = on),
    restart: (cause) => log.push(`restart ${cause}`),
    sceneOp: (op, sceneId) => log.push(`${op} ${sceneId ?? '(active)'}`),
    goToScene: (i, cause) => {
      log.push(`scene ${i} ${cause}`);
      state.listed = i;
    },
    listedScene: () => state.listed,
    saves: {
      slotCount: 3,
      slots: () => slots,
      save: (slot, meta) => {
        log.push(`save ${slot} ${meta.location}`);
        slots.push({ slot, title: '', location: meta.location, playSeconds: 75, savedAt: `2026-09-28T00:00:0${slots.length}Z` });
        return null;
      },
      load: (slot) => log.push(`load ${slot}`),
    },
    pauseAllowed: () => state.allowed,
    modePauseScreen: () => undefined,
    pausePanel: () => ({
      show: () => (state.panel = true),
      hide: () => (state.panel = false),
      get shown() {
        return state.panel;
      },
      handleEdges: () => log.push('panel edges'),
    }),
    graphics: graphicsFixture().graphics,
    storage: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v), remove: (k) => void kv.delete(k) },
    namespace: 'ns',
    prompts: () => 'A/D move',
    log: (m) => log.push(`log ${m}`),
    ...over,
  };
  return { ctl: createShellController(deps), state, log, kv, slots };
}

describe('the game shell controller', () => {
  it('a screen whose scripts run holds the game instead of pausing it; play lets it go', () => {
    const { ctl, state } = harness({ screens: { title: 'title', settings: 'set' }, simulate: { title: 'scripts' } });
    ctl.start();
    expect([ctl.screen, state.paused, state.held]).toEqual(['title', false, true]);
    ctl.engine({ do: 'engine', action: 'open', screen: 'settings' });
    expect([ctl.screen, state.paused, state.held]).toEqual(['settings', true, false]);
    ctl.engine({ do: 'engine', action: 'back' });
    expect([ctl.screen, state.paused, state.held]).toEqual(['title', false, true]);
    ctl.engine({ do: 'engine', action: 'resume' });
    expect([ctl.screen, state.paused, state.held]).toEqual(['playing', false, false]);
  });

  it('opens screens of the project\'s own over the one they are asked for in, and goes back the same way', () => {
    const { ctl, state, log } = harness({ screens: { pause: 'p' }, ownScreens: [{ screen: 'missions', document: 'm' }, { screen: 'credits', document: 'c', simulate: 'scripts' }] });
    const open = (screen: string): void => ctl.engine({ do: 'engine', action: 'open', screen });
    const now = (): unknown[] => [ctl.screen, state.screen, state.paused, state.held];
    ctl.start();
    ctl.engine({ do: 'engine', action: 'pause' });
    open('missions');
    expect(now()).toEqual(['missions', 'm', true, false]);
    open('credits');
    expect(now()).toEqual(['credits', 'c', false, true]);
    expect(ctl.values()['screen']).toBe('credits');
    ctl.engine({ do: 'engine', action: 'back' });
    expect(now()).toEqual(['missions', 'm', true, false]);
    ctl.handleEdges({ ...NONE, cancel: true });
    expect(now()).toEqual(['pause', 'p', true, false]);
    // Two that open each other: the way out does not grow.
    for (const s of ['missions', 'credits', 'missions', 'credits', 'missions']) open(s);
    ctl.engine({ do: 'engine', action: 'back' });
    expect(ctl.screen).toBe('pause');
    ctl.engine({ do: 'engine', action: 'resume' });
    // From the game itself.
    open('missions');
    ctl.handleEdges({ ...NONE, cancel: true });
    expect(now()).toEqual(['playing', null, false, false]);
    open('map');
    expect(log).toEqual(['log the shell has no map screen (Game shell → Screens)']);
  });

  it('starts at the title (held), New game restarts at the first listed scene and shows the HUD', () => {
    const { ctl, state, log } = harness({ screens: { title: 'title' }, hud: ['hud'], scenes: [{ scene: 'a' }, { scene: 'b' }] });
    ctl.start();
    expect([ctl.screen, state.screen, state.paused, state.hud]).toEqual(['title', 'title', true, []]);
    ctl.engine({ do: 'engine', action: 'newGame' });
    expect([ctl.screen, state.screen, state.paused, state.hud]).toEqual(['playing', null, false, ['hud']]);
    expect(log).toEqual(['restart newGame', 'scene 0 newGame']);
    ctl.engine({ do: 'engine', action: 'nextScene' });
    expect(log.slice(-1)).toEqual(['scene 1 nextScene']);
    ctl.engine({ do: 'engine', action: 'nextScene' });
    expect(log.slice(-1)).toEqual(['log the scene list has no next scene']);
    expect(ctl.values()['scene']).toEqual({ index: 1, id: 'b', count: 2, last: true });
  });

  it('resume leaves the title for play without a restart (a game that builds its own new game)', () => {
    const { ctl, state, log } = harness({ screens: { title: 'title' }, hud: ['hud'] });
    ctl.start();
    expect(ctl.screen).toBe('title');
    ctl.engine({ do: 'engine', action: 'resume' });
    expect([ctl.screen, state.paused, state.hud]).toEqual(['playing', false, ['hud']]);
    expect(log).toEqual([]);
  });

  it('the title\'s confirm plays the start scenes without a restart; a game on the scene list starts at its first entry', () => {
    const { ctl, state, log } = harness({ screens: { title: 'title' }, hud: ['hud'] });
    ctl.start();
    ctl.handleEdges({ ...NONE, submit: true });
    expect([ctl.screen, state.paused, state.hud]).toEqual(['playing', false, ['hud']]);
    expect(log).toEqual([]);
    const listed = harness({ screens: { title: 'title' }, scenes: [{ scene: 'a' }, { scene: 'b' }] });
    listed.state.listed = 1;
    listed.ctl.start();
    listed.ctl.handleEdges({ ...NONE, submit: true });
    expect(listed.ctl.screen).toBe('playing');
    expect(listed.log).toEqual(['scene 0 nextScene']);
  });

  it('a title whose scripts ran reloads the start scenes on its confirm (a fresh start); resume does not', () => {
    const { ctl, log } = harness({ screens: { title: 'title' }, simulate: { title: 'scripts' } }, { startScenes: ['a', 'b'] });
    ctl.start();
    ctl.handleEdges({ ...NONE, submit: true });
    expect(ctl.screen).toBe('playing');
    expect(log).toEqual(['reload a', 'reload b']);
    const resumed = harness({ screens: { title: 'title' }, simulate: { title: 'scripts' } }, { startScenes: ['a'] });
    resumed.ctl.start();
    resumed.ctl.engine({ do: 'engine', action: 'resume' });
    expect(resumed.log).toEqual([]);
    const paused = harness({ screens: { title: 'title' }, simulate: { title: 'pause' } }, { startScenes: ['a'] });
    paused.ctl.start();
    paused.ctl.handleEdges({ ...NONE, submit: true });
    expect(paused.log).toEqual([]);
  });

  it('the scene actions reload (absent: the active scene), load and unload a scene and leave the screen as it is; the run restarts name their action', () => {
    const { ctl, state, log } = harness({});
    ctl.start();
    ctl.handleEdges({ ...NONE, pause: true });
    expect([ctl.screen, state.panel]).toEqual(['pause', true]);
    ctl.engine({ do: 'engine', action: 'reloadScene', scene: 'level-2' });
    ctl.engine({ do: 'engine', action: 'reloadScene' });
    ctl.engine({ do: 'engine', action: 'loadScene', scene: 'title' });
    ctl.engine({ do: 'engine', action: 'unloadScene', scene: 'level-2' });
    expect([ctl.screen, state.paused]).toEqual(['pause', true]);
    ctl.engine({ do: 'engine', action: 'restartLevel' });
    expect(ctl.screen).toBe('playing');
    ctl.engine({ do: 'engine', action: 'quitToTitle' });
    expect(log).toEqual(['reload level-2', 'reload (active)', 'load title', 'unload level-2', 'restart restartLevel', 'restart quitToTitle']);
  });

  it('without a title plays at once; the pause input opens the pause panel, sub-screens return where they were opened', () => {
    const { ctl, state } = harness({ screens: { settings: 'opts', save: 'saves' } });
    ctl.start();
    expect(ctl.screen).toBe('playing');
    ctl.handleEdges({ ...NONE, pause: true });
    expect([ctl.screen, state.paused, state.panel, state.screen]).toEqual(['pause', true, true, null]);
    ctl.engine({ do: 'engine', action: 'open', screen: 'settings' });
    expect([ctl.screen, state.screen, state.panel]).toEqual(['settings', 'opts', false]);
    ctl.engine({ do: 'engine', action: 'save' });
    expect(ctl.screen).toBe('save');
    ctl.handleEdges({ ...NONE, cancel: true });
    expect(ctl.screen).toBe('settings');
    ctl.engine({ do: 'engine', action: 'back' });
    expect([ctl.screen, state.panel]).toEqual(['pause', true]);
    ctl.engine({ do: 'engine', action: 'open', screen: 'controls' });
    expect(ctl.screen).toBe('pause'); // no controls screen: logged, nothing opens
    ctl.handleEdges({ ...NONE, pause: true });
    expect([ctl.screen, state.paused, state.panel]).toEqual(['playing', false, false]);
  });

  it('the note says "Saved" only once the write is stored, else why not', () => {
    const answers: ((problem: string | null) => void)[] = [];
    const saves: NonNullable<ShellDeps['saves']> = { slotCount: 3, slots: () => [], save: (_slot, _meta, done) => (answers.push(done!), null), load: () => undefined };
    const { ctl } = harness({ scenes: [{ scene: 'a' }] }, { saves });
    ctl.start();
    ctl.engine({ do: 'engine', action: 'save', slot: '1' });
    expect(ctl.values()['note']).toBe('Saving to slot 1…');
    answers[0]!(null);
    expect(ctl.values()['note']).toBe('Saved to slot 1');
    ctl.engine({ do: 'engine', action: 'save', slot: '2' });
    answers[1]!('The quota has been exceeded.');
    expect(ctl.values()['note']).toBe('Not saved: The quota has been exceeded.');
  });

  it('saves and loads numbered slots; Continue loads the newest; the slots are UI values', () => {
    const { ctl, log } = harness({ scenes: [{ scene: 'a' }] });
    ctl.start();
    expect(ctl.values()['canContinue']).toBe(false);
    ctl.engine({ do: 'engine', action: 'continue' });
    expect(ctl.values()['note']).toBe('No save to continue');
    ctl.engine({ do: 'engine', action: 'save', slot: '2' });
    ctl.engine({ do: 'engine', action: 'save', slot: '1' });
    ctl.engine({ do: 'engine', action: 'save', slot: 'auto' });
    expect(log).toEqual(['save 2 a', 'save 1 a']);
    expect((ctl.values()['saves'] as Record<string, { label: string }>)['1']!.label).toBe('Slot 1 — a 1:15');
    expect((ctl.values()['saves'] as Record<string, { used: boolean }>)['3']!.used).toBe(false);
    ctl.handleEdges({ ...NONE, pause: true });
    ctl.engine({ do: 'engine', action: 'continue' });
    expect(log.slice(-1)).toEqual(['load 1']);
    expect(ctl.screen).toBe('playing');
  });

  it('keeps the volumes a player sets, and a mode that forbids the pause keeps it closed', () => {
    const volumes: string[] = [];
    const first = harness({}, { setVolume: (b, v) => volumes.push(`${b}=${v}`) });
    first.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'music', step: -1 });
    first.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'sfx', value: 0.25 });
    first.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'master', value: 0.5 });
    first.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'voice', step: -2 });
    expect(volumes).toEqual(['music=0.9', 'sfx=0.25', 'master=0.5', 'voice=0.8']);
    const again = harness({}, { storage: { get: (k) => first.kv.get(k) ?? null, set: () => undefined, remove: () => undefined }, setVolume: (b, v) => volumes.push(`again ${b}=${v}`) });
    expect(again.ctl.values()['volumes']).toEqual({ master: 0.5, music: 0.9, sfx: 0.25, ui: 1, voice: 0.8 });
    expect(volumes.slice(4)).toEqual(['again master=0.5', 'again music=0.9', 'again sfx=0.25', 'again ui=1', 'again voice=0.8']);
    const held = harness({});
    held.ctl.start();
    held.state.allowed = false;
    held.ctl.handleEdges({ ...NONE, pause: true });
    expect(held.ctl.screen).toBe('playing');
    const off = harness({ pause: false });
    off.ctl.start();
    off.ctl.engine({ do: 'engine', action: 'pause' });
    expect(off.ctl.screen).toBe('playing');
  });

  it('tells the preset drawn and the frame-rate limit to its screens', () => {
    const { graphics } = graphicsFixture({ starts: 'medium' });
    const { ctl } = harness({}, { graphics });
    expect(ctl.values()).toMatchObject({ quality: 'medium', frameRateCap: 'none' });
    graphics.pick('low');
    graphics.choose('frameRateCap', 30);
    expect(ctl.values()).toMatchObject({ quality: 'low', frameRateCap: 30 });
  });

  it('calls quit when canQuit is true; logs and reports refusal when false', () => {
    let quits = 0;
    let refused = 0;
    const ok = harness({}, { canQuit: true, quit: () => void (quits += 1), onQuitRefused: () => void (refused += 1) });
    ok.ctl.engine({ do: 'engine', action: 'quit' });
    expect([quits, refused, ok.log]).toEqual([1, 0, []]);

    const denied = harness({}, { canQuit: false, quit: () => void (quits += 1), onQuitRefused: () => void (refused += 1) });
    denied.ctl.engine({ do: 'engine', action: 'quit' });
    expect([quits, refused, denied.log]).toEqual([1, 1, ['log this build cannot quit: a browser page or Play']]);
  });
});
