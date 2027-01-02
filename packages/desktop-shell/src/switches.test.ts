import { describe, expect, it } from 'vitest';
import { GAME_URL, gameUrlFor } from './policy';
import { defaultSwitches, graphicsLauncher, KEEP_GRAPHICS_MODE, parseFlags, planSwitches as planAll, SCRIPT_ENGINE, SCRIPT_ROOM_FROM_BYTES, scriptEngineFlags, SHADER_STORE_KIB } from './switches';

const none = (): boolean => false;
const line = (s: { name: string; value?: string }): string => (s.value === undefined ? `--${s.name}` : `--${s.name}=${s.value}`);
const keep = `--${KEEP_GRAPHICS_MODE}`;
/** The plan without what the script engine is started with, which every one has (its own test is below). */
const planSwitches = (...a: Parameters<typeof planAll>): ReturnType<typeof planAll> => {
  const plan = planAll(...a);
  return { ...plan, append: plan.append.filter((s) => s.name !== SCRIPT_ENGINE) };
};

describe('switches: the Chromium switches a desktop build starts with', () => {
  it('lists none for Windows and the GPU defaults for Linux; both stay in their graphics mode', () => {
    expect(planSwitches('win32', '', none).append.map(line)).toEqual([keep]);
    expect(planSwitches('linux', '', none).append.map(line)).toEqual(['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--ozone-platform=x11', keep]);
    expect(defaultSwitches('linux').some((s) => s.name === 'use-angle')).toBe(false);
  });

  it('--tl-gpu-fallback leaves Chromium its lesser graphics modes, the platform keeps its defaults', () => {
    const plan = planSwitches('linux', '', (n) => n === 'tl-gpu-fallback');
    expect(plan.gpuFallback).toBe(true);
    expect(plan.append).toEqual(defaultSwitches('linux'));
    expect(plan.problems).toEqual([]);
    expect(planSwitches('win32', '--tl-gpu-fallback\n', none)).toMatchObject({ gpuFallback: true, append: [], problems: [] });
    expect(planSwitches('win32', '', none).gpuFallback).toBe(false);
  });

  it('starts the graphics process with room for what the shaders were compiled to: its switch goes with the command that starts it, the folder keeps as much', () => {
    const room = `--gpu-disk-cache-size-kb=${SHADER_STORE_KIB}`;
    const windows = planSwitches('win32', '', none, undefined, '.\\MyGame.exe');
    expect(windows).toMatchObject({ shaderStore: true, problems: [] });
    expect(windows.append.map(line)).toEqual([keep, room, `--gpu-launcher=.\\MyGame.exe ${room}`]);
    expect(planSwitches('linux', '', none, undefined, '/proc/self/exe').append.map(line).slice(-2)).toEqual([room, `--gpu-launcher=/proc/self/exe ${room}`]);
    // As much as a player's file or the command line says, in both processes.
    expect(planSwitches('win32', '--gpu-disk-cache-size-kb=4096\n', none, undefined, '.\\MyGame.exe').append.map(line)).toEqual([keep, '--gpu-disk-cache-size-kb=4096', '--gpu-launcher=.\\MyGame.exe --gpu-disk-cache-size-kb=4096']);
    expect(planSwitches('win32', '', (n) => n === 'gpu-disk-cache-size-kb', () => '8192', '.\\MyGame.exe').append.map(line)).toEqual([keep, '--gpu-launcher=.\\MyGame.exe --gpu-disk-cache-size-kb=8192']);
    // Chromium's own start: asked for, where a lesser graphics mode is tried, where the program cannot be named, and by a launcher of the player's.
    const chromiums = [
      planSwitches('win32', '--tl-small-shader-store', none, undefined, '.\\MyGame.exe'),
      planSwitches('win32', '', (n) => n === 'tl-small-shader-store', undefined, '.\\MyGame.exe'),
      planSwitches('win32', '', none, undefined, null),
    ];
    for (const plan of chromiums) expect([plan.shaderStore, plan.append.map(line), plan.problems]).toEqual([false, [keep], []]);
    expect(planSwitches('win32', '--tl-gpu-fallback', none, undefined, '.\\MyGame.exe')).toMatchObject({ shaderStore: false, append: [] });
    expect(planSwitches('win32', '', (n) => n === 'gpu-launcher', undefined, '.\\MyGame.exe')).toMatchObject({ shaderStore: false, append: [{ name: KEEP_GRAPHICS_MODE }] });
    expect(planSwitches('win32', '--gpu-launcher=debugger.exe', none, undefined, '.\\MyGame.exe').append.filter((s) => s.name === 'gpu-launcher')).toEqual([{ name: 'gpu-launcher', value: 'debugger.exe' }]);
  });

  it('starts the script engine with what a page that draws a large scene needs: room for what a frame lets go where the machine has it', () => {
    const engine = (text: string, bytes: number | null, set: (name: string) => boolean = none): string | undefined => planAll('win32', text, set, undefined, null, bytes).append.find((s) => s.name === SCRIPT_ENGINE)?.value;
    const small = engine('', null)!;
    const large = engine('', SCRIPT_ROOM_FROM_BYTES)!;
    expect(small).toBe(scriptEngineFlags(null));
    expect(small).not.toContain('semi-space');
    expect([engine('', SCRIPT_ROOM_FROM_BYTES - 1), engine('', 64 * 2 ** 30)]).toEqual([small, large]);
    expect(large.split(' ')).toEqual(expect.arrayContaining([...small.split(' '), '--max-semi-space-size=64']));
    // A player's own come after them: the engine takes the later of two.
    expect(engine('--js-flags=--max-semi-space-size=16 --trace-gc\n', 64 * 2 ** 30)).toBe(`${large} --max-semi-space-size=16 --trace-gc`);
    expect(engine('', null, (n) => n === SCRIPT_ENGINE)).toBeUndefined();
  });

  it('names the program from its own folder, and not at all where its name has what the command cannot hold', () => {
    expect(graphicsLauncher('win32', 'D:\\Games and more\\My Game\\MyGame.exe')).toBe('.\\MyGame.exe');
    expect(graphicsLauncher('win32', '\\\\server\\share\\My Game\\MyGame.exe')).toBe('.\\MyGame.exe');
    for (const name of ['My Game.exe', "Game's.exe", 'a"b.exe']) expect(graphicsLauncher('win32', `C:\\Games\\${name}`), name).toBeNull();
    expect(graphicsLauncher('linux', '/home/deck/My Game/my-game')).toBe('/proc/self/exe');
    expect(graphicsLauncher('darwin', '/Applications/MyGame')).toBeNull();
  });

  it('merges every enable-features value into one switch and lets flags.txt override a default', () => {
    const text = '# player flags\n\n--enable-features=WebGPUDeveloperFeatures, Vulkan\r\n--ozone-platform=wayland\n--use-angle=vulkan\nnot a flag\n';
    const plan = planSwitches('linux', text, none);
    const lines = plan.append.map(line);
    expect(lines.filter((l) => l.startsWith('--enable-features'))).toEqual(['--enable-features=Vulkan,WebGPUDeveloperFeatures']);
    expect(lines.filter((l) => l.startsWith('--ozone-platform'))).toEqual(['--ozone-platform=wayland']);
    expect(lines).toContain('--use-angle=vulkan');
    expect(plan.append).toHaveLength(6);
    expect(plan.problems).toEqual(['flags.txt line 6: not a --switch[=value] line, ignored']);
    expect(planSwitches('win32', '--enable-features=A\n--enable-features=B,A', none).append.map(line)).toEqual([keep, '--enable-features=A,B']);
  });

  it('--tl-no-default-gpu-flags leaves no defaults; --tl-gpu-info is read, neither reaches Chromium', () => {
    const plan = planSwitches('linux', '--tl-no-default-gpu-flags\n--tl-gpu-info\n', none);
    expect(plan.append.map(line)).toEqual([keep]);
    expect(plan.gpuInfo).toBe(true);
    expect(planSwitches('linux', '--tl-no-default-gpu-flags\n--enable-features=Vulkan', none).append.map(line)).toEqual([keep, '--enable-features=Vulkan']);
    expect(planSwitches('linux', '', (n) => n === 'tl-gpu-info').gpuInfo).toBe(true);
    expect(planSwitches('linux', '--tl-typo', none).problems).toHaveLength(1);
  });

  it('skips a switch the command line already sets', () => {
    const plan = planSwitches('linux', '--ozone-platform=x11', (n) => n === 'ozone-platform' || n === 'enable-features');
    expect(plan.append.map((s) => s.name)).toEqual(['enable-unsafe-webgpu', 'ignore-gpu-blocklist', KEEP_GRAPHICS_MODE]);
    expect(plan.problems).toHaveLength(3);
  });

  it('parses value-less and valued switches only', () => {
    expect(parseFlags('--a\n--b=c=d\n-c\n--\n').switches).toEqual([{ name: 'a' }, { name: 'b', value: 'c=d' }]);
  });

  it('--tl-capture from flags.txt or the command line reaches the game URL; a bad value is a problem line and no capture', () => {
    const fromFile = planSwitches('linux', '--tl-capture=60\n', none);
    expect(fromFile.capture).toBe(60);
    expect(fromFile.problems).toEqual([]);
    expect(fromFile.append.some((s) => s.name.startsWith('tl-'))).toBe(false);
    // Steam's launch options are the command line: it wins over the file.
    const fromLine = planSwitches('linux', '--tl-capture=60', (n) => n === 'tl-capture', (n) => (n === 'tl-capture' ? '120' : ''));
    expect(fromLine.capture).toBe(120);
    const url = new URL(gameUrlFor(16 * 2 ** 30, fromLine.capture));
    expect(url.searchParams.get('capture')).toBe('120');
    expect(url.searchParams.get('sysmem')).toBe('16');
    expect(gameUrlFor(null, 60)).toBe(`${GAME_URL}?capture=60`);
    expect(planSwitches('win32', '', none).capture).toBeNull();
    for (const bad of ['--tl-capture', '--tl-capture=5', '--tl-capture=1m', '--tl-capture=-60', '--tl-capture=']) {
      const plan = planSwitches('linux', bad, none);
      expect(plan.capture, bad).toBeNull();
      expect(plan.problems, bad).toHaveLength(1);
      expect(plan.problems[0], bad).toMatch(/^--tl-capture: /);
    }
    expect(planSwitches('linux', '', (n) => n === 'tl-capture', () => '9').capture).toBeNull();
  });

  it('--tl-page passes listed names and values into the game URL; anything off the list is a problem line and not passed', () => {
    const text = '--tl-page=occlusion=off\n--tl-page=lateCopies=same,frameRateCap=60\n--tl-page=pacing=median\n--tl-page=frameRateCap=45\n--tl-page=renderer=webgl2\n--tl-page=occlusion=off&x=1\n--tl-page=fetch=https\n';
    const plan = planSwitches('linux', text, none);
    expect(plan.page).toEqual([{ name: 'occlusion', value: 'off' }, { name: 'lateCopies', value: 'same' }, { name: 'frameRateCap', value: '60' }]);
    expect(plan.problems).toHaveLength(5);
    expect(plan.problems.every((p) => p.startsWith('--tl-page: ') && p.endsWith('not passed'))).toBe(true);
    expect(plan.append.some((s) => s.name.startsWith('tl-'))).toBe(false);
    const url = new URL(gameUrlFor(null, 60, plan.page));
    expect([...url.searchParams]).toEqual([['capture', '60'], ['occlusion', 'off'], ['lateCopies', 'same'], ['frameRateCap', '60']]);
    // The command line (Steam's launch options) adds to the file's; a name given again keeps its last value.
    const line = planSwitches('linux', '--tl-page=frameRateCap=30', (n) => n === 'tl-page', () => 'frameRateCap=none,poseSkip=off');
    expect(line.page).toEqual([{ name: 'frameRateCap', value: 'none' }, { name: 'poseSkip', value: 'off' }]);
    // The URL takes only listed pairs, whatever it is handed.
    expect(gameUrlFor(null, null, [{ name: 'renderer', value: 'webgl2' }, { name: 'occlusion', value: 'on' }])).toBe(GAME_URL);
  });

  it('--tl-cpu-profile only with --tl-capture; --tl-trace takes 10 to 30 seconds', () => {
    expect(planSwitches('linux', '--tl-capture=60\n--tl-cpu-profile\n', none)).toMatchObject({ cpuProfile: true, problems: [] });
    const repeat = '--tl-capture=60\n--tl-cpu-profile=repeat';
    expect(planSwitches('win32', repeat, none).cpuProfile).toBe('repeat');
    expect(planSwitches('win32', repeat, (name) => name === 'tl-cpu-profile').cpuProfile).toBe(true);
    expect(planSwitches('win32', repeat + 'x', none).cpuProfile).toBe(false);
    const alone = planSwitches('linux', '--tl-cpu-profile\n', none);
    expect(alone.cpuProfile).toBe(false);
    expect(alone.problems).toEqual(['--tl-cpu-profile needs --tl-capture; no CPU profile']);
    expect(planSwitches('linux', '', none)).toMatchObject({ cpuProfile: false, trace: null, page: [] });
    expect(planSwitches('linux', '--tl-trace=20\n', none)).toMatchObject({ trace: 20, problems: [] });
    expect(planSwitches('linux', '', (n) => n === 'tl-trace', () => '30').trace).toBe(30);
    for (const bad of ['--tl-trace', '--tl-trace=9', '--tl-trace=31', '--tl-trace=20s']) {
      const plan = planSwitches('linux', bad, none);
      expect(plan.trace, bad).toBeNull();
      expect(plan.problems, bad).toHaveLength(1);
    }
  });
});
