/**
 * The Chromium switches a desktop build starts with: the platform's defaults, then `flags.txt` beside the program.
 *
 * Windows needs none (WebGPU runs on D3D12 by default). Linux and the Steam Deck get WebGPU on Vulkan without
 * waiting for Chromium's per-GPU rollout (Electron has no field trials), and X11, which gamescope's Game Mode is.
 * `flags.txt` lets a player change that without a rebuild: a line naming a default replaces it. Every
 * `enable-features` value becomes one comma list, because a second `appendSwitch` of a name replaces the first. A
 * switch the command line already sets is left to the command line.
 */

/** One switch, without its leading dashes. */
export interface ShellSwitch {
  readonly name: string;
  readonly value?: string;
}

/** Drops the platform's GPU defaults (`flags.txt` or the command line). */
export const FLAG_NO_DEFAULT_GPU = 'tl-no-default-gpu-flags';
/** Opens Chromium's GPU report instead of the game. */
export const FLAG_GPU_INFO = 'tl-gpu-info';
const SHELL_FLAGS = [FLAG_NO_DEFAULT_GPU, FLAG_GPU_INFO];
const FEATURES = 'enable-features';

/** The defaults for a platform (`process.platform`). */
export function defaultSwitches(platform: string): ShellSwitch[] {
  if (platform !== 'linux') return [];
  return [{ name: 'enable-unsafe-webgpu' }, { name: 'ignore-gpu-blocklist' }, { name: FEATURES, value: 'Vulkan' }, { name: 'ozone-platform', value: 'x11' }];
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
  /** Lines for the debug log: what was ignored and why. */
  readonly problems: string[];
}

/**
 * The switches to append for `platform`, given `flags.txt`'s text and what the command line already holds
 * (`hasSwitch`, Electron's `app.commandLine.hasSwitch`).
 */
export function planSwitches(platform: string, flagsText: string, hasSwitch: (name: string) => boolean): SwitchPlan {
  const flags = parseFlags(flagsText);
  const problems = [...flags.problems];
  const isShellFlag = (name: string): boolean => flags.switches.some((s) => s.name === name) || hasSwitch(name);
  const gpuInfo = isShellFlag(FLAG_GPU_INFO);
  const defaults = isShellFlag(FLAG_NO_DEFAULT_GPU) ? [] : defaultSwitches(platform);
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
    merged.delete(s.name);
    merged.set(s.name, s);
  }
  return { append: [...merged.values()], gpuInfo, problems };
}
