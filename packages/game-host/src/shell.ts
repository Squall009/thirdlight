/**
 * The game shell in the game host — the menus around a game
 * (every game plays as a scene), drawn with the project's
 * UI documents (`content.shell`): a title before play, the pause screen (or
 * the engine's pause panel), settings, controls, save and load screens, and
 * the HUD documents shown while the game plays.
 *
 * The shell changes the game only through the host's seams: the engine pause
 * (no steps while a menu is open; a screen may instead hold physics and the
 * grouped scripts while the other scripts run), a scene reload, the deprecated run restart
 * and the deprecated move along the scene list (UI events on the next input frame, so
 * replays hold), and project saves
 * (a save made by the simulation, a slot loaded by the save service).
 * It knows no game rules.
 *
 * The values it gives UI documents (`$flow.shell`): the screen, the listed
 * scene, whether Continue has a save, each slot's state, the last note, the
 * volumes, the quality, the frame-rate cap and how strongly the gamepad answers.
 */
import { DEFAULT_QUALITY_LEVELS, FRAME_RATE_CAPS, SETTINGS_PAD_BINDINGS, SETTINGS_VOLUME_BINDINGS, frameRateCapOf, isPadBinding, isVolumeBinding, padStrengthOf, type SettingsPadBinding, type SettingsVolumeBinding, type UiAction } from '@thirdlight/runtime';

import { PAD_STYLES, padStyleOf, type PadStyle } from '@thirdlight/project-model';

import type { UiEdges } from './dom';
import type { HostDom, HostDomNode } from './dom';
import type { HostPads } from './host-pads';
import type { PadStyleHolder } from './rebind';
import { writeStored, type SaveStorage } from './storage';

export type ShellScreenKey = 'title' | 'pause' | 'settings' | 'controls' | 'save' | 'load';
export type ShellState = ShellScreenKey | 'playing';

/** The shell block as the host reads it (structurally; validated by the model). */
export interface ShellConfigLike {
  readonly screens?: Readonly<Partial<Record<ShellScreenKey, string>>>;
  /** What runs under a screen: the engine pause (absent) or the scripts outside behavior groups. */
  readonly simulate?: Readonly<Partial<Record<ShellScreenKey, 'pause' | 'scripts'>>>;
  readonly hud?: readonly string[];
  readonly scenes?: readonly { readonly scene: string; readonly spawn?: string }[];
  readonly pause?: boolean;
  readonly status?: boolean;
}

/** One used project save slot as the shell reads it. */
export interface ShellSlotLike {
  readonly slot: number;
  readonly title: string;
  readonly location: string;
  readonly playSeconds: number;
  readonly savedAt: string;
}

export interface ShellDeps {
  readonly shell: ShellConfigLike;
  /** Draw this UI document as the current screen (null: none). */
  readonly showScreen: (docId: string | null) => void;
  readonly setHud: (docIds: readonly string[]) => void;
  /** The engine pause (no steps while true). */
  readonly setPaused: (on: boolean) => void;
  /** A screen whose scripts run holds physics and the grouped scripts (a UI event on the next input frame, so replays hold). */
  readonly setHold?: (on: boolean) => void;
  /** A fresh run (a restart UI event on the next input frame), named by the action that asked for it. */
  readonly restart: (cause: 'restartLevel' | 'newGame' | 'quitToTitle') => void;
  /** A scene operation of the scene API (a UI event on the next input frame): reload (absent: the active scene), load, unload. */
  readonly sceneOp: (op: 'reload' | 'load' | 'unload', sceneId: string | undefined) => void;
  /** The project's start scenes (absent: none; a title whose scripts ran reloads them when it starts the game). */
  readonly startScenes?: readonly string[];
  /**
   * Move to an entry of the scene list (a scene UI event on the next input frame), named by the action that asked
   * (the runtime writes the deprecated nextScene's Problems line).
   */
  readonly goToScene: (index: number, cause: 'nextScene' | 'newGame') => void;
  /** The scene list entry the run is at (-1: none). */
  readonly listedScene: () => number;
  /** Project saves (null: the project declares no save schema). */
  readonly saves: {
    readonly slotCount: number;
    slots(): readonly ShellSlotLike[];
    /** Make a save now (null: asked; else why not); `done` hears whether it was stored (null) or why not. */
    save(slot: number, meta: { title: string; location: string; thumbnail: boolean }, done?: (problem: string | null) => void): string | null;
    load(slot: number): void;
  } | null;
  /** Whether the pause may open now (a game mode may forbid it). */
  readonly pauseAllowed: () => boolean;
  /** A game mode's own pause screen (absent: the shell's). */
  readonly modePauseScreen: () => string | undefined;
  /** The engine's pause panel (Resume only), made on first use (null: no DOM). */
  readonly pausePanel: () => { show(): void; hide(): void; readonly shown: boolean; handleEdges(e: { up: boolean; down: boolean; submit: boolean; cancel: boolean }): void } | null;
  readonly setVolume?: (bus: SettingsVolumeBinding, value: number) => void;
  readonly setQuality?: (q: string) => void;
  /** The project's quality level ids, lowest first, the one a game starts at (absent: the engine's low, medium and high, at high), and the one drawn now (the device's until the player chooses). */
  readonly qualityLevels?: { readonly ids: readonly string[]; readonly start: string; readonly now?: () => string };
  /** The frame-rate cap in effect (the game's: its setting, a script) and setting the player's (null: none). */
  readonly frameRateCap?: () => number | null;
  readonly setFrameRateCap?: (fps: number | null) => void;
  /** The player's pad button style (the labels pad glyphs show). */
  readonly padStyle?: Pick<PadStyleHolder, 'now' | 'set'>;
  /** How strongly the gamepads answer (their rumble, their triggers). */
  readonly pads?: Pick<HostPads, 'strength' | 'setStrength'>;
  /** Where what the player set is kept (absent: this session only). */
  readonly storage?: SaveStorage;
  readonly namespace: string;
  /** The generated input prompts (the debug status line). */
  readonly prompts: () => string;
  /** The debug status line's document (absent: none). */
  readonly dom?: HostDom;
  readonly container?: HostDomNode;
  /** Whether this build can quit itself (true only on the desktop shell's origin outside Play). */
  readonly canQuit?: boolean;
  /** Request that the host quit (called by the `quit` engine action when `canQuit` is true). */
  readonly quit?: () => void;
  /** Called when the `quit` engine action runs in a build that cannot quit. */
  readonly onQuitRefused?: () => void;
  readonly log: (message: string) => void;
}

export interface ShellObservation {
  readonly screen: ShellState;
  /** The scene list entry the run is at (-1: none) and its scene. */
  readonly scene: { readonly index: number; readonly id: string | null };
  readonly hud: readonly string[];
  readonly note: string;
}

export interface ShellController {
  /** Show the first screen (the title, else play; `inPlay`: play at once). */
  start(inPlay?: boolean): void;
  engine(action: Extract<UiAction, { do: 'engine' }>): void;
  /** The frame's ui edges the UI documents left (pause, cancel; the pause panel's navigation). */
  handleEdges(edges: UiEdges): void;
  readonly screen: ShellState;
  /** `$flow.shell`. */
  values(): Readonly<Record<string, unknown>>;
  observe(): ShellObservation;
  dispose(): void;
}

export function createShellController(deps: ShellDeps): ShellController {
  const shell = deps.shell;
  const screens = shell.screens ?? {};
  const hud = shell.hud ?? [];
  const list = shell.scenes ?? [];
  let screen: ShellState = 'playing';
  let stack: ShellState[] = [];
  let note = '';
  let disposed = false;
  const settingsKey = `${deps.namespace}:shell-settings`;
  let volumes: Record<SettingsVolumeBinding, number> = { master: 1, music: 1, sfx: 1, ui: 1, voice: 1 };
  // The levels a quality setting steps through (the project's, else the engine's).
  const qualities: readonly string[] = deps.qualityLevels?.ids ?? DEFAULT_QUALITY_LEVELS.map((l) => l.id);
  /** The level the player chose (null: none, the one drawn shows). */
  let chosenQuality: string | null = null;
  const qualityNow = (): string => chosenQuality ?? deps.qualityLevels?.now?.() ?? deps.qualityLevels?.start ?? qualities[qualities.length - 1]!;
  /** The frame-rate cap the player chose (undefined: none chosen, the game's applies; null: no cap). */
  let frameRateCap: number | null | undefined = undefined;
  /** The pad style the player chose here (null: none). */
  let chosenPadStyle: PadStyle | null = null;
  const choosePadStyle = (style: PadStyle): void => {
    chosenPadStyle = style;
    deps.padStyle?.set(style);
  };
  /** How strongly the player wants the gamepad to answer (none: as the game set it). */
  const chosenPads: Partial<Record<SettingsPadBinding, number>> = {};
  const choosePad = (of: SettingsPadBinding, strength: number): void => {
    chosenPads[of] = strength;
    deps.pads?.setStrength(of, strength);
  };
  try {
    const raw = deps.storage?.get(settingsKey) ?? null;
    if (raw !== null && raw.length < 4096) {
      const v = JSON.parse(raw) as { volumes?: Record<string, unknown>; quality?: unknown; frameRateCap?: unknown; padStyle?: unknown; pads?: Record<string, unknown> };
      for (const k of SETTINGS_VOLUME_BINDINGS) {
        const x = v.volumes?.[k];
        if (typeof x === 'number' && x >= 0 && x <= 1) {
          volumes[k] = x;
          deps.setVolume?.(k, x);
        }
      }
      if (typeof v.quality === 'string' && qualities.includes(v.quality)) {
        chosenQuality = v.quality;
        deps.setQuality?.(v.quality);
      }
      const cap = v.frameRateCap === undefined ? undefined : frameRateCapOf(v.frameRateCap);
      if (cap !== undefined) {
        frameRateCap = cap;
        deps.setFrameRateCap?.(cap);
      }
      const style = padStyleOf(v.padStyle);
      if (style !== undefined) choosePadStyle(style);
      for (const of of SETTINGS_PAD_BINDINGS) {
        const strength = padStrengthOf(v.pads?.[of]);
        if (strength !== undefined) choosePad(of, strength);
      }
    }
  } catch {
    // a damaged record: the defaults
  }
  const keepSettings = (): void => {
    if (deps.storage === undefined) return;
    // Refused (full, or no storage): the settings still apply for this session.
    const refused = writeStored(deps.storage, settingsKey, JSON.stringify({ volumes, ...(chosenQuality !== null ? { quality: chosenQuality } : {}), ...(frameRateCap !== undefined ? { frameRateCap } : {}), ...(chosenPadStyle !== null ? { padStyle: chosenPadStyle } : {}), ...(Object.keys(chosenPads).length > 0 ? { pads: chosenPads } : {}) }));
    if (refused !== null) deps.log(`the shell settings were not kept (${refused.code}): ${refused.reason}`);
  };

  // The debug status line (shell.status).
  let statusNode: HostDomNode | null = null;
  let statusText = '';
  if (shell.status === true && deps.dom !== undefined && deps.container !== undefined) {
    statusNode = deps.dom.createElement('div');
    statusNode.setAttribute?.('data-tl-shell-status', '');
    const st = (statusNode as { style?: { cssText?: string } }).style;
    if (st !== undefined) st.cssText = 'position:fixed;left:8px;bottom:8px;z-index:7;padding:3px 8px;border-radius:6px;background:#000a;color:#f4f1e8;font:12px system-ui,sans-serif;pointer-events:none';
    deps.container.appendChild(statusNode);
  }
  const listedId = (i: number): string | null => list[i]?.scene ?? null;
  const paintStatus = (): void => {
    if (statusNode === null) return;
    const i = deps.listedScene();
    const t = [screen, listedId(i) !== null ? `scene ${listedId(i)}` : '', deps.prompts()].filter((x) => x !== '').join(' · ');
    if (t !== statusText) {
      statusText = t;
      statusNode.textContent = t;
    }
  };

  let panel: ReturnType<ShellDeps['pausePanel']> = null;
  const docFor = (s: ShellState): string | undefined => (s === 'playing' ? undefined : s === 'pause' ? (deps.modePauseScreen() ?? screens.pause) : screens[s]);
  const go = (s: ShellState): void => {
    screen = s;
    const scripts = s !== 'playing' && shell.simulate?.[s] === 'scripts';
    deps.setPaused(s !== 'playing' && !scripts);
    deps.setHold?.(scripts);
    const doc = docFor(s);
    deps.showScreen(doc ?? null);
    if (s === 'pause' && doc === undefined) {
      panel ??= deps.pausePanel();
      panel?.show();
    } else if (panel?.shown === true) panel.hide();
    deps.setHud(s === 'playing' ? hud : []);
    paintStatus();
  };
  const play = (): void => {
    stack = [];
    go('playing');
  };
  const open = (s: ShellScreenKey): void => {
    if (s === 'title') return toTitle();
    if (s === 'pause') return pause();
    if (screens[s] === undefined) {
      deps.log(`the shell has no ${s} screen (Game shell → Screens)`);
      return;
    }
    if (screen === s) return;
    stack.push(screen);
    go(s);
  };
  const back = (): void => {
    const prev = stack.pop();
    if (prev !== undefined) go(prev);
    else if (screen === 'pause') play();
  };
  const pause = (): void => {
    if (screen !== 'playing' || shell.pause === false || !deps.pauseAllowed()) return;
    stack = [];
    go('pause');
  };
  const toTitle = (): void => {
    deps.restart('quitToTitle');
    stack = [];
    go(screens.title !== undefined ? 'title' : 'playing');
  };
  const newGame = (): void => {
    deps.restart('newGame');
    if (list.length > 0) deps.goToScene(0, 'newGame');
    note = '';
    play();
  };
  /**
   * The title's confirm starts the game. Under a paused title the run behind it is still the
   * project's start scenes as the scene set loaded them (a first start, or the restart that brought
   * the title back), so it only leaves the title. A title whose scripts ran let them change those
   * scenes, so the start scenes are reloaded first (the scene API's reload: objects as authored,
   * their scripts started over) and the player starts fresh. A game still on the shell's scene list
   * starts at its first entry.
   */
  const startFromTitle = (): void => {
    if (shell.simulate?.title === 'scripts') for (const id of deps.startScenes ?? []) deps.sceneOp('reload', id);
    if (list.length > 0 && deps.listedScene() !== 0) deps.goToScene(0, 'nextScene');
    note = '';
    play();
  };
  const newestSlot = (): number | null => {
    const slots = deps.saves?.slots() ?? [];
    let best: ShellSlotLike | null = null;
    for (const s of slots) if (best === null || s.savedAt > best.savedAt) best = s;
    return best?.slot ?? null;
  };
  const slotOf = (raw: string | undefined): number | null => {
    const n = Number(raw);
    return raw !== undefined && Number.isInteger(n) && n >= 1 && n <= (deps.saves?.slotCount ?? 0) ? n : null;
  };
  const load = (slot: number): void => {
    if (deps.saves === null) return;
    deps.saves.load(slot);
    note = `Loaded slot ${slot}`;
    play();
  };
  const save = (slot: number): void => {
    if (deps.saves === null) return;
    const i = deps.listedScene();
    // "Saved" only once the write committed: a player who closes the page on "Saved" must find the save.
    const stored = (problem: string | null): void => {
      if (disposed) return;
      note = problem === null ? `Saved to slot ${slot}` : `Not saved: ${problem}`;
      if (problem !== null) deps.log(`save to slot ${slot}: ${problem}`);
    };
    const problem = deps.saves.save(slot, { title: '', location: listedId(i) ?? '', thumbnail: true }, stored);
    if (problem === null) note = `Saving to slot ${slot}…`;
    else stored(problem);
  };
  /** A setting from 0 to 1: the value an action gives it, else a tenth up or down from where it is. */
  const share = (a: { readonly value?: number | string; readonly step?: number }, now: number): number => Math.round(Math.min(1, Math.max(0, typeof a.value === 'number' ? a.value : now + (a.step ?? 1) * 0.1)) * 100) / 100;
  const setVolume = (k: SettingsVolumeBinding, v: number): void => {
    volumes = { ...volumes, [k]: v };
    deps.setVolume?.(k, volumes[k]);
    keepSettings();
  };

  return {
    start(inPlay = false): void {
      if (screens.title !== undefined && !inPlay) go('title');
      else play();
    },
    get screen(): ShellState {
      return screen;
    },
    engine(a): void {
      if (disposed) return;
      switch (a.action) {
        case 'resume':
          // From the title too: a game that builds its own new game (a UI event its script answers) leaves the title with it.
          play();
          return;
        case 'back':
          back();
          return;
        case 'pause':
          pause();
          return;
        case 'newGame':
          newGame();
          return;
        case 'continue': {
          const slot = newestSlot();
          if (slot === null) note = 'No save to continue';
          else load(slot);
          return;
        }
        case 'restartLevel':
          deps.restart('restartLevel');
          play();
          return;
        case 'reloadScene':
          // A primitive: it leaves the screen as it is (a button that also resumes lists resume too).
          deps.sceneOp('reload', a.scene);
          return;
        case 'loadScene':
          deps.sceneOp('load', a.scene);
          return;
        case 'unloadScene':
          deps.sceneOp('unload', a.scene);
          return;
        case 'quitToTitle':
          toTitle();
          return;
        case 'quit':
          if (deps.canQuit === true && deps.quit !== undefined) {
            deps.quit();
          } else {
            deps.log('this build cannot quit: a browser page or Play');
            deps.onQuitRefused?.();
          }
          return;
        case 'nextScene': {
          // Deprecated (a game loads its levels with the scene API); it keeps working.
          const next = deps.listedScene() + 1;
          if (next >= list.length) {
            deps.log('the scene list has no next scene');
            return;
          }
          deps.goToScene(next, 'nextScene');
          if (screen !== 'playing') play();
          return;
        }
        case 'settings':
          open('settings');
          return;
        case 'open':
          if (a.screen !== undefined) open(a.screen);
          return;
        case 'load': {
          const slot = slotOf(a.slot);
          if (slot !== null) load(slot);
          else if (a.slot === undefined) open('load');
          return;
        }
        case 'save': {
          const slot = slotOf(a.slot);
          if (slot !== null) save(slot);
          else if (a.slot === undefined) open('save');
          return;
        }
        case 'setSetting': {
          const k = a.setting;
          if (isVolumeBinding(k)) setVolume(k, share(a, volumes[k]));
          else if (isPadBinding(k)) {
            choosePad(k, share(a, deps.pads?.strength(k) ?? chosenPads[k] ?? 1));
            keepSettings();
          } else if (k === 'quality') {
            const was = qualityNow();
            const n = qualities.length;
            const quality = typeof a.value === 'string' && qualities.includes(a.value) ? a.value : qualities[(Math.max(0, qualities.indexOf(was)) + ((a.step ?? 1) < 0 ? n - 1 : 1)) % n]!;
            chosenQuality = quality;
            deps.setQuality?.(quality);
            keepSettings();
          } else if (k === 'frameRateCap') {
            // A value sets it; a step moves along 30 → 60 → 120 → none (and back).
            let next: number | null;
            if (a.value !== undefined) {
              const given = frameRateCapOf(a.value);
              if (given === undefined) return;
              next = given;
            } else {
              const order: (number | null)[] = [...FRAME_RATE_CAPS, null];
              const current = frameRateCap !== undefined ? frameRateCap : (deps.frameRateCap?.() ?? null);
              const at = Math.max(0, order.indexOf(current));
              next = order[(at + ((a.step ?? 1) < 0 ? order.length - 1 : 1)) % order.length]!;
            }
            frameRateCap = next;
            deps.setFrameRateCap?.(next);
            keepSettings();
          } else if (k === 'padStyle') {
            // A value sets it; a step moves along auto → xbox → playstation → switch → generic (and back).
            const at = Math.max(0, PAD_STYLES.indexOf(deps.padStyle?.now() ?? 'auto'));
            const style = a.value !== undefined ? padStyleOf(a.value) : PAD_STYLES[(at + ((a.step ?? 1) < 0 ? PAD_STYLES.length - 1 : 1)) % PAD_STYLES.length]!;
            if (style === undefined) return;
            choosePadStyle(style);
            keepSettings();
          }
          return;
        }
        default:
          return; // actions the shell does not own (mute and rebinding are the host's)
      }
    },
    handleEdges(e): void {
      if (disposed) return;
      if (e.pause) {
        if (screen === 'playing') pause();
        else if (screen === 'pause') play();
        else if (screen !== 'title') back();
        return;
      }
      if (screen === 'pause' && panel?.shown === true) {
        panel.handleEdges(e);
        return;
      }
      if (e.cancel && screen !== 'title' && screen !== 'playing') back();
      // A title without a focusable button starts on the confirm.
      else if (e.submit && screen === 'title') startFromTitle();
      paintStatus();
    },
    values(): Readonly<Record<string, unknown>> {
      const i = deps.listedScene();
      const slots = deps.saves?.slots() ?? [];
      const saves: Record<string, unknown> = {};
      for (let n = 1; n <= (deps.saves?.slotCount ?? 0); n += 1) {
        const s = slots.find((x) => x.slot === n);
        const mins = s === undefined ? 0 : Math.floor(s.playSeconds / 60);
        const secs = s === undefined ? 0 : Math.floor(s.playSeconds % 60);
        saves[String(n)] = s === undefined ? { used: false, label: `Slot ${n} — empty` } : { used: true, label: `Slot ${n} — ${s.location !== '' ? `${s.location} ` : ''}${mins}:${String(secs).padStart(2, '0')}`, savedAt: s.savedAt, playSeconds: s.playSeconds, location: s.location };
      }
      return {
        screen,
        scene: { index: i, id: listedId(i), count: list.length, last: i >= list.length - 1 },
        canContinue: newestSlot() !== null,
        saves,
        note,
        volumes: { ...volumes },
        quality: qualityNow(),
        // The cap in effect (the player's, else the game's): 30, 60, 120 or none.
        frameRateCap: (deps.frameRateCap !== undefined ? deps.frameRateCap() : (frameRateCap ?? null)) ?? 'none',
        padStyle: deps.padStyle?.now() ?? chosenPadStyle ?? 'auto',
        // How strongly the gamepad answers (0: not at all).
        ...Object.fromEntries(SETTINGS_PAD_BINDINGS.map((of) => [of, deps.pads?.strength(of) ?? chosenPads[of] ?? 1])),
      };
    },
    observe(): ShellObservation {
      const i = deps.listedScene();
      return { screen, scene: { index: i, id: listedId(i) }, hud: screen === 'playing' ? [...hud] : [], note };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      statusNode?.remove();
    },
  };
}
