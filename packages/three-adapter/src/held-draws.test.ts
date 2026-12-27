/**
 * How an object held in the view is drawn, browser-free: where the program
 * three builds for it puts a point (the shader's own arithmetic, run here in
 * each way a renderer keeps depth), when a draw wears it, and the motion it
 * reports under the temporal upscale. The pictures are looked at by hand.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { followCamera } from './environment-nodes';
import { HELD_DEPTH, heldVariant, installHeldDraws, worldPicture } from './held-draws';
import { setHeldSight } from './held-sight';
import { variantSource } from './material-variant';
import { heldMotion, MotionCamera, motionFrameBegins, motionVectorOutput, objectMotion } from './motion-vectors';
import { PicturePart, partTexture } from './picture-part';
import { drawnBeforeOf, fragmentWgslOf, glslRenderer, litScene, wgslOf, wgslRenderer } from './test-wgsl';

const { ivec2, mrt, output, pass, uniform, uv, vec4 } = TSLTyped as any;

type Vec = { x: number; y: number; z: number; w: number };

/** One line of a built program run with `names` for what it reads (the lines read here are plain arithmetic, and a pair times a number). */
function run(expression: string, names: Record<string, unknown>): Vec {
  const js = expression
    .replace(/varyings\.|<f32>/g, '')
    .replace(/(\w+)\.xy \* vec2\( [\w.]+ \)/g, 'pair($1, across)')
    .replace(/(\w+)\.xy\b/g, 'pair($1, 1)');
  const four = (...parts: (number | number[])[]): Vec => {
    const v = parts.flat();
    return { x: v[0]!, y: v[1]!, z: v[2]!, w: v[3]! };
  };
  const pair = (v: Vec, by: number): number[] => [v.x * by, v.y * by];
  const all = { vec4: four, pair, ...names };
  return new Function(...Object.keys(all), `return ${js};`)(...Object.values(all)) as Vec;
}

const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 400);

/** Where the program puts a point `[right, up, ahead]` metres from the camera, as the renderer's depth buffer holds it (0 the nearest … 1 the farthest), with its place on the screen. */
function shown(kind: 'webgpu' | 'webgl' | 'reversed' | 'logarithmic', material: THREE.Material, at: readonly number[], across = 1): { x: number; y: number; depth: number } {
  const renderer = Object.assign(kind === 'webgl' ? glslRenderer() : wgslRenderer(), { reversedDepthBuffer: kind === 'reversed', logarithmicDepthBuffer: kind === 'logarithmic' });
  const text = wgslOf(renderer, litScene(), new THREE.Mesh(new THREE.BoxGeometry(), heldVariant(material)));
  const line = (find: RegExp): string => {
    const m = find.exec(text);
    expect(m, String(find)).not.toBeNull();
    return m![1]!;
  };
  // The product with the projection is the one line that is no plain arithmetic: its matrix is applied here.
  const view = run(line(/tlHeldClip = \( (?:render\.)?cameraProjectionMatrix \* (.+) \);/), { v_positionView: { x: at[0], y: at[1], z: -at[2]! }, across });
  const clip = new THREE.Vector4(view.x, view.y, view.z, view.w).applyMatrix4(camera.projectionMatrix);
  const out = run(line(/= (vec4(?:<f32>)?\( \w*tlHeldClip\.xy, .+ \));/), { VERTEX_tlHeldClip: clip, tlHeldClip: clip });
  let depth = out.z / out.w;
  if (kind === 'webgl') depth = (depth + 1) / 2;
  if (kind === 'reversed') depth = 1 - depth;
  if (kind === 'logarithmic') {
    const js = line(/output\.depth = (.+);/).replace(/render\./g, '').replace(/log2/g, 'Math.log2').replace(/nodeVar\d+/g, 'cameraNear');
    depth = new Function('v_positionView', 'cameraNear', 'cameraFar', `return ${js};`)({ z: -at[2]! }, camera.near, camera.far) as number;
  }
  return { x: out.x / out.w, y: out.y / out.w, depth };
}

/** The depth the world's rules give what is `metres` ahead. */
const worldDepth = (metres: number, logarithmic: boolean): number => (logarithmic ? Math.log2(metres / camera.near) / Math.log2(camera.far / camera.near) : (camera.far / (camera.far - camera.near)) * (1 - camera.near / metres));

describe('a held object on the screen', () => {
  it('lies in front of the whole world in every depth the renderers keep, its own parts by their distance', () => {
    for (const kind of ['webgpu', 'webgl', 'reversed', 'logarithmic'] as const) {
      for (const material of [new THREE.MeshStandardMaterial(), new THREE.MeshStandardNodeMaterial()]) {
        const depths = [0.011, 0.05, 0.3, 0.301, 1, 50].map((m) => shown(kind, material, [0, 0, m]).depth);
        for (let i = 1; i < depths.length; i += 1) expect(depths[i], `${kind} ${i}`).toBeGreaterThan(depths[i - 1]!);
        // Nearer than the camera's near plane it is drawn; its nearest place is the depth's.
        expect(depths[0]).toBeGreaterThan(0);
        expect(shown(kind, material, [0, 0, HELD_DEPTH.near]).depth).toBeCloseTo(0, 9);
        // Its farthest part is before a wall an eighth of the near distance behind the near plane.
        expect(depths.at(-1)).toBeLessThan(worldDepth(camera.near * 1.125, kind === 'logarithmic'));
      }
    }
  });

  it('stands across the screen where the camera sees it, or where its own field of view puts it', () => {
    const m = new THREE.MeshStandardMaterial();
    const seen = new THREE.Vector3(0.2, -0.1, -0.5).applyMatrix4(camera.projectionMatrix);
    const at = shown('webgpu', m, [0.2, -0.1, 0.5]);
    expect(at.x).toBeCloseTo(seen.x, 9);
    expect(at.y).toBeCloseTo(seen.y, 9);
    // Drawn with 45 degrees in a view of 60: as large as in a view of 45.
    const own = new THREE.PerspectiveCamera(45, camera.aspect, 0.1, 400);
    const narrow = new THREE.Vector3(0.2, -0.1, -0.5).applyMatrix4(own.projectionMatrix);
    const across = Math.tan(Math.PI / 6) / Math.tan(Math.PI / 8);
    expect(shown('webgpu', m, [0.2, -0.1, 0.5], across).x).toBeCloseTo(narrow.x, 9);
    expect(shown('webgpu', m, [0.2, -0.1, 0.5], across).y).toBeCloseTo(narrow.y, 9);
  });
});

describe('a picture for the stages that ask what stands around a surface', () => {
  it('has nothing where something is held, however its depth is kept, and the world as it is', () => {
    for (const kind of ['webgpu', 'webgl', 'reversed', 'logarithmic'] as const) {
      const renderer = Object.assign(kind === 'webgl' ? glslRenderer() : wgslRenderer(), { reversedDepthBuffer: kind === 'reversed', logarithmicDepthBuffer: kind === 'logarithmic' });
      const own = partTexture(new THREE.DepthTexture(8, 8), new PicturePart());
      const depth = worldPicture({ getTextureNode: () => own, getViewZNode: () => own, _cameraNear: uniform(camera.near), _cameraFar: uniform(camera.far) }).getTextureNode('depth');
      const material = new THREE.NodeMaterial();
      // By place, by pixel, and four pixels at once (WebGPU).
      const four = kind === 'webgl' ? depth.sample(uv()) : depth.gather().sample(uv());
      material.fragmentNode = vec4(depth.sample(uv()).r, depth.load(ivec2(1, 2)).x, four.x, 1);
      const text = fragmentWgslOf(renderer, new THREE.Scene(), new THREE.Mesh(new THREE.PlaneGeometry(), material));
      // The depth, or as deep as nothing is where the depth is on the near side of an end.
      const reads = [...text.matchAll(/mix\( (nodeVar\d+), (?:vec4<f32>\( )?([01])\.0[^)<>]*\)?, (?:f32|float|vec4<f32>)\( \( \1 ([<>]) /g)];
      expect(reads, kind).toHaveLength(3);
      for (const r of reads) {
        expect([r[2], r[3]], kind).toEqual(kind === 'reversed' ? ['0', '>'] : ['1', '<']);
        const from = r.index + r[0].length;
        // Up to the bracket that closes the comparison.
        let to = from;
        for (let open = 0; open >= 0 && to < text.length; to += 1) open += text[to] === '(' ? 1 : text[to] === ')' ? -1 : 0;
        const js = text.slice(from, to - 1).replace(/vec4<f32>\( ([\d.]+),.*/, '$1').replace(/vec4<f32>/, '').replace(/log2/g, 'Math.log2').replace(/nodeVar\d+|object\.nodeUniform\d+(?= \/ -)/g, 'near').replace(/object\.nodeUniform\d+/g, 'far');
        const end = new Function('near', 'far', `return ${js};`)(camera.near, camera.far) as number;
        const deep = kind === 'reversed' ? 1 - end : end;
        expect(shown(kind, new THREE.MeshStandardMaterial(), [0, 0, 50]).depth, kind).toBeLessThan(deep);
        expect(worldDepth(camera.near * 1.125, kind === 'logarithmic'), kind).toBeGreaterThan(deep);
      }
    }
  });

  it('is read whole from a pass of three\'s own, which is drawn before', () => {
    for (const renderer of [wgslRenderer(), glslRenderer()]) {
      const scenePass = pass(new THREE.Scene(), camera);
      const depth = worldPicture(scenePass).getTextureNode('depth');
      const material = new THREE.NodeMaterial();
      material.fragmentNode = vec4(depth.sample(uv()).r, depth.size().x, 0, 1);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material);
      const text = fragmentWgslOf(renderer, new THREE.Scene(), mesh);
      expect(text).toMatch(/textureDimensions\(|textureSize\(/);
      expect(text).not.toMatch(/min\(/);
      expect(drawnBeforeOf(renderer, new THREE.Scene(), mesh)).toEqual([scenePass]);
    }
  });
});

describe('the draws of held objects', () => {
  it('wear their material\'s variant in the view that holds them, and in no other', () => {
    const material = new THREE.MeshStandardMaterial({ color: '#ff0000' });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    const drawn: THREE.Material[] = [];
    const renderer = { renderObject: (_o: unknown, _s: unknown, _c: unknown, _g: unknown, m: THREE.Material) => void drawn.push(m) };
    installHeldDraws(renderer as never);
    const scene = Object.assign(new THREE.Scene(), { overrideMaterial: null as THREE.Material | null });
    const draw = (by: THREE.Camera): THREE.Material => {
      renderer.renderObject(mesh, scene, by, mesh.geometry, material);
      return drawn.at(-1)!;
    };
    expect(draw(camera)).toBe(material);
    setHeldSight(mesh, { camera, across: 1, acrossWas: 1 });
    const held = draw(camera);
    expect(variantSource(held)).toBe(material);
    expect(draw(camera)).toBe(held);
    // The material's values as they are now, under a program of its own.
    material.color.set('#00ff00');
    expect((draw(camera) as THREE.MeshStandardMaterial).color.getHexString()).toBe('00ff00');
    expect(held.customProgramCacheKey()).not.toBe(material.customProgramCacheKey());
    // A light's shadow, another view, a pass that draws the scene in one material: as any object.
    expect(draw(new THREE.PerspectiveCamera())).toBe(material);
    scene.overrideMaterial = new THREE.MeshBasicMaterial();
    expect(draw(camera)).toBe(material);
    scene.overrideMaterial = null;
    setHeldSight(mesh, null);
    expect(draw(camera)).toBe(material);
  });
});

describe('the motion of what is drawn more than once in a frame', () => {
  it('is measured from the last frame every time (the pictures of a split screen draw the same objects)', () => {
    const o = new THREE.Mesh();
    const at = (x: number): void => {
      motionFrameBegins();
      o.position.x = x;
      o.updateMatrixWorld(true);
    };
    const last = (): number => {
      objectMotion.update({ object: o });
      return new THREE.Vector3().setFromMatrixPosition(objectMotion.lastModel.value as THREE.Matrix4).x;
    };
    at(1);
    expect([last(), last()]).toEqual([1, 1]);
    at(3);
    expect([last(), last()]).toEqual([1, 1]);
    at(3);
    expect([last(), last()]).toEqual([3, 3]);
  });

  it('of what goes with whichever camera draws it (a sky round the eye) is measured from where that camera had it', () => {
    const sky = followCamera(new THREE.Mesh());
    const [a, b] = [new THREE.PerspectiveCamera(), new THREE.PerspectiveCamera()];
    /** Where the sky was for each camera, each drawn at its place of now. */
    const frame = (...at: [THREE.Camera, number][]): number[] => {
      motionFrameBegins();
      return at.map(([camera, x]) => {
        camera.position.x = x;
        camera.updateMatrixWorld();
        sky.onBeforeRender(null as never, null as never, camera, null as never, null as never, null as never);
        objectMotion.update({ object: sky, camera });
        return new THREE.Vector3().setFromMatrixPosition(objectMotion.lastModel.value as THREE.Matrix4).x;
      });
    };
    expect(frame([a, 0]), 'one picture').toEqual([0]);
    // Another picture comes (its first frame has none before it to go by).
    expect(frame([b, 50], [a, 1])).toEqual([0, 1]);
    expect(frame([b, 51], [a, 2])).toEqual([51, 1]);
    expect(frame([b, 51], [a, 4])).toEqual([51, 2]);
    expect(frame([a, 4], [b, 53])).toEqual([4, 51]);
  });
});

describe('the motion of what is held', () => {
  /** What the last place of `p` on `o` is, by the matrix a motion node gives its draw, on the last frame's screen. */
  const lastOn = (node: typeof heldMotion, o: THREE.Object3D, p: THREE.Vector3): THREE.Vector3 => {
    node.update({ object: o });
    return p.clone().applyMatrix4(node.lastModel.value as THREE.Matrix4);
  };

  it('is none while it goes with the camera, however far from the world\'s origin', () => {
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 400);
    const seenThrough = new MotionCamera();
    const tool = new THREE.Mesh();
    const inView = new THREE.Matrix4().makeTranslation(0.2, -0.1, -0.5);
    const frame = (x: number, yaw: number): void => {
      motionFrameBegins();
      cam.position.set(x, 2, -6000);
      cam.rotation.set(0, yaw, 0);
      cam.updateMatrixWorld();
      tool.matrixWorld.multiplyMatrices(cam.matrixWorld, inView);
      seenThrough.frame(cam.projectionMatrix, cam.matrixWorldInverse);
    };
    const tip = new THREE.Vector3(0, 0, 0.3);
    frame(8000, 0.4);
    lastOn(heldMotion, tool, tip);
    frame(8000.07, 0.31);
    // In the last view it stood where it stands in this one.
    const was = lastOn(heldMotion, tool, tip);
    const now = tip.clone().applyMatrix4(tool.matrixWorld).applyMatrix4(cam.matrixWorldInverse);
    expect(was.distanceTo(now)).toBeLessThan(1e-9);
    expect(now.z).toBeCloseTo(-0.2, 9);
    // Raised by a hand's breadth between two frames: as far as that.
    inView.setPosition(0.2, 0, -0.5);
    frame(8000.14, 0.22);
    expect(lastOn(heldMotion, tool, tip).y).toBeCloseTo(-0.1, 9);
  });

  it('is counted once for a mesh with bones, held or not: three gives its last places in its frame of now', () => {
    const bone = new THREE.Bone();
    const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mesh.add(bone);
    mesh.bind(new THREE.Skeleton([bone]));
    const at = (x: number): void => {
      motionFrameBegins();
      mesh.position.x = x;
      mesh.updateMatrixWorld(true);
    };
    const p = new THREE.Vector3(0, 1, 0);
    at(3);
    lastOn(objectMotion, mesh, p);
    // Its bone's last matrix holds where the point was in the world; three brings it into the mesh's frame of now.
    const before = p.clone().applyMatrix4(bone.matrixWorld);
    at(3.05);
    const given = before.clone().applyMatrix4(mesh.bindMatrixInverse);
    expect(lastOn(objectMotion, mesh, given).x).toBeCloseTo(3, 9);
    // A plain mesh's last places are its geometry's: its matrix of then takes them to where they were.
    const plain = new THREE.Mesh();
    plain.position.x = 3;
    plain.updateMatrixWorld();
    lastOn(objectMotion, plain, p);
    motionFrameBegins();
    plain.position.x = 3.05;
    plain.updateMatrixWorld();
    expect(lastOn(objectMotion, plain, p).x).toBeCloseTo(3, 9);
  });

  it('is written by a held draw from its places in the view, across the screen by its own field of view', () => {
    const renderer = wgslRenderer();
    const target = new THREE.RenderTarget(4, 4, { count: 2 });
    target.textures[0]!.name = 'output';
    target.textures[1]!.name = 'velocity';
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity: motionVectorOutput() } as never));
    const uniforms = (m: THREE.Material): number => (wgslOf(renderer, litScene(), new THREE.Mesh(new THREE.BoxGeometry(), m)).match(/: f32,?\n/g) ?? []).length;
    const material = new THREE.MeshBasicNodeMaterial();
    // Its share across the screen, now and on the last frame, read by both stages.
    expect(uniforms(heldVariant(material))).toBeGreaterThan(uniforms(material) + 1);
  });
});
