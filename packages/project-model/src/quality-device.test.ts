import { describe, expect, it } from 'vitest';

import { deviceGpuClassOf, deviceLightingTier, deviceQualityLevel } from './quality-device';
import { DEFAULT_QUALITY_LEVELS, type QualityLevelConfig } from './quality-levels';

describe('the device\'s lighting tier', () => {
  it('WebGL 2, software adapters and Intel integrated GPUs are low; Apple and AMD APUs medium; discrete high; phones low; the rest medium', () => {
    expect(deviceLightingTier({ api: 'webgl2', vendor: 'nvidia' }).tier).toBe('low');
    // This host's Iris Xe as Chrome reports it: the floor GPU starts at low.
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', architecture: 'gen-12lp' })).toMatchObject({ tier: 'low', gpu: 'intel-integrated' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', architecture: 'xe-lpg' })).toMatchObject({ tier: 'low', gpu: 'intel-integrated' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', architecture: 'gen-9' }).tier).toBe('low');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', description: 'Intel(R) Arc(TM) A770 Graphics' }).tier).toBe('high');
    expect(deviceGpuClassOf({ api: 'webgpu', vendor: 'intel', architecture: 'xe-hpg' })).toBe('discrete');
    expect(deviceGpuClassOf({ api: 'webgpu', vendor: 'intel', architecture: 'xe2-hpg' })).toBe('discrete');
    // Intel's "Arc Graphics" of its Core Ultra parts is integrated (low): the architecture decides first, then the
    // description's model number; a discrete Arc card stays high either way.
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', architecture: 'xe-lpg', description: 'Intel(R) Arc(TM) Graphics' })).toMatchObject({ tier: 'low', gpu: 'intel-integrated' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', architecture: 'xe2-lpg', description: 'Intel(R) Arc(TM) 140V GPU (16GB)' })).toMatchObject({ tier: 'low', gpu: 'intel-integrated' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', description: 'Intel(R) Arc(TM) Graphics' })).toMatchObject({ tier: 'low', gpu: 'intel-integrated' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', description: 'Intel(R) Arc(TM) 130T GPU (16GB)' }).tier).toBe('low');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', architecture: 'xe-hpg', description: 'Intel(R) Arc(TM) A770 Graphics' })).toMatchObject({ tier: 'high', gpu: 'discrete' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', architecture: 'xe2-hpg', description: 'Intel(R) Arc(TM) B580 Graphics' })).toMatchObject({ tier: 'high', gpu: 'discrete' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', description: 'Intel(R) Arc(TM) B580 Graphics' }).tier).toBe('high');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', description: 'Intel(R) Arc(TM) Pro A60 Graphics' }).tier).toBe('high');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'nvidia', architecture: 'ampere' }).tier).toBe('high');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'apple', architecture: 'common-3' }).tier).toBe('medium');
    expect(deviceGpuClassOf({ api: 'webgpu', vendor: 'amd', architecture: 'rdna-3', description: 'AMD Radeon RX 7800 XT' })).toBe('discrete');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'amd', architecture: 'rdna-2', description: 'AMD Radeon(TM) Graphics' })).toMatchObject({ tier: 'medium', gpu: 'integrated' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'apple', architecture: 'metal-3' })).toMatchObject({ tier: 'medium', gpu: 'integrated' });
    expect(deviceGpuClassOf({ api: 'webgpu', vendor: 'amd', architecture: 'rdna-3' })).toBe('unknown');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'amd', architecture: 'rdna-3' }).tier).toBe('medium');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'qualcomm', architecture: 'adreno-7xx' }).tier).toBe('low');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'arm', architecture: 'valhall' }).tier).toBe('low');
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'google', architecture: 'swiftshader' })).toMatchObject({ tier: 'low', gpu: 'software' });
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'nvidia', isFallbackAdapter: true }).tier).toBe('low');
    expect(deviceLightingTier({ api: 'webgpu' })).toMatchObject({ tier: 'medium', gpu: 'unknown' });
    // The rule's line names what was read.
    expect(deviceLightingTier({ api: 'webgpu', vendor: 'intel', architecture: 'gen-12lp' }).reason).toBe('WebGPU, intel gen-12lp: intel-integrated GPU → low');
  });

  it('a device starts at the highest level whose tier it fits; a level without a tier counts as the default tier', () => {
    expect(deviceQualityLevel(DEFAULT_QUALITY_LEVELS, 'low')?.id).toBe('low');
    expect(deviceQualityLevel(DEFAULT_QUALITY_LEVELS, 'medium')?.id).toBe('medium');
    expect(deviceQualityLevel(DEFAULT_QUALITY_LEVELS, 'high')?.id).toBe('high');
    const own: QualityLevelConfig[] = [{ id: 'potato', lighting: 'medium' }, { id: 'nice', lighting: 'medium', renderScale: 1 }, { id: 'ultra', lighting: 'high' }];
    expect(deviceQualityLevel(own, 'medium')?.id).toBe('nice');
    // None fits: the lowest.
    expect(deviceQualityLevel(own, 'low')?.id).toBe('potato');
    // Levels that name no tier are the default tier (medium): the highest on a medium or high device, the lowest on a low one.
    expect(deviceQualityLevel([{ id: 'a' }, { id: 'b' }], 'high')?.id).toBe('b');
    expect(deviceQualityLevel([{ id: 'a' }, { id: 'b' }], 'low')?.id).toBe('a');
    expect(deviceQualityLevel([{ id: 'a' }, { id: 'b', lighting: 'high' }], 'medium')?.id).toBe('a');
  });
});
