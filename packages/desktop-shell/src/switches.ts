/**
 * The Chromium switches a desktop build starts with: the platform's defaults, then `flags.txt` beside the program.
 *
 * Windows needs none (WebGPU runs on D3D12 by default). Linux and the Steam Deck get WebGPU on Vulkan without
 * waiting for Chromium's per-GPU rollout (Electron has no field trials), and X11, which gamescope's Game Mode is.
 * `flags.txt` lets a player change that without a rebuild: a line naming a default replaces it. Every
 * `enable-features` value becomes one comma list, because a second `appendSwitch` of a name replaces the first, and
 * `js-flags` one string. A switch the command line already sets is left to the command line.
 *
 * On every platform Chromium is kept in its graphics mode ({@link KEEP_GRAPHICS_MODE}): by itself it goes on in a
 * lesser one after three crashes of its graphics process within minutes, and WebGPU may show nothing there, while the
 * game brings its picture back after each. `--tl-gpu-fallback` leaves the choice to Chromium: the shell starts itself
 * again with it where the first mode never worked (policy.ts `graphicsGoneAction`).
 *
 * On every platform what the game's shaders were compiled to is kept for its next start ({@link SHADER_STORE_KIB}), and
 * the script engine is told what a game's page is like ({@link scriptEngineFlags}).
 */

import { win32 } from 'node:path';
import { profileCaptureSeconds, shellPageFlag } from '@thirdlight/shared';

/** One switch, without its leading dashes. */
export interface ShellSwitch {
  readonly name: string;
  readonly value?: string;
}

/** Drops the platform's GPU defaults (`flags.txt` or the command line). */
export const FLAG_NO_DEFAULT_GPU = 'tl-no-default-gpu-flags';
/** Leaves Chromium its lesser graphics modes ({@link KEEP_GRAPHICS_MODE} is not set). */
export const FLAG_GPU_FALLBACK = 'tl-gpu-fallback';
/** Chromium's switch against a lesser graphics mode after crashes of the graphics process. */
export const KEEP_GRAPHICS_MODE = 'disable-gpu-process-crash-limit';
/**
 * The room (KiB) for what the game's shaders were compiled to, kept from one start to the next in its saves folder.
 * Chromium's own 6 MB hold a seventh of what a large scene needs, so most of it was compiled again at every start,
 * for ten seconds of its loading. All of it is read at the start and kept in memory, so there is an end to it.
 */
export const SHADER_STORE_KIB = 128 * 1024;
/** Chromium's switch for that room, read by the process that keeps the folder and by the graphics process for itself. */
export const SHADER_STORE = 'gpu-disk-cache-size-kb';
/**
 * Chromium's switch for a command to put before the one that starts its graphics process, which it gives a handful
 * of switches, {@link SHADER_STORE} not among them. The command is the game's own program and that switch: the same
 * program starts in the same sandbox, one switch longer ({@link graphicsLauncher}).
 */
export const GRAPHICS_LAUNCHER = 'gpu-launcher';
/** Chromium's switch for what its script engine is started with, one string of the engine's own switches. */
export const SCRIPT_ENGINE = 'js-flags';
/**
 * A place in the code that meets objects of several kinds finds a property without looking it up by name, up to so many
 * kinds (the engine's own end is at 4; a scene's draws are of five to nine), and an object with many properties of its
 * own is kept as one with fixed places up to so many (12 where they were given to it one after the other).
 */
const SCRIPT_KINDS = ['--max-valid-polymorphic-map-count=10', '--fast-properties-soft-limit=64'];
/**
 * The room (MiB) for what a frame makes and lets go, for each half of it, and how far (percent) the rest may grow before
 * it is cleaned up: a clean-up stops the page for some milliseconds, and a page that draws a large scene 120 times a
 * second came to one every other second.
 */
const SCRIPT_ROOM = ['--min-semi-space-size=64', '--max-semi-space-size=64', '--heap-growing-percent=300'];
/** The machine's memory (bytes) from which on a game has that room: each of its threads that runs scripts takes it. */
export const SCRIPT_ROOM_FROM_BYTES = 24 * 2 ** 30;

/** What the script engine is started with on a machine of so much memory (null: not known). */
export function scriptEngineFlags(systemBytes: number | null): string {
  return [...(systemBytes !== null && systemBytes >= SCRIPT_ROOM_FROM_BYTES ? SCRIPT_ROOM : []), ...SCRIPT_KINDS].join(' ');
}

/** Leaves Chromium its own little room for compiled shaders: the shell starts itself again with it where its graphics process does not start by the launcher (policy.ts `graphicsGoneAction`). */
export const FLAG_SMALL_SHADER_STORE = 'tl-small-shader-store';
/** Opens Chromium's GPU report instead of the game. */
export const FLAG_GPU_INFO = 'tl-gpu-info';
/** `--tl-capture=<seconds>`: the game writes a profile capture every window into the captures folder. */
export const FLAG_CAPTURE = 'tl-capture';
/** `--tl-cpu-profile` (with `--tl-capture` only): the first window, or all windows with =repeat. */
export const FLAG_CPU_PROFILE = 'tl-cpu-profile';
/** `--tl-trace=<seconds>`: one browser trace window of that length, once a run. */
export const FLAG_TRACE = 'tl-trace';
/** `--tl-page=<name>=<value>[,<name>=<value>…]` (repeatable in flags.txt): page flags from the shared list. */
export const FLAG_PAGE = 'tl-page';
/** The trace window's shortest and longest length (s): long enough to hold many frames, short enough to stay a few MB. */
export const TRACE_MIN_SECONDS = 10;
export const TRACE_MAX_SECONDS = 30;
const SHELL_FLAGS = [FLAG_NO_DEFAULT_GPU, FLAG_GPU_FALLBACK, FLAG_SMALL_SHADER_STORE, FLAG_GPU_INFO, FLAG_CAPTURE, FLAG_CPU_PROFILE, FLAG_TRACE, FLAG_PAGE];
const FEATURES = 'enable-features';

/** The defaults for a platform (`process.platform`). */
export function defaultSwitches(platform: string): ShellSwitch[] {
  if (platform !== 'linux') return [];
  return [{ name: 'enable-unsafe-webgpu' }, { name: 'ignore-gpu-blocklist' }, { name: FEATURES, value: 'Vulkan' }, { name: 'ozone-platform', value: 'x11' }];
}

/**
 * What {@link GRAPHICS_LAUNCHER} names the running program by (null: it cannot be named there). Chromium splits the
 * command at spaces and takes none in a name, however it is quoted, so on Windows it is the file in the program's own
 * folder, which the shell makes its working folder: a build gives that file a name without spaces, wherever the
 * folder is. On Linux the graphics process is a copy of one that runs already, and nothing is started by the name.
 */
export function graphicsLauncher(platform: string, program: string): string | null {
  if (platform === 'linux') return '/proc/self/exe';
  if (platform !== 'win32') return null;
  const file = win32.basename(program);
  return file === '' || /[\s'"]/.test(file) ? null : `.\\${file}`;
}

/** `flags.txt`: one `--switch[=value]` a line, `#` comments and blank lines skipped; anything else is a problem line. */
export function parseFlags(text: string): { switches: ShellSwitch[]; problems: string[] } {
  const switches: ShellSwitch[] = [];
  const problems: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const m = /^--([A-Za-z0-9][A-Za-z0-9_-]*)(?:=(.*))?$/.exec(line);
    if (m === null) {
      problems.push(`flags.txt line ${i + 1}: not a --switch[=value] line, ignored`);
      return;
    }
    switches.push(m[2] === undefined ? { name: m[1]! } : { name: m[1]!, value: m[2] });
  });
  return { switches, problems };
}

export interface SwitchPlan {
  /** In order, for `app.commandLine.appendSwitch`. */
  readonly append: ShellSwitch[];
  /** Load `chrome://gpu` instead of the game. */
  readonly gpuInfo: boolean;
  /** Chromium may go on in a lesser graphics mode. */
  readonly gpuFallback: boolean;
  /** The graphics process is started by the launcher, with the room for the game's compiled shaders. */
  readonly shaderStore: boolean;
  /** `--tl-capture`'s window in seconds (null: no captures). */
  readonly capture: number | null;
  /** `--tl-cpu-profile` with captures on: one window by default. */
  readonly cpuProfile: boolean | 'repeat';
  /** `--tl-trace`'s window in seconds (null: no trace). */
  readonly trace: number | null;
  /** Page flags for the game's URL, in order (each from the shared list; a name given twice keeps its last value). */
  readonly page: readonly { readonly name: string; readonly value: string }[];
  /** Lines for the debug log: what was ignored and why. */
  readonly problems: string[];
}

/**
 * The switches to append for `platform`, given `flags.txt`'s text and what the command line already holds
 * (`hasSwitch` and `switchValue`, Electron's `app.commandLine.hasSwitch` and `getSwitchValue`), what the program is
 * launched by ({@link graphicsLauncher}) and the machine's memory (bytes; null: not known).
 */
export function planSwitches(platform: string, flagsText: string, hasSwitch: (name: string) => boolean, switchValue: (name: string) => string = () => '', launcher: string | null = null, systemBytes: number | null = null): SwitchPlan {
  const flags = parseFlags(flagsText);
  const problems = [...flags.problems];
  const isShellFlag = (name: string): boolean => flags.switches.some((s) => s.name === name) || hasSwitch(name);
  const gpuInfo = isShellFlag(FLAG_GPU_INFO);
  const gpuFallback = isShellFlag(FLAG_GPU_FALLBACK);
  const capture = captureOf(flags.switches, hasSwitch, switchValue, problems);
  const cpuValue = valuesOf(FLAG_CPU_PROFILE, flags.switches, hasSwitch, switchValue).at(-1);
  const cpuProfile = capture !== null && (cpuValue === 'repeat' ? 'repeat' : cpuValue === '');
  if (cpuValue && cpuValue !== 'repeat') problems.push(`--${FLAG_CPU_PROFILE} accepts only =repeat or no value; no CPU profile`);
  if (isShellFlag(FLAG_CPU_PROFILE) && capture === null) problems.push(`--${FLAG_CPU_PROFILE} needs --${FLAG_CAPTURE}; no CPU profile`);
  const trace = traceOf(flags.switches, hasSwitch, switchValue, problems);
  const page = pageFlagsOf(flags.switches, hasSwitch, switchValue, problems);
  // A graphics process that did not come up the usual way is started as Chromium does.
  const shaderStore = launcher !== null && !gpuFallback && !isShellFlag(FLAG_SMALL_SHADER_STORE) && !hasSwitch(GRAPHICS_LAUNCHER);
  const defaults = [
    ...(isShellFlag(FLAG_NO_DEFAULT_GPU) ? [] : defaultSwitches(platform)),
    ...(gpuFallback ? [] : [{ name: KEEP_GRAPHICS_MODE }]),
    ...(shaderStore ? [{ name: SHADER_STORE, value: String(SHADER_STORE_KIB) }] : []),
    { name: SCRIPT_ENGINE, value: scriptEngineFlags(systemBytes) },
  ];
  for (const s of flags.switches) if (s.name.startsWith('tl-') && !SHELL_FLAGS.includes(s.name)) problems.push(`flags.txt: --${s.name} is not a shell flag, ignored`);
  const fromFile = flags.switches.filter((s) => !s.name.startsWith('tl-'));
  const merged = new Map<string, ShellSwitch>();
  for (const s of [...defaults, ...fromFile]) {
    if (hasSwitch(s.name)) {
      problems.push(`--${s.name} is set on the command line; the default or flags.txt value is not applied`);
      continue;
    }
    if (s.name === FEATURES) {
      const before = merged.get(FEATURES)?.value?.split(',') ?? [];
      const values = [...before, ...(s.value ?? '').split(',')].map((v) => v.trim()).filter((v) => v !== '');
      if (values.length > 0) merged.set(FEATURES, { name: FEATURES, value: [...new Set(values)].join(',') });
      continue;
    }
    // (Of a switch of the script engine's given twice in its string, the later one counts.)
    const before = s.name === SCRIPT_ENGINE ? merged.get(SCRIPT_ENGINE)?.value : undefined;
    merged.delete(s.name);
    merged.set(s.name, before === undefined ? s : { name: s.name, value: `${before} ${s.value ?? ''}`.trim() });
  }
  if (shaderStore) {
    const room = hasSwitch(SHADER_STORE) ? switchValue(SHADER_STORE) : merged.get(SHADER_STORE)?.value ?? '';
    // A launcher named in flags.txt is a player's own.
    if (!merged.has(GRAPHICS_LAUNCHER)) merged.set(GRAPHICS_LAUNCHER, { name: GRAPHICS_LAUNCHER, value: `${launcher} --${SHADER_STORE}=${room}` });
  }
  return { append: [...merged.values()], gpuInfo, gpuFallback, shaderStore, capture, cpuProfile, trace, page, problems };
}

/** `--tl-capture`'s seconds: the command line's value, else the last `flags.txt` line's; a bad value is a problem line and no capture. */
function captureOf(fromFile: readonly ShellSwitch[], hasSwitch: (name: string) => boolean, switchValue: (name: string) => string, problems: string[]): number | null {
  const inFile = fromFile.filter((s) => s.name === FLAG_CAPTURE).at(-1);
  const value = hasSwitch(FLAG_CAPTURE) ? switchValue(FLAG_CAPTURE) : inFile?.value ?? (inFile !== undefined ? '' : null);
  if (value === null) return null;
  const r = profileCaptureSeconds(value);
  if (r.ok) return r.seconds;
  problems.push(`--${FLAG_CAPTURE}: ${r.problem}`);
  return null;
}

/** A shell flag's values: flags.txt's lines in order, then the command line's (which Chromium keeps one of). */
function valuesOf(name: string, fromFile: readonly ShellSwitch[], hasSwitch: (name: string) => boolean, switchValue: (name: string) => string): string[] {
  const values = fromFile.filter((s) => s.name === name).map((s) => s.value ?? '');
  if (hasSwitch(name)) values.push(switchValue(name));
  return values;
}

/** `--tl-trace`'s seconds (the last value given); a bad value is a problem line and no trace. */
function traceOf(fromFile: readonly ShellSwitch[], hasSwitch: (name: string) => boolean, switchValue: (name: string) => string, problems: string[]): number | null {
  const value = valuesOf(FLAG_TRACE, fromFile, hasSwitch, switchValue).at(-1);
  if (value === undefined) return null;
  const seconds = /^\d{1,3}$/.test(value) ? Number(value) : Number.NaN;
  if (seconds >= TRACE_MIN_SECONDS && seconds <= TRACE_MAX_SECONDS) return seconds;
  problems.push(`--${FLAG_TRACE}: "${value}" is not a whole number of seconds from ${TRACE_MIN_SECONDS} to ${TRACE_MAX_SECONDS}; no trace`);
  return null;
}

/** `--tl-page`'s flags, each checked against the shared list; one off the list is a problem line and is not passed. */
function pageFlagsOf(fromFile: readonly ShellSwitch[], hasSwitch: (name: string) => boolean, switchValue: (name: string) => string, problems: string[]): { name: string; value: string }[] {
  const byName = new Map<string, string>();
  for (const value of valuesOf(FLAG_PAGE, fromFile, hasSwitch, switchValue)) {
    for (const item of value.split(',')) {
      const f = shellPageFlag(item.trim());
      if (f.ok) {
        byName.delete(f.name);
        byName.set(f.name, f.value);
      } else problems.push(`--${FLAG_PAGE}: ${f.problem}; not passed`);
    }
  }
  return [...byName].map(([name, value]) => ({ name, value }));
}
