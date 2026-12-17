import { describe, expect, it } from 'vitest';
import { GAME_URL, gameUrlFor } from './policy';
import { defaultSwitches, parseFlags, planSwitches } from './switches';

const none = (): boolean => false;
const line = (s: { name: string; value?: string }): string => (s.value === undefined ? `--${s.name}` : `--${s.name}=${s.value}`);

describe('switches: the Chromium switches a desktop build starts with', () => {
  it('lists none for Windows and the GPU defaults for Linux', () => {
    expect(planSwitches('win32', '', none).append).toEqual([]);
    expect(planSwitches('linux', '', none).append.map(line)).toEqual(['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--ozone-platform=x11']);
    expect(defaultSwitches('linux').some((s) => s.name === 'use-angle')).toBe(false);
  });

  it('merges every enable-features value into one switch and lets flags.txt override a default', () => {
    const text = '# player flags\n\n--enable-features=WebGPUDeveloperFeatures, Vulkan\r\n--ozone-platform=wayland\n--use-angle=vulkan\nnot a flag\n';
    const plan = planSwitches('linux', text, none);
    const lines = plan.append.map(line);
    expect(lines.filter((l) => l.startsWith('--enable-features'))).toEqual(['--enable-features=Vulkan,WebGPUDeveloperFeatures']);
    expect(lines.filter((l) => l.startsWith('--ozone-platform'))).toEqual(['--ozone-platform=wayland']);
    expect(lines).toContain('--use-angle=vulkan');
    expect(plan.append).toHaveLength(5);
    expect(plan.problems).toEqual(['flags.txt line 6: not a --switch[=value] line, ignored']);
    expect(planSwitches('win32', '--enable-features=A\n--enable-features=B,A', none).append.map(line)).toEqual(['--enable-features=A,B']);
  });

  it('--tl-no-default-gpu-flags leaves no defaults; --tl-gpu-info is read, neither reaches Chromium', () => {
    const plan = planSwitches('linux', '--tl-no-default-gpu-flags\n--tl-gpu-info\n', none);
    expect(plan.append).toEqual([]);
    expect(plan.gpuInfo).toBe(true);
    expect(planSwitches('linux', '--tl-no-default-gpu-flags\n--enable-features=Vulkan', none).append.map(line)).toEqual(['--enable-features=Vulkan']);
    expect(planSwitches('linux', '', (n) => n === 'tl-gpu-info').gpuInfo).toBe(true);
    expect(planSwitches('linux', '--tl-typo', none).problems).toHaveLength(1);
  });

  it('skips a switch the command line already sets', () => {
    const plan = planSwitches('linux', '--ozone-platform=x11', (n) => n === 'ozone-platform' || n === 'enable-features');
    expect(plan.append.map((s) => s.name)).toEqual(['enable-unsafe-webgpu', 'ignore-gpu-blocklist']);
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
});
