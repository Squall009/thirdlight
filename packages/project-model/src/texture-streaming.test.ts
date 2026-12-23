import { describe, expect, it } from 'vitest';

import { textureHasStreamableChain, textureStreamingOf } from './texture-streaming';

const texture = (metrics: Record<string, unknown>, streaming?: boolean) => ({
  kind: 'texture',
  currentVersion: 1,
  versions: [{ version: 1, metrics: { format: 'ktx2', levels: 11, ...metrics } }],
  ...(streaming !== undefined ? { streaming } : {}),
});

describe('which textures stream by default', () => {
  it('a plain texture over the default edge', () => {
    expect(textureStreamingOf(texture({ width: 2048, height: 2048 }))).toBe(true);
    expect(textureStreamingOf(texture({ width: 1024, height: 1024 }))).toBe(false);
  });

  it('an array whose layers together are heavier than one texture of that edge', () => {
    expect(textureStreamingOf(texture({ width: 1024, height: 1024, layers: 44 }))).toBe(true);
    expect(textureStreamingOf(texture({ width: 512, height: 512, layers: 43 }))).toBe(true);
    expect(textureStreamingOf(texture({ width: 512, height: 512, layers: 4 }))).toBe(false);
  });

  it('the asset\'s own setting wins, where there is a chain to stream', () => {
    expect(textureStreamingOf(texture({ width: 1024, height: 1024, layers: 44 }, false))).toBe(false);
    expect(textureStreamingOf(texture({ width: 256, height: 256, layers: 2 }, true))).toBe(true);
    expect(textureStreamingOf(texture({ width: 128, height: 128, layers: 60 }, true))).toBe(false);
    expect(textureHasStreamableChain({ format: 'ktx2', width: 1024, height: 1024, layers: 44, levels: 1 })).toBe(false);
  });
});
