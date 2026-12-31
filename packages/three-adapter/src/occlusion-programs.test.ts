/**
 * The depth pyramid's and the tests' programs, built beside the frames: which of them a frame waits for, what it draws
 * until they are there, and what is read with those there are when the frame, its depth or its rows change.
 */
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

import { createAttributeInstancedMesh, CULLED_COPIES_ATTRIBUTE } from './attribute-instancing';
import { buildsBeside, computeTestRenderer, settled } from './compute-device-fixture';
import { InstanceOcclusion, type WholeRow } from './occlusion-instances';
import { DepthPyramid, type PyramidSource } from './occlusion-pyramid';
import { computeWgsl, wgslRenderer } from './test-wgsl';
import { threeStandIn, twoPassScene } from './two-pass-fixture';
import { CullView } from './view-cull';

const depthOf = (width: number, height: number, samples = 0): PyramidSource => ({ depth: new THREE.DepthTexture(width, height), width, height, samples });

describe('the depth pyramid', () => {
  it('reduces nothing before both its programs are there, asked for together; a larger frame or another stack\'s depth asks for none', async () => {
    const r = computeTestRenderer();
    const p = new DepthPyramid(r as never);
    const first = depthOf(640, 360);
    expect(p.ready(first)).toBe(false);
    await settled();
    expect(r.building).toHaveLength(2);
    p.build(first);
    r.building.shift()!.done();
    await settled();
    expect([p.ready(first), r.ran.length, p.layout()]).toEqual([false, 0, null]);
    await r.built();
    expect(p.ready(first)).toBe(true);
    p.build(first);
    const passes = r.ran[0] as object[];
    expect(passes).toHaveLength(2);
    const { generation } = p;
    const larger = depthOf(1920, 1080);
    expect(p.ready(larger)).toBe(true);
    p.build(larger);
    expect(p.generation, 'read by others: they bind the larger one').toBe(generation + 1);
    expect(p.ready(depthOf(1280, 720))).toBe(true);
    p.build(depthOf(1280, 720));
    expect(r.ran.slice(1)).toEqual([passes, passes]);
    expect(p.layout()?.sourceWidth).toBe(1280);
    // Another number of samples is read by another program.
    expect(p.ready(depthOf(640, 360, 4))).toBe(false);
    await r.built();
    expect(p.ready(depthOf(640, 360, 4))).toBe(true);
    // Back again: its program is kept.
    expect(p.ready(first)).toBe(true);
    p.dispose();
  });

  it('words its programs alike however much was made before them (the browser keeps what a text was compiled to)', async () => {
    const texts = async (): Promise<string[]> => {
      const r = computeTestRenderer();
      const p = new DepthPyramid(r as never);
      const depth = depthOf(640, 360);
      p.ready(depth);
      await r.built();
      p.ready(depth);
      p.build(depth);
      p.dispose();
      return (r.ran[0] as object[]).map(computeWgsl);
    };
    expect(await texts()).toEqual(await texts());
  });

  it('serves the pictures of a frame one after another, each at its size: told before its first pass (the stand-ins record by it), in buffers made once', async () => {
    const r = computeTestRenderer();
    const p = new DepthPyramid(r as never);
    const pictures = [depthOf(960, 1080), depthOf(960, 540)];
    p.ready(pictures[0]!);
    await r.built();
    const { width0, height0 } = (p as unknown as { size: Record<'width0' | 'height0', { value: number }> }).size;
    const frame = (): unknown[] => pictures.map((of) => {
      const ready = p.ready(of);
      const told = [width0.value, height0.value];
      p.build(of);
      return [ready, told, p.layout()?.sourceHeight, p.generation];
    });
    const generation = p.generation;
    const drawn = [[true, [480, 540], 1080, generation], [true, [480, 270], 540, generation]];
    expect(frame()).toEqual(drawn);
    expect(frame()).toEqual(drawn);
    expect(new Set(r.ran.flat()).size, 'by the same two programs').toBe(2);
    p.dispose();
  });

  it('goes on without the first stand-ins until the program that folds them in is there: none draws a record nobody reads', async () => {
    const r = computeTestRenderer();
    const p = new DepthPyramid(r as never);
    const depth = depthOf(640, 360);
    expect(p.standinMaterial(), 'no size known yet').toBeNull();
    p.ready(depth);
    await r.built();
    expect(p.ready(depth)).toBe(true);
    p.build(depth);
    expect(p.standinMaterial()).toBeNull();
    expect(p.ready(depth)).toBe(true);
    expect(p.standinMaterial()).toBeNull();
    p.build(depth);
    expect((r.ran[1] as object[])[0]).toBe((r.ran[0] as object[])[0]);
    await r.built();
    expect(p.ready(depth)).toBe(true);
    const material = p.standinMaterial();
    expect(material).not.toBeNull();
    p.build(depth);
    expect((r.ran[2] as object[])[0]).not.toBe((r.ran[0] as object[])[0]);
    // A larger frame: records of its size, folded in by the same program.
    expect(p.ready(depthOf(1920, 1080))).toBe(true);
    expect(p.standinMaterial()).not.toBe(material);
    p.dispose();
  });
});

describe('a two-pass frame', () => {
  function stage() {
    const t = twoPassScene('same');
    const programs = buildsBeside(t.renderer);
    const source = depthOf(640, 360);
    const target = { depthTexture: source.depth, width: source.width, height: source.height, samples: 0 } as unknown as THREE.RenderTarget;
    const draw = (wholes?: (host: InstanceOcclusion) => void) => {
      programs.ran.length = 0;
      t.occ.update([], t.camera, wholes, null);
      const three = threeStandIn(t.renderer, t.frame);
      t.frame.draw(three.render, t.s, t.camera, target);
      return three;
    };
    return { ...t, programs, draw };
  }

  it('is drawn whole, each draw once, until the programs of its pyramid and of its tests are all there', async () => {
    const { occ, frame, rows, programs, draw } = stage();
    let three = draw();
    await settled();
    // The pyramid's two, the first lists' and the test's: none waits for another.
    expect(programs.building).toHaveLength(4);
    for (const made of [0, 3]) {
      for (const b of programs.building.splice(0, made)) b.done();
      await settled();
      three = draw();
      expect([three.drawn[1].length, three.drawn[2].length, occ.secondListed]).toEqual([50, 2, false]);
      for (const m of rows) expect(occ.bothPasses(m)).toBe(false);
    }
    // The pyramid alone is reduced once it can be; nothing is tested against it.
    expect(programs.ran.flat().length).toBeLessThanOrEqual(2);
    await programs.built();
    three = draw();
    expect([three.drawn[1].length, three.drawn[2].length, occ.secondListed]).toEqual([50, 52, true]);
    // The first lists, the pyramid, and the test on its own at its first run; with the pyramid from then on.
    expect(programs.ran.map((passes) => passes.length)).toEqual([1, 2, 1]);
    draw();
    expect(programs.ran.map((passes) => passes.length)).toEqual([1, 3]);
    frame.dispose();
    occ.dispose();
  });

  it('asks for every test there is while a game\'s shaders are recorded, whatever is in view', async () => {
    vi.stubGlobal('location', { search: '?everyShader=on' });
    try {
      const { occ, frame, programs, draw } = stage();
      draw();
      await settled();
      // The pyramid's two; three first lists; the test by spheres, by boxes, by the far draws' depth, and this one leaving other pictures' copies out.
      expect(programs.building).toHaveLength(2 + 3 + 4);
      await programs.built();
      draw();
      expect(occ.secondListed).toBe(true);
      frame.dispose();
      occ.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes a few small copies as it takes many while a game\'s shaders are recorded: a game can have either', () => {
    const taken = (transparent: boolean): boolean => {
      const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
      const { mesh } = createAttributeInstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ transparent }), 2);
      const worth = occ.worthTesting([mesh]).length === 1;
      expect(mesh.geometry.getAttribute(CULLED_COPIES_ATTRIBUTE) !== undefined, 'the program that reads the list').toBe(worth);
      occ.dispose();
      return worth;
    };
    expect(taken(false)).toBe(false);
    vi.stubGlobal('location', { search: '?everyShader=on' });
    try {
      expect([taken(false), taken(true)]).toEqual([true, false]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('of a split screen draws its pictures one after another, each with its own first lists, pyramid and test, by one set of programs; the frame counts once', async () => {
    const { occ, frame, s, camera, programs, renderer } = stage();
    const beside = camera.clone();
    beside.rotation.y = 1;
    beside.updateMatrixWorld();
    const view = new CullView();
    const sources = [depthOf(640, 360), depthOf(640, 180)];
    // The views' bits as each picture's dispatches went off, with what hides in its first pass.
    const told: unknown[] = [];
    const { compute } = renderer;
    Object.assign(renderer, { compute: (passes: never) => (told.push([occ.lateCopies.view.value, occ.lateCopies.hides.value]), compute(passes)) });
    const draw = (...cameras: THREE.PerspectiveCamera[]): number[][] => {
      view.set(cameras);
      occ.update([], camera, undefined, view);
      told.length = programs.ran.length = 0;
      return cameras.map((c, i) => {
        const three = threeStandIn(renderer, frame);
        const { depth, width, height } = sources[i]!;
        frame.draw(three.render, s, c, { depthTexture: depth, width, height, samples: 0 } as unknown as THREE.RenderTarget);
        return [three.drawn[1].length, three.drawn[2].length];
      });
    };
    const whole = [50, 2];
    const tested = [50, 52];
    expect(draw(camera)).toEqual([whole]);
    await programs.built();
    expect(draw(camera)).toEqual([tested]);
    const frames = frame.frames;
    // A second player: the first lists go by the program there is while the one that leaves out what the other sees is built.
    expect(draw(camera, beside)).toEqual([tested, tested]);
    const [plain] = programs.ran[0]!;
    expect(programs.ran.map((passes) => passes.length)).toEqual([1, 3, 1, 3]);
    expect(programs.ran[2]).toEqual([plain]);
    // (`same`: no cut hides nothing of the frame before.) One bit a view, told before each of its dispatches.
    expect(told).toEqual([[1, 1], [1, 1], [2, 2], [2, 2]]);
    await programs.built();
    expect(draw(camera, beside)).toEqual([tested, tested]);
    expect(programs.ran[0]![0]).not.toBe(plain);
    expect(programs.ran[2]).toEqual(programs.ran[0]);
    expect(programs.ran[3], 'one pyramid and one test for both').toEqual(programs.ran[1]);
    expect(frame.frames).toBe(frames + 2);
    // Alone again: the lighter one.
    expect(draw(camera)).toEqual([tested]);
    expect(programs.ran[0]).toEqual([plain]);
    frame.dispose();
    occ.dispose();
  });

  it('is tested by a program that tests more while the one for just its rows is built', async () => {
    const { occ, frame, programs, draw } = stage();
    const whole: WholeRow = { whole: true, base: occ.placeWhole(), second: 0, count: 3, first: 0, row: -1, answer: () => undefined };
    const boxes = (host: InstanceOcclusion): void => host.addWhole(whole);
    draw(boxes);
    await programs.built();
    draw(boxes);
    expect(occ.secondListed).toBe(true);
    draw(boxes);
    const more = programs.ran[1]!.at(-1);
    // The draw tested as a box is gone: the lighter test is asked for, and the frame is tested meanwhile.
    draw();
    expect(occ.secondListed).toBe(true);
    expect(programs.ran[1]!.at(-1)).toBe(more);
    await programs.built();
    draw();
    draw();
    expect(occ.secondListed).toBe(true);
    expect(programs.ran[1]!.at(-1)).not.toBe(more);
    frame.dispose();
    occ.dispose();
  });
});
