import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AimedCamera } from './aimed-camera';
import { buildPostPipeline, type PostPlan, type ScreenStageLights } from './environment-nodes';
import { frameColor, frameDepth } from './frame-copy';
import { drawInPart, partOf, partTexture, PicturePart, PictureRooms, textureSizeOf } from './picture-part';
import { ScreenSpaceOcclusion } from './post-ao';
import { ContactShadowsLight } from './post-contact-shadows';
import { ReflectionsLight } from './post-reflections';
import { buildScreenHistory, ScreenHistoryLight } from './screen-history';
import { drawnBeforeOf, fragmentWgslOf, wgslRenderer } from './test-wgsl';

type N = any;
const TSL: N = TSLTyped;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** How often `target`'s texture was made again. */
function remade(target: THREE.RenderTarget): () => number {
  let n = 0;
  target.addEventListener('dispose', () => (n += 1));
  return () => n;
}

/** The fragment program that shows `node`. */
function programOf(node: N): string {
  const material = new THREE.MeshBasicNodeMaterial();
  material.fragmentNode = node;
  return fragmentWgslOf(wgslRenderer(), new THREE.Scene(), new THREE.Mesh(new THREE.PlaneGeometry(), material));
}

describe('a picture in part of its target', () => {
  it('a smaller picture keeps the texture and takes its corner; an outgrown or changed room makes it again', () => {
    const room = { width: 1280, height: 720 };
    const target = new THREE.RenderTarget(1, 1, { count: 2 });
    const times = remade(target);
    const part = drawInPart(target, room);
    expect(partOf(target)).toBe(part);
    target.setSize(1280, 720);
    expect(times()).toBe(1);
    for (const [w, h] of [[853, 480], [640, 360], [1280, 720], [960, 540]] as const) {
      target.setSize(w, h);
      // What three and the passes ask the target for is the picture's; its textures stay.
      expect([target.width, target.height]).toEqual([w, h]);
      expect(target.viewport.toArray()).toEqual([0, 0, w, h]);
      expect(target.scissor.toArray()).toEqual([0, 0, w, h]);
      for (const t of target.textures) expect(t.image).toMatchObject({ width: 1280, height: 720 });
      expect(part.share.value.toArray()).toEqual([w / 1280, h / 720, (w - 0.5) / 1280, (h - 0.5) / 720]);
      expect(part.size.value.toArray()).toEqual([w, h]);
    }
    expect(times()).toBe(1);
    target.setSize(1400, 700);
    expect(times()).toBe(2);
    expect(textureSizeOf(target)).toMatchObject({ width: 1400, height: 720 });
    room.width = room.height = 512;
    target.setSize(500, 500);
    expect(times()).toBe(3);
    expect(textureSizeOf(target)).toMatchObject({ width: 512, height: 512 });
  });

  it('a layered target keeps its layers, whoever sizes it', () => {
    const target = new THREE.RenderTarget(1, 1, { depth: 3 });
    drawInPart(target, { width: 64, height: 32 });
    target.setSize(20, 10);
    expect(target.depth).toBe(3);
    expect(target.texture.image).toMatchObject({ width: 64, height: 32, depth: 3 });
    expect(target.texture.isArrayTexture).toBe(true);
  });

  it('rooms hold a picture at the largest scale, however its size is rounded', () => {
    const screen = new THREE.Vector2(1366, 768);
    const rooms = new PictureRooms({ getDrawingBufferSize: (out) => out.copy(screen) }, 0.667);
    const [whole, half] = [rooms.at(), rooms.at(0.5)];
    rooms.follow();
    expect(rooms.at(0.5)).toBe(half);
    for (const [room, share] of [[whole, 1], [half, 0.5]] as const) {
      expect(room.width).toBeGreaterThanOrEqual(Math.round(screen.x * 0.667 * share));
      expect(room.width - screen.x * 0.667 * share).toBeLessThan(1);
      expect(room.height).toBeGreaterThanOrEqual(Math.round(screen.y * 0.667 * share));
    }
    rooms.most = 1;
    rooms.follow();
    expect(whole).toEqual({ width: 1366, height: 768 });
    expect(half).toEqual({ width: 683, height: 384 });
  });

  it('a filtered read moves into the part and stays off its last edge; a texel is read where it lies', () => {
    const part = new PicturePart();
    const node = partTexture(new THREE.RenderTarget(4, 4).texture, part);
    const sampled = programOf(node.sample(TSL.uv()));
    expect(sampled).toMatch(/textureSample\( \w+, \w+, min\( \( \w+ \* object\.(\w+)\.xy \), object\.\1\.zw \) \)/);
    const loaded = programOf(node.load(TSL.ivec2(1, 2)));
    expect(loaded).toMatch(/textureLoad\(/);
    expect(loaded).not.toMatch(/min\(/);
    // Its size is the picture's, not the texture's.
    expect(programOf(TSL.vec4(node.size(), 0, 1))).not.toMatch(/textureDimensions/);
  });

  it('what draws the picture draws before the read', () => {
    const drawn = TSL.rtt(TSL.vec4(1));
    const node = partTexture(drawn.renderTarget.texture, drawInPart(drawn.renderTarget, { width: 8, height: 8 }), drawn);
    const material = new THREE.MeshBasicNodeMaterial();
    material.fragmentNode = node.sample(TSL.uv());
    expect(drawnBeforeOf(wgslRenderer(), new THREE.Scene(), new THREE.Mesh(new THREE.PlaneGeometry(), material))).toEqual([drawn]);
  });
});

describe('the frame copied for a draw that reads it', () => {
  const copies: THREE.Texture[] = [];
  const frame = (target: THREE.RenderTarget): N => ({ renderer: { getRenderTarget: () => target, getCanvasTarget: () => null, copyFramebufferToTexture: (t: THREE.Texture) => void copies.push(t) } });
  afterEach(() => void (copies.length = 0));

  it('is copied whole, so a step of the picture makes no copy again (WebGPU copies no part of a depth texture)', () => {
    const target = new THREE.RenderTarget(1, 1);
    drawInPart(target, { width: 1280, height: 720 });
    for (const node of [frameDepth(), frameColor()]) {
      target.setSize(853, 480);
      node.updateBefore(frame(target));
      const copy = copies.at(-1)!;
      expect(copy.image).toMatchObject({ width: 1280, height: 720 });
      const version = copy.version;
      target.setSize(640, 360);
      node.updateBefore(frame(target));
      expect(copies.at(-1)).toBe(copy);
      expect(copy.version).toBe(version);
    }
    // A target of its picture's own size (a probe's face, a preview): as three copies it.
    const plain = new THREE.RenderTarget(300, 200);
    frameDepth().updateBefore(frame(plain));
    expect(copies.at(-1)!.image).toMatchObject({ width: 300, height: 200 });
  });

  it('is read in the part the picture takes, wherever the read is placed', () => {
    const behind = frameDepth();
    const wgsl = programOf(TSL.vec4(behind.x, behind.sample(TSL.uv()).x, 0, 1));
    expect(wgsl.match(/min\( \( [^;]*?render\.\w+\.xy \), render\.\w+\.zw \)/g)).toHaveLength(2);
    // Both reads are of one copy.
    expect(wgsl.match(/texture_depth_2d/g)).toHaveLength(1);
  });
});

describe('a picture kept for the next frame', () => {
  const renderer = (size: THREE.Vector2): N => ({ getDrawingBufferSize: (out: THREE.Vector2) => out.copy(size), initRenderTarget: vi.fn() });

  it('holds through a step of the scale: the lit programs keep their texture and read the last frame where it lies', () => {
    const light = new ScreenHistoryLight('test', 2);
    const room = { width: 640, height: 360 };
    const r = renderer(new THREE.Vector2(1280, 720));
    const camera = new THREE.PerspectiveCamera();
    const stage = buildScreenHistory(r, light, TSL.float(1), TSL.float(0), 0.5, null, room);
    const draw = (w: number, h: number): void => {
      stage.beforeFrame(camera);
      light.historyTarget.setSize(w, h);
      stage.afterFrame(camera);
    };
    draw(640, 360);
    const times = remade(light.historyTarget);
    const mapSize = light.shadow.mapSize.clone();
    draw(512, 288);
    stage.beforeFrame(camera);
    // The next frame, whatever its own size: the last one's picture, in its part of the same texture.
    expect(light.active.value).toBe(1);
    expect(light.part.size.value.toArray()).toEqual([512, 288]);
    expect([times(), light.made]).toEqual([0, 1]);
    // three binds the lit draws again when this size changes.
    expect(light.shadow.mapSize).toEqual(mapSize);
    stage.afterFrame(camera);
    // Another room (a new window size): made again, with no frame in it.
    room.width = 800;
    stage.beforeFrame(camera);
    expect([times(), light.made, light.active.value]).toEqual([1, 2, 0]);
    expect(light.historyTarget.texture.image).toMatchObject({ width: 800, height: 360, depth: 2 });
  });
});

describe('a stack under a scale that steps', () => {
  /** Every effect the high tier draws at once. */
  const ALL: PostPlan = {
    ao: { kind: 'gtao', radius: 0.5, intensity: 1 },
    contactShadows: true,
    reflections: { quality: 'high', traced: false },
    fogVolumes: true,
    dof: { focus: 5, aperture: 0.01, maxBlur: 0.01 },
    bloom: { strength: 0.5, radius: 0.4, threshold: 1 },
    grading: { brightness: 0, contrast: 0, saturation: 0, tint: '#ffffff', lift: 0, gamma: 1, gain: 1, vignette: 0, vignetteOffset: 1 },
    aa: 'taau',
    displayBackground: null,
    samples: 0,
    upscale: { filter: 'bilinear', scale: 1, most: 1 },
  };

  /** A stack on a renderer that draws nothing: a frame runs the nodes that would draw a pass, before the quad that reads it, as three does. */
  function stack(plan: PostPlan, camera = new THREE.PerspectiveCamera()) {
    const r = wgslRenderer() as N;
    r.setSize(1280, 720, false);
    const before = new Map<unknown, readonly unknown[]>();
    let seen = new Set<unknown>();
    /** What each pass of a frame was drawn into, how large, and the box it was cut to (null: to none). */
    const passes: { target: THREE.RenderTarget; width: number; height: number; box: number[] | null }[] = [];
    r.render = (object: THREE.Object3D) => {
      const target = r.getRenderTarget() as THREE.RenderTarget | null;
      if (target !== null) passes.push({ target, width: target.width, height: target.height, box: target.scissorTest ? target.scissor.toArray() : null });
      const material = (object as THREE.Mesh).material;
      if (material === undefined) return;
      let nodes = before.get(material);
      if (nodes === undefined) before.set(material, (nodes = drawnBeforeOf(r, new THREE.Scene(), object as THREE.Mesh)));
      for (const n of nodes as N[]) {
        if (seen.has(n)) continue;
        seen.add(n);
        n.updateBefore({ renderer: r, frameId: 0 });
      }
    };
    r.copyTextureToTexture = vi.fn();
    r.initRenderTarget = vi.fn();
    r.compute = vi.fn();
    r.getArrayBufferAsync = () => new Promise(() => undefined);
    const lights: ScreenStageLights = { aoLight: new ScreenSpaceOcclusion(null), contactLight: new ContactShadowsLight(), reflectionsLight: new ReflectionsLight() };
    const pipeline = buildPostPipeline(r, new THREE.Scene(), camera, plan, lights);
    const made = vi.spyOn(THREE.RenderTarget.prototype, 'dispose');
    return {
      pipeline,
      passes,
      frame(): number {
        seen = new Set();
        passes.length = 0;
        made.mockClear();
        pipeline.render();
        return made.mock.calls.length;
      },
    };
  }

  it('makes its textures once: a step only draws a smaller picture', () => {
    const { pipeline, frame } = stack(ALL);
    expect(frame()).toBeGreaterThan(10);
    frame();
    for (const scale of [0.95, 0.8, 0.9, 1]) {
      pipeline.setScale(scale, 1);
      expect(frame(), `at ${scale}`).toBe(0);
      expect(pipeline.internalSize()).toEqual([Math.floor(1280 * scale), Math.floor(720 * scale)]);
      expect(pipeline.meterSource().part!.size.value.toArray()).toEqual(pipeline.internalSize());
    }
    pipeline.dispose();
  });

  it('draws every pass of a picture that is seen in part no further than the box round that part', () => {
    // (three's SMAA loads its tables as pictures.)
    vi.stubGlobal('Image', class {});
    const camera = new AimedCamera(60, 16 / 9);
    const plans: PostPlan[] = [ALL, { ...ALL, aa: 'smaa', ao: { kind: 'ssao', radius: 0.5, intensity: 1 }, upscale: { filter: 'fsr1', scale: 0.8, most: 0.8 } }, { ...ALL, aa: 'fxaa', upscale: null }];
    for (const plan of plans) {
      const { pipeline, frame, passes } = stack(plan, camera);
      camera.seen.set(null, camera.aspect);
      // (The first frame of a stack makes some of its pictures beforehand.)
      frame();
      frame();
      const drawn = passes.length;
      expect(drawn).toBeGreaterThan(20);
      expect(passes.filter((p) => p.box !== null)).toEqual([]);
      // Then the same passes at the same sizes, from a little left of what lies right of a slanted line to the picture's edge.
      camera.seen.set([[0.5, 0], [1, 0], [1, 1], [0.7, 1]], camera.aspect);
      for (const scale of plan.upscale === null ? [1] : [plan.upscale.scale, 0.61]) {
        pipeline.setScale(scale, plan.upscale?.most ?? 1);
        frame();
        expect(passes.length).toBe(drawn);
        for (const { target, width, height, box } of passes) {
          const [x, y, w, h] = (box ?? [0, 0, 0, 0]) as [number, number, number, number];
          expect([y, x + w, h], `${target.texture.name} ${width} × ${height}`).toEqual([0, width, height]);
          expect(x).toBeLessThanOrEqual(0.5 * width);
          expect(x).toBeGreaterThanOrEqual(0.477 * width - 5);
        }
      }
      camera.seen.set(null, camera.aspect);
      frame();
      expect(passes.filter((p) => p.box !== null)).toEqual([]);
      pipeline.dispose();
    }
  });

  it('reads whole textures where it is drawn at the screen\'s size', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const aa of ['taau', 'fxaa', 'none'] as const) {
      const { pipeline, frame } = stack({ ...ALL, aa, upscale: null });
      frame();
      expect(pipeline.meterSource().part, aa).toBeNull();
      expect(said.mock.calls, aa).toEqual([]);
      pipeline.dispose();
    }
  });

  it('a new largest scale is what its textures are made for next', () => {
    const { pipeline, frame } = stack({ ...ALL, upscale: { filter: 'bilinear', scale: 0.5, most: 0.5 } });
    frame();
    expect(textureSizeOf(pipeline.meterSource().scene.renderTarget!)).toMatchObject({ width: 640, height: 360 });
    pipeline.setScale(0.8, 0.8);
    expect(frame()).toBeGreaterThan(10);
    expect(textureSizeOf(pipeline.meterSource().scene.renderTarget!)).toMatchObject({ width: 1024, height: 576 });
    pipeline.dispose();
  });
});
