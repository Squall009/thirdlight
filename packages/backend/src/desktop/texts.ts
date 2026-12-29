/**
 * The small text files a desktop build carries beside the program: the README a player reads first, `flags.txt`,
 * and on Linux `run.sh` and a `.desktop` template. They are the shell's own files, so the packager scans them with
 * the shell (no web addresses, no tokens): instructions name menus and folders, never links.
 */
import type { DesktopPlatform } from './cache';

/** A game's names in a build: the program and window name, and the Linux file name. */
export interface GameNames {
  /** `[A-Za-z0-9 _-]`, 1–64 characters: Windows' folder, the window title, the shell's `app.json` name. */
  readonly display: string;
  /** `display` without its spaces: Windows' `.exe` (Chromium names the program in a command that takes none: the shell's `graphicsLauncher`). */
  readonly program: string;
  /** Lower case with `-` for spaces: Linux's folder and program (no quoting needed in a terminal). */
  readonly file: string;
}

const NAME_MAX = 64;

/** The game's names from the project's name (only characters every file system takes), else its id. */
export function gameNames(projectName: string, projectId: string): GameNames {
  let display = projectName.replace(/[^A-Za-z0-9 _-]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
  if (display === '') display = projectId.slice(0, NAME_MAX);
  return { display, program: display.replace(/ /g, ''), file: display.toLowerCase().replace(/ /g, '-') };
}

/** `flags.txt`: comments only at first; a player adds lines. */
export function flagsText(platform: DesktopPlatform): string {
  const lines = [
    '# Chromium switches this game starts with, one per line: --switch or --switch=value.',
    '# Lines starting with # are ignored. A line naming a switch the game sets by default replaces that default.',
    '#',
    '# Four switches of the game itself:',
    '#   --tl-gpu-info              opens Chromium\'s GPU report instead of the game (why WebGPU does or does not start)',
    '#   --tl-no-default-gpu-flags  starts without the GPU switches the game adds on Linux',
    '#   --tl-gpu-fallback          lets Chromium go on in a lesser graphics mode after three crashes of its graphics',
    '#   --tl-small-shader-store    keeps little of what the shaders were compiled to for the next start (it loads longer)',
  ];
  if (platform === 'linux-x64') {
    lines.push(
      '#',
      '# On Linux and the Steam Deck the game starts WebGPU on Vulkan with:',
      '#   --enable-unsafe-webgpu --ignore-gpu-blocklist --enable-features=Vulkan --ozone-platform=x11',
      '# When the game says WebGPU did not start, try one at a time:',
      '#   without Vulkan: these four lines',
      '#     --tl-no-default-gpu-flags',
      '#     --enable-unsafe-webgpu',
      '#     --ignore-gpu-blocklist',
      '#     --ozone-platform=x11',
      '#   or add: --use-angle=vulkan',
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The README beside the program. */
export function readmeText(platform: DesktopPlatform, names: GameNames, projectId: string, revision: number): string {
  const common = [
    `${names.display} (revision ${revision})`,
    '',
    'Saves: the game keeps its saves in a folder of its own, the same for every version of this game:',
    platform === 'windows-x64' ? `  %APPDATA%\\Thirdlight\\${projectId}` : `  ~/.config/Thirdlight/${projectId}`,
    'Deleting that folder starts the game afresh.',
    '',
    'Window: the game starts fullscreen, and later as you left it. F11 or Alt+Enter switches between fullscreen',
    'and a window, and so does the game\'s graphics menu where it has one.',
    'Esc belongs to the game. Closing the window (or Alt+F4) quits.',
    '',
    'flags.txt (beside the program) lists Chromium switches the game starts with; it explains itself.',
    'When the game says WebGPU did not start, put --tl-gpu-info on a line of its own in flags.txt and start',
    'the game: it shows Chromium\'s GPU report instead, which says why.',
  ];
  if (platform === 'windows-x64') {
    return `${[
      ...common,
      '',
      'Windows',
      '-------',
      '1. Before extracting: right-click the downloaded zip, choose Properties, tick "Unblock" and press OK.',
      '   Windows then does not warn about each file of the game.',
      '2. Extract the WHOLE zip (right-click, "Extract All..."). Running the program from inside the zip does not work.',
      `3. Run ${names.program}.exe in the extracted folder.`,
      '   The program is not signed: if SmartScreen says "Windows protected your PC", choose "More info" and then',
      '   "Run anyway".',
    ].join('\n')}\n`;
  }
  return `${[
    ...common,
    '',
    'Linux',
    '-----',
    `1. Unpack the archive: tar -xzf <the file>.tar.gz (or your file manager's "Extract here").`,
    `2. Start the game with run.sh in the ${names.file} folder (double-click it, or ./run.sh in a terminal).`,
    '   run.sh keeps Chromium\'s sandbox on. Where the system does not allow it (some distributions restrict',
    '   user namespaces), run.sh starts the game without the sandbox and prints why.',
    `3. A menu entry: ${names.file}.desktop.in is a template. Replace each @DIR@ in it with the folder's full`,
    `   path and save it as ~/.local/share/applications/${names.file}.desktop.`,
    '',
    'Steam Deck',
    '----------',
    '1. In Desktop Mode, copy the archive to the Deck and unpack it (Dolphin: right-click, "Extract here").',
    '2. Open Steam, choose Games > "Add a Non-Steam Game to My Library...", press "Browse...", pick run.sh in',
    `   the ${names.file} folder (set the file type to "All files" to see it) and add it.`,
    '3. In the new shortcut\'s Properties > Controller, pick the controller layout "Gamepad".',
    '4. Return to Game Mode and start the game from your library. Press any button once after it starts: the',
    '   game sees the controller only after its first input.',
    `Saves are in ~/.config/Thirdlight/${projectId}; flags.txt is in the ${names.file} folder beside run.sh.`,
    'Steam\'s "Exit game" quits the game properly (its saves are written first).',
  ].join('\n')}\n`;
}

/**
 * `run.sh`: the Linux entry. It runs from its own real folder (a symlink or a Steam shortcut may start it from
 * anywhere) and keeps the sandbox on unless the system's user namespaces are restricted, the one case where
 * Chromium's sandbox cannot start; then it says why it turned it off.
 */
export function runShText(binary: string): string {
  return `#!/bin/sh
cd "$(dirname "$(readlink -f "$0")")" || exit 1
why=""
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = "1" ]; then
  why="AppArmor restricts unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1)"
elif [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null)" = "0" ]; then
  why="unprivileged user namespaces are off (kernel.unprivileged_userns_clone = 0)"
elif [ "$(cat /proc/sys/user/max_user_namespaces 2>/dev/null)" = "0" ]; then
  why="user namespaces are off (user.max_user_namespaces = 0)"
elif command -v unshare >/dev/null 2>&1 && ! unshare -Ur true >/dev/null 2>&1; then
  why="this user may not make a user namespace (unshare -Ur fails)"
fi
nosandbox=""
if [ -n "$why" ]; then
  echo "${binary}: starting without Chromium's sandbox: $why" >&2
  nosandbox="--no-sandbox"
fi
exec ./${binary} $nosandbox "$@"
`;
}

/** A `.desktop` menu entry template; `@DIR@` is the unpacked folder (the README says where it goes). */
export function desktopEntryText(names: GameNames): string {
  return `[Desktop Entry]
Type=Application
Name=${names.display}
Exec="@DIR@/run.sh"
Path=@DIR@
Terminal=false
Categories=Game;
`;
}
