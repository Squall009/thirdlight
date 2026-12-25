/**
 * Compute pipelines compiled beside the frames: nobody waits for one, a refused one is reported by the device as any
 * other, and of a pass's variants none runs that lacks the code its run needs.
 */
import { describe, expect, it, vi } from 'vitest';

import { computeTestDevice, settled } from './compute-device-fixture';
import { buildComputePipeline, compileCompute, PipelineBuild, PipelineVariants } from './compute-pipelines';

const named = (label: string): Record<string, unknown> => ({ label });

describe('compute pipelines', () => {
  it('are there once the device compiled them, and never asked for the way frames wait for', async () => {
    const d = computeTestDevice();
    const build = new PipelineBuild(d.device, named('light'));
    await settled();
    expect(build.ready).toBeNull();
    expect(d.asked.map((a) => a.label)).toEqual(['light']);
    await d.give();
    expect(build.ready).toMatchObject({ label: 'light' });
    expect(d.atOnce).toEqual([]);
  });

  it('refused, are made the plain way, whose fault the device reports', async () => {
    const d = computeTestDevice();
    const build = buildComputePipeline(d.device, named('light'));
    d.asked[0]!.refuse();
    expect(await build).toMatchObject({ label: 'light' });
    expect(d.atOnce).toEqual(['light']);
  });

  it('are made at once by a device that knows no other way', () => {
    const d = computeTestDevice(false);
    expect(new PipelineBuild(d.device, named('light')).ready).toMatchObject({ label: 'light' });
  });

  it('of a whole program reject with what is wrong with it', async () => {
    const d = computeTestDevice();
    const module = { getCompilationInfo: async () => ({ messages: [{ type: 'warning', lineNum: 1, message: 'odd' }, { type: 'error', lineNum: 3, message: 'no such type' }] }) };
    vi.spyOn(d.device as unknown as { createShaderModule(): unknown }, 'createShaderModule').mockReturnValue(module);
    await expect(compileCompute(d.device, 'fn main() {}', 'rays')).rejects.toThrow('rays WGSL: 3: no such type');
    expect(d.asked).toEqual([]);
  });
});

describe("a pass's variants", () => {
  it('stand in for one being compiled only where they have all its code', async () => {
    const d = computeTestDevice();
    const passes = new PipelineVariants((v) => new PipelineBuild(d.device, named(`v${v}`)));
    // The plain one is there; a run that needs more code waits for its own.
    expect(passes.get(0)).toBeNull();
    await d.give();
    expect(passes.get(0)).toMatchObject({ label: 'v0' });
    expect(passes.get(1)).toBeNull();
    await d.give();
    expect(passes.get(1)).toMatchObject({ label: 'v1' });
    // Needing both codes, neither alone will do.
    expect(passes.get(3)).toBeNull();
    await d.give();
    expect(passes.get(3)).toMatchObject({ label: 'v3' });
    // The other one alone: both codes stand in until its own is there.
    expect(passes.get(2)).toMatchObject({ label: 'v3' });
    await d.give();
    expect(passes.get(2)).toMatchObject({ label: 'v2' });
    // Each was asked for once.
    passes.get(0);
    passes.get(3);
    expect(d.asked).toEqual([]);
    expect(d.atOnce).toEqual([]);
  });
});
