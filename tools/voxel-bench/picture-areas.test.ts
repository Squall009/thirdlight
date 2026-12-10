import { describe, expect, it } from 'vitest';

import { pathArea, picturesForPaths } from './picture-areas';
import { PICTURES } from './picture-list';

const ALL = PICTURES.length;

describe('the pictures a change takes', () => {
  it('takes the whole set for an empty list, an unlisted package file, the lockfile and the picture code', () => {
    expect(ALL).toBe(104);
    expect(picturesForPaths([]).ids).toHaveLength(ALL);
    expect(picturesForPaths(['packages/three-adapter/src/voxel-surface.ts']).ids).toHaveLength(ALL);
    // A file nobody listed yet, beside area files: still the whole set.
    const mixed = picturesForPaths(['packages/workspace/src/voxel-fog.ts', 'packages/voxel/src/a-new-file.ts']);
    expect(mixed).toMatchObject({ all: true });
    expect(mixed.reason).toContain('packages/voxel/src/a-new-file.ts');
    expect(picturesForPaths(['package-lock.json']).ids).toHaveLength(ALL);
    expect(picturesForPaths(['tools/voxel-bench/picture-list.ts']).ids).toHaveLength(ALL);
    expect(picturesForPaths(['tools/voxel-bench/light-shots-cli.ts']).ids).toHaveLength(ALL);
    expect(picturesForPaths(['vitest.config.mts']).ids).toHaveLength(ALL);
  });

  it('takes nothing for documentation, tests, the MCP adapter, the protocol and the exporter\'s scan', () => {
    const none = picturesForPaths(['docs/plan-phase-53.md', 'AGENTS.md', 'tests/e2e/boot.e2e.ts', 'packages/voxel/src/far-field.test.ts', 'tools/voxel-bench/picture-list.test.ts', 'packages/mcp-adapter/src/server.ts', 'packages/protocol/src/index.ts', 'packages/exporter/src/scan.ts', 'tools/check-docs.mjs']);
    expect(none).toMatchObject({ all: false, ids: [] });
    expect(none.reason).toContain('0 of 104');
  });

  it('takes a fog file\'s fog pictures and nothing else', () => {
    const fog = picturesForPaths(['packages/workspace/src/voxel-fog.ts']);
    expect(fog.all).toBe(false);
    expect(fog.ids).toEqual(['L23', 'L24', 'L62', 'L64', 'L65', 'L66', 'L67', 'L68', 'E8', 'E10', 'E31', 'E32']);
  });

  it('takes the whole set for a file the shared material, shader, surface or stream code reads, whatever its name says', () => {
    // Height fog is applied on every material that takes fog; the cover tint source is the voxel ground's tint.
    for (const path of ['packages/three-adapter/src/height-fog.ts', 'packages/project-model/src/voxel-cover-tint-source.ts', 'packages/three-adapter/src/fog-light.ts', 'packages/three-adapter/src/voxel-cover-tint.ts', 'packages/three-adapter/src/voxel-light-volume-layout.ts', 'packages/voxel/src/fog/body.ts', 'packages/effects/src/noise.ts']) {
      expect(pathArea(path).area, path).toBe('shared');
      expect(picturesForPaths([path]).ids, path).toHaveLength(ALL);
    }
    // A new file named for an area is not the area's until it is listed.
    expect(picturesForPaths(['packages/three-adapter/src/fog-new-pass.ts']).ids).toHaveLength(ALL);
  });

  it('takes each area\'s pictures, and the union of several', () => {
    expect(picturesForPaths(['packages/workspace/src/voxel-water.ts']).ids).toHaveLength(15);
    expect(picturesForPaths(['packages/three-adapter/src/voxel-plants-draw.ts']).ids).toHaveLength(16);
    expect(picturesForPaths(['packages/editor/src/viewport/see-through-preview.ts']).ids).toEqual(['L47', 'E13', 'E24', 'E25', 'E26']);
    expect(picturesForPaths(['packages/three-adapter/src/voxel-light-volume-lanes.ts']).ids).toEqual(['L42', 'L43', 'L44', 'L45', 'L46', 'E27']);
    expect(picturesForPaths(['packages/effects/src/evaluator.ts']).ids).toEqual(['L54']);
    expect(picturesForPaths(['packages/editor/src/session/texture-sets.ts']).ids).toEqual(['L49', 'L50', 'L51', 'L52', 'L53']);
    expect(picturesForPaths(['packages/editor/src/ui/shell/useWaterTools.ts']).ids).toHaveLength(15);
    expect(picturesForPaths(['packages/editor/src/App.tsx']).ids).toHaveLength(32);
    // A path no list names is shared.
    expect(pathArea('packages/backend/src/voxel-seam-problems.ts').area).toBe('shared');
    const two = picturesForPaths(['packages/effects/src/evaluator.ts', 'packages/editor/src/viewport/see-through-preview.ts', 'docs/pictures.md']);
    expect(two.ids).toEqual(['L47', 'L54', 'E13', 'E24', 'E25', 'E26']);
    expect(two.reason).toContain('effects (1 path)');
  });
});
