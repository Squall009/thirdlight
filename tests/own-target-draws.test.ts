/**
 * Draws into a target of their own in three-adapter go through one helper (`own-target-draw.ts`), so none can leave
 * a scene pass's outputs bound to its own target (an empty output struct, a dropped command buffer): a source check,
 * beside the helper's behaviour units in the package.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Where the renderer's target or outputs may be set in this package, and why there: every other draw into a target
 * of its own goes through `drawIntoOwnTarget`, so none can leave the scene's outputs bound to its target.
 */
const OWNERS: Readonly<Record<string, string>> = {
  'own-target-draw.ts': 'the helper itself',
  'environment-nodes.ts': "the scene pass's own outputs, and the precompile that holds a pass's target and outputs across an async compile",
  'node-builds.ts': "the precompile hook that ends each build with the target and outputs it began with (three's internals)",
};

/** The draws that used to set a target of their own by hand: each goes through the helper now. */
const OWN_TARGET_DRAWS = [
  'voxel-far-palette.ts',
  'exposure-meter.ts',
  'cookie-decode.ts',
  'surface-probe-sky.ts',
  'decal-view-pages.ts',
  'voxel-far-visibility.ts',
  'occlusion-oracle.ts',
  'gpu-headroom.ts',
  'impostor.ts',
  'shadow-atlas-draw.ts',
  'post-reflections-pass.ts',
];

describe('render targets in three-adapter', () => {
  const dir = new URL('../packages/three-adapter/src/', import.meta.url);
  const sources = readdirSync(dir)
    .filter((f: string) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => ({ file: f, text: readFileSync(new URL(f, dir), 'utf8') }));

  it('sets the renderer target or outputs only in the helper and its listed owners', () => {
    // Plain, non-null asserted (`!`) and optional (`?.`) calls alike.
    const setters = /\.(setRenderTarget|setMRT)\s*(!|\?\.)?\s*\(/;
    const outside = sources.filter((s) => setters.test(s.text) && OWNERS[s.file] === undefined).map((s) => s.file);
    expect(outside).toEqual([]);
    // Each owner still sets one (a stale entry would let a new draw hide behind it).
    for (const owner of Object.keys(OWNERS)) expect(setters.test(sources.find((s) => s.file === owner)?.text ?? ''), owner).toBe(true);
  });

  it('draws each target of its own through the helper', () => {
    for (const file of OWN_TARGET_DRAWS) expect(sources.find((s) => s.file === file)?.text.includes('drawIntoOwnTarget('), file).toBe(true);
  });
});
