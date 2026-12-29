/**
 * The game shell (`content.shell`, v4) — the menus around a game
 * and its HUD, as project UI documents.
 *
 * - `screens`: the UI documents drawn for the shell's screens — a title
 *   before play, the pause screen (absent: the engine's pause panel), a
 *   settings screen, a controls (rebinding) screen and the save and load
 *   screens (project saves, `content.saveSchema`). A document's buttons use
 *   the engine UI actions: continue, resume, back, open a screen, save or
 *   load a slot, set a volume, rebind an action, load, unload or reload a
 *   scene (and the deprecated new game, next scene, …).
 * - `ownScreens`: screens of the project's own beside those, by a name: the
 *   `open` action opens one over whatever screen it is pressed in, and `back`
 *   (or cancel) leads back there. As every shell screen it is drawn above all
 *   other documents, whatever their `layer`.
 * - `hud`: UI documents shown while the game plays (hidden behind the menus).
 *   Their bindings read the scripts' view model (`ctx.ui.set`) and the host
 *   values under `$flow`: named counters (`$flow.counters.<name>`), objects'
 *   health (`$flow.health.<objectId>.current|max`) and the input prompts
 *   generated from the project's input actions (`$flow.prompts`).
 * - `scenes`: the game's scenes in order, each with the player spawn a kept
 *   player arrives at whenever the scene loads. Moving along the list (the
 *   `nextScene` action, `ctx.shell`; the `newGame` action restarts the run
 *   at the first) is deprecated: it is a second way to change levels beside
 *   the scene API, which a game uses to load its levels in its own order.
 * - `pause`: whether the pause input opens the pause screen (absent: true).
 * - `status`: a small debug line with the shell's screen, the listed scene
 *   and the input prompts (absent: off).
 * - `simulate`: per screen, what runs under it — `pause` (absent: the engine
 *   pause, no steps) or `scripts` (steps go on with the scripts outside
 *   behavior groups; physics and grouped scripts held, as a game mode with
 *   no groups and physics held), for a title or menu its scripts animate.
 *
 * The shell never changes what the simulation does by itself: new game,
 * next scene and restart ride on the input frame as UI events (so replays
 * hold); pausing stops the steps as the engine pause does.
 */
import { ID_RE } from './validate';
import type { ModelErrorV2 } from './errors';
import { isPlainObject } from '@thirdlight/shared';

/** The shell's screens a project draws with its own UI documents. */
export const SHELL_SCREENS = ['title', 'pause', 'settings', 'controls', 'save', 'load'] as const;
export type ShellScreen = (typeof SHELL_SCREENS)[number];

/** A screen of the project's own. */
export interface ShellOwnScreen {
  /** The name the `open` action opens it by. */
  screen: string;
  /** The UI document drawn for it. */
  document: string;
  /** What runs while it shows (absent: pause). */
  simulate?: ShellSimulate;
}

/** Whether a project may give a screen of its own this name (`playing`: what the shell calls no screen at all). */
export const isOwnScreenName = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v) && v !== 'playing' && !(SHELL_SCREENS as readonly string[]).includes(v);

export interface ShellScene {
  /** A scene of the project. */
  scene: string;
  /** The player spawn the character starts at (a playerSpawn object in that scene; absent: it stays where it is). */
  spawn?: string;
  /** Seconds the view fades out before a move to this scene and back in after it (0–5; absent: no fade). */
  fade?: number;
  /** The fade's colour (#rrggbb; absent: black). */
  fadeColor?: string;
}

/** What runs while a shell screen shows. */
export type ShellSimulate = 'pause' | 'scripts';
export const SHELL_SIMULATE: readonly ShellSimulate[] = ['pause', 'scripts'];

export interface GameShell {
  screens?: Partial<Record<ShellScreen, string>>;
  simulate?: Partial<Record<ShellScreen, ShellSimulate>>;
  ownScreens?: ShellOwnScreen[];
  hud?: string[];
  scenes?: ShellScene[];
  pause?: boolean;
  status?: boolean;
}

export const SHELL_FIELDS = ['screens', 'simulate', 'ownScreens', 'hud', 'scenes', 'pause', 'status'] as const;

const DOC_RE = ID_RE;

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}

/** The shape of a shell block (the documents, scenes and spawns it names are checked against the project). */
export function validateShell(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, 'shell is an object { screens?, simulate?, ownScreens?, hud?, scenes?, pause?, status? }', v, 'object');
  for (const k of Object.keys(v)) if (!(SHELL_FIELDS as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown shell field "${k}"`, k, SHELL_FIELDS.join(', '));
  const screens = v['screens'];
  if (screens !== undefined) {
    if (!isPlainObject(screens)) err(errors, 'field_type', `${path}/screens`, 'screens maps shell screens to UI documents', screens, 'object');
    else {
      for (const [k, id] of Object.entries(screens)) {
        if (!(SHELL_SCREENS as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${path}/screens/${k}`, `unknown shell screen "${k}"`, k, SHELL_SCREENS.join(', '));
        else if (typeof id !== 'string' || !DOC_RE.test(id)) err(errors, 'field_value', `${path}/screens/${k}`, 'a shell screen names a UI document', id, 'a uiDocumentId');
      }
    }
  }
  const simulate = v['simulate'];
  if (simulate !== undefined) {
    if (!isPlainObject(simulate)) err(errors, 'field_type', `${path}/simulate`, 'simulate maps shell screens to pause or scripts', simulate, 'object');
    else {
      for (const [k, mode] of Object.entries(simulate)) {
        if (!(SHELL_SCREENS as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${path}/simulate/${k}`, `unknown shell screen "${k}"`, k, SHELL_SCREENS.join(', '));
        else if (typeof mode !== 'string' || !(SHELL_SIMULATE as readonly string[]).includes(mode)) err(errors, 'field_value', `${path}/simulate/${k}`, 'a screen simulates pause or scripts', mode, SHELL_SIMULATE.join(' | '));
      }
    }
  }
  const own = v['ownScreens'];
  if (own !== undefined) {
    if (!Array.isArray(own)) err(errors, 'field_type', `${path}/ownScreens`, 'ownScreens is a list of { screen, document, simulate? }', own, 'an array');
    else {
      own.forEach((o, i) => {
        const p = `${path}/ownScreens/${i}`;
        if (!isPlainObject(o)) return err(errors, 'field_type', p, 'a screen of the project\'s own is { screen, document, simulate? }', o, 'object');
        for (const k of Object.keys(o)) if (k !== 'screen' && k !== 'document' && k !== 'simulate') err(errors, 'field_unexpected', `${p}/${k}`, `unknown field "${k}"`, k, 'screen, document, simulate');
        if (!isOwnScreenName(o['screen'])) err(errors, 'field_value', `${p}/screen`, `a screen's name is an id, and none of ${SHELL_SCREENS.join(', ')} or playing`, o['screen'], 'an id');
        else if (own.findIndex((x) => isPlainObject(x) && x['screen'] === o['screen']) !== i) err(errors, 'field_value', `${p}/screen`, 'a screen is listed once', o['screen']);
        if (typeof o['document'] !== 'string' || !DOC_RE.test(o['document'])) err(errors, 'field_value', `${p}/document`, 'a shell screen names a UI document', o['document'], 'a uiDocumentId');
        if (o['simulate'] !== undefined && !(SHELL_SIMULATE as readonly unknown[]).includes(o['simulate'])) err(errors, 'field_value', `${p}/simulate`, 'a screen simulates pause or scripts', o['simulate'], SHELL_SIMULATE.join(' | '));
      });
    }
  }
  const hud = v['hud'];
  if (hud !== undefined) {
    // No count: each entry names a distinct UI document of the project, the host makes one layer per entry, and the whole shell is one setShell, bounded by the request's bytes.
    if (!Array.isArray(hud)) err(errors, 'field_value', `${path}/hud`, 'hud is a list of UI documents', hud, 'an array');
    else {
      hud.forEach((id, i) => {
        if (typeof id !== 'string' || !DOC_RE.test(id)) err(errors, 'field_value', `${path}/hud/${i}`, 'a HUD entry names a UI document', id, 'a uiDocumentId');
      });
      if (new Set(hud).size !== hud.length) err(errors, 'field_value', `${path}/hud`, 'a HUD document is listed once', hud);
    }
  }
  const scenes = v['scenes'];
  if (scenes !== undefined) {
    if (!Array.isArray(scenes) || scenes.length < 1) err(errors, 'field_value', `${path}/scenes`, 'scenes is a list of at least one entry', Array.isArray(scenes) ? scenes.length : scenes, 'an array');
    else {
      scenes.forEach((s, i) => {
        const p = `${path}/scenes/${i}`;
        if (!isPlainObject(s)) return err(errors, 'field_type', p, 'a listed scene is { scene, spawn?, fade?, fadeColor? }', s, 'object');
        for (const k of Object.keys(s)) if (k !== 'scene' && k !== 'spawn' && k !== 'fade' && k !== 'fadeColor') err(errors, 'field_unexpected', `${p}/${k}`, `unknown field "${k}"`, k, 'scene, spawn, fade, fadeColor');
        if (s['fade'] !== undefined && !(typeof s['fade'] === 'number' && Number.isFinite(s['fade']) && s['fade'] >= 0 && s['fade'] <= 5)) err(errors, 'field_value', `${p}/fade`, 'fade is seconds (0–5)', s['fade'], 'a number 0–5');
        if (s['fadeColor'] !== undefined && !(typeof s['fadeColor'] === 'string' && /^#[0-9a-f]{6}$/.test(s['fadeColor']))) err(errors, 'field_value', `${p}/fadeColor`, 'fadeColor is a colour #rrggbb (lower case)', s['fadeColor'], '#rrggbb');
        if (typeof s['scene'] !== 'string' || s['scene'].length === 0 || s['scene'].length > 128) err(errors, 'field_value', `${p}/scene`, 'a listed scene names a scene', s['scene'], 'a sceneId');
        if (s['spawn'] !== undefined && (typeof s['spawn'] !== 'string' || s['spawn'].length === 0 || s['spawn'].length > 128)) err(errors, 'field_value', `${p}/spawn`, 'spawn names a player spawn object', s['spawn'], 'an entity id');
      });
    }
  }
  for (const k of ['pause', 'status'] as const) if (v[k] !== undefined && typeof v[k] !== 'boolean') err(errors, 'field_type', `${path}/${k}`, `${k} is true or false`, v[k], 'boolean');
}

/** The screens the `open` actions in a UI document's part name, with where they do. */
function openedScreens(v: unknown, path: string, out: [string, string][]): void {
  if (Array.isArray(v)) v.forEach((x, i) => openedScreens(x, `${path}/${i}`, out));
  else if (isPlainObject(v)) {
    if (v['do'] === 'engine') {
      if (v['action'] === 'open' && typeof v['screen'] === 'string') out.push([v['screen'], `${path}/screen`]);
    } else for (const [k, x] of Object.entries(v)) if (typeof x === 'object') openedScreens(x, `${path}/${k}`, out);
  }
}

/** The UI documents the shell names exist, and so do the shell screens they open. */
export function validateShellReferences(content: Record<string, unknown>, errors: ModelErrorV2[]): void {
  const shell = content['shell'];
  if (!isPlainObject(shell)) return;
  const docIds = new Set((Array.isArray(content['uiDocuments']) ? (content['uiDocuments'] as unknown[]) : []).filter(isPlainObject).map((d) => d['uiDocumentId']));
  const doc = (id: unknown, path: string): void => {
    if (typeof id === 'string' && !docIds.has(id)) err(errors, 'reference_missing', path, `no UI document "${id}" in this project`, id, 'a uiDocumentId');
  };
  if (isPlainObject(shell['screens'])) for (const [k, id] of Object.entries(shell['screens'])) doc(id, `/shell/screens/${k}`);
  if (Array.isArray(shell['hud'])) shell['hud'].forEach((id, i) => doc(id, `/shell/hud/${i}`));
  const own = (Array.isArray(shell['ownScreens']) ? (shell['ownScreens'] as unknown[]) : []).filter(isPlainObject);
  own.forEach((o, i) => doc(o['document'], `/shell/ownScreens/${i}/document`));
  const opened: [string, string][] = [];
  openedScreens(content['uiDocuments'], '/uiDocuments', opened);
  for (const [screen, path] of opened) if (isOwnScreenName(screen) && !own.some((o) => o['screen'] === screen)) err(errors, 'reference_missing', path, `the game shell has no screen "${screen}" (ownScreens)`, screen, [...SHELL_SCREENS, ...own.map((o) => String(o['screen']))].join(' | '));
}

export function canonicalShell(s: GameShell): GameShell {
  return {
    ...(s.screens !== undefined ? { screens: Object.fromEntries(SHELL_SCREENS.filter((k) => s.screens![k] !== undefined).map((k) => [k, s.screens![k]!])) } : {}),
    ...(s.simulate !== undefined ? { simulate: Object.fromEntries(SHELL_SCREENS.filter((k) => s.simulate![k] !== undefined).map((k) => [k, s.simulate![k]!])) } : {}),
    ...(s.ownScreens !== undefined ? { ownScreens: s.ownScreens.map((o) => ({ screen: o.screen, document: o.document, ...(o.simulate !== undefined ? { simulate: o.simulate } : {}) })) } : {}),
    ...(s.hud !== undefined ? { hud: [...s.hud] } : {}),
    ...(s.scenes !== undefined ? { scenes: s.scenes.map((x) => ({ scene: x.scene, ...(x.spawn !== undefined ? { spawn: x.spawn } : {}), ...(x.fade !== undefined ? { fade: x.fade } : {}), ...(x.fadeColor !== undefined ? { fadeColor: x.fadeColor } : {}) })) } : {}),
    ...(s.pause !== undefined ? { pause: s.pause } : {}),
    ...(s.status !== undefined ? { status: s.status } : {}),
  };
}
