/**
 * Fluids in the Scene view: they move (the liquid draws hold the material
 * library's clock, its wind held as the view holds it), the view's settle
 * signal (`data-frame-wanted`, what a still picture waits for) does not count
 * the frames they ask for, and the run-time settle is never stepped there.
 *
 * - the marks: a frame asked only for a moving fluid leaves the signal at 0;
 *   one asked for anything else sets it until a frame is drawn with nothing
 *   more asked but the fluid (the viewport's requestRender calls, in order);
 * - the Scene view's liquid draws keep the clock (`fluidAnimated`);
 * - the settle: no editor source names the run-time settle or the simulation
 *   thread's world host that steps it, so only Play's and an export's
 *   simulation run it (the editor's water bodies regenerate exactly instead).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ViewMarks } from '../packages/editor/src/viewport/view-marks';

const EDITOR = resolve(import.meta.dirname, '..', 'packages', 'editor', 'src');

function fakeRoot(): HTMLElement & { attrs: Map<string, string> } {
  const attrs = new Map<string, string>();
  return { attrs, setAttribute: (k: string, v: string) => void attrs.set(k, v), getAttribute: (k: string) => attrs.get(k) ?? null } as unknown as HTMLElement & { attrs: Map<string, string> };
}

/** The viewport's frame loop over the marks (its requestRender): `asks` made while each frame draws, in frames. */
function frames(marks: ViewMarks, root: HTMLElement, frameAsks: ReadonlyArray<readonly boolean[]>): string[] {
  const seen: string[] = [];
  let queued = false;
  const request = (fluidOnly: boolean): void => {
    marks.ask(root, fluidOnly);
    queued = true;
  };
  request(false);
  for (const asks of frameAsks) {
    queued = false;
    marks.begin();
    for (const fluidOnly of asks) request(fluidOnly);
    if (!queued || !marks.asked()) marks.wanted(root, false);
    seen.push(root.getAttribute('data-frame-wanted') ?? '');
  }
  return seen;
}

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('fluids in the Scene view', () => {
  it("a frame asked only for a moving fluid leaves the settle signal at 0; anything else holds it until drawn", () => {
    const root = fakeRoot();
    // An edit's frame, then a fluid asking frame after frame: settled after the first.
    expect(frames(new ViewMarks(), root, [[true], [true], [true]])).toEqual(['0', '0', '0']);
    const root2 = fakeRoot();
    // A fade over three frames beside the fluid: wanted until the fade stops asking.
    expect(frames(new ViewMarks(), root2, [[true, false], [false, true], [true], [true]])).toEqual(['1', '1', '0', '0']);
    // Nothing at all asked: settled.
    expect(frames(new ViewMarks(), fakeRoot(), [[]])).toEqual(['0']);
  });

  it("the Scene view's liquid draws keep the clock running", () => {
    const text = readFileSync(join(EDITOR, 'viewport', 'scene-voxels.ts'), 'utf8');
    expect(text).toMatch(/fluidAnimated: true/);
    expect(readFileSync(join(EDITOR, 'viewport', 'viewport.ts'), 'utf8')).toMatch(/this\.requestRender\(!busy && !this\.assets\.materialLibrary\.animated\(true\)\)/);
  });

  it('no editor source names the run-time settle or the world host that steps it', () => {
    const named = sources(EDITOR).filter((f) => /\b(FluidSettle|WorldSettle|settleStep|VoxelWorldHost|voxel-world-settle|fluidSettle)\b/.test(readFileSync(f, 'utf8')));
    expect(named.map((f) => relative(EDITOR, f))).toEqual([]);
  });
});
