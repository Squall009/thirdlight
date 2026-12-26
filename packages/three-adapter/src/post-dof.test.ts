/** The depth of field's passes as programs, on both graphics interfaces: what they read, and how large they draw. */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { DOF_TILE_MIN } from './dof-gather';
import { HELD_DEPTH } from './held-draws';
import { buildDof, type DofStage } from './post-dof';
import { PictureRooms } from './picture-part';
import { fragmentWgslOf, glslRenderer, wgslRenderer } from './test-wgsl';

type N = any;
const TSL: N = TSLTyped;
const WIDTH = 1280;
const HEIGHT = 720;
const PASSES = ['source', 'tiles', 'reach', 'gather', 'even', 'picture'];

interface Drawn {
  readonly name: string;
  readonly material: THREE.Material;
  readonly target: THREE.RenderTarget;
}

/** A stage over a picture, and what it has a renderer draw in a frame. */
function stage(o: { pictures?: boolean; rooms?: PictureRooms; size?: { width: number; height: number } } = {}): { of: DofStage; frame(): Drawn[] } {
  const renderer = wgslRenderer();
  const nodes: Record<string, N> = { output: TSL.texture(new THREE.Texture()), depth: TSL.texture(new THREE.DepthTexture(1, 1)) };
  const picture = { getTextureNode: (name = 'output') => nodes[name], _cameraNear: TSL.uniform(0.1), _cameraFar: TSL.uniform(500) } as unknown as Parameters<typeof buildDof>[0]['picture'];
  const of = buildDof({ color: TSL.texture(new THREE.Texture()), picture, pictures: o.pictures === true, size: () => o.size ?? { width: WIDTH, height: HEIGHT }, rooms: o.rooms ?? null });
  const drawn: Drawn[] = [];
  (renderer as unknown as { render(object: THREE.Mesh): void }).render = (object) => {
    const material = object.material as THREE.Material;
    drawn.push({ name: material.name.replace('depth of field: ', ''), material, target: renderer.getRenderTarget()! });
  };
  return {
    of,
    frame: () => {
      drawn.length = 0;
      (of.drawn as { updateBefore(f: object): void }).updateBefore({ renderer });
      return [...drawn];
    },
  };
}
const programOf = (renderer: THREE.WebGPURenderer, material: THREE.Material): string => fragmentWgslOf(renderer, new THREE.Scene(), new THREE.Mesh(new THREE.PlaneGeometry(), material));

describe('the depth of field', () => {
  it('draws its six passes in turn: half the picture, tiles as wide as the widest disc, and the picture again', () => {
    const { of, frame } = stage();
    of.set({ focus: 6, aperture: 0.002, maxBlur: 0.01 });
    const narrow = frame();
    expect(narrow.map((d) => d.name)).toEqual(PASSES);
    const sizes = (drawn: Drawn[]): number[][] => drawn.map(({ target }) => [target.width, target.height]);
    const half = [WIDTH / 2, HEIGHT / 2];
    // A disc of 2.56 texels: the least tile there is.
    const tiles = half.map((v) => Math.ceil(v / DOF_TILE_MIN));
    expect(sizes(narrow)).toEqual([half, tiles, tiles, half, half, [WIDTH, HEIGHT]]);
    // One of 25.6 texels, ten times the limit: each tile as wide as that.
    of.set({ focus: 6, aperture: 0.002, maxBlur: 0.1 });
    const wide = frame();
    expect(sizes(wide)[1]).toEqual(half.map((v) => Math.ceil(v / 26)));
    expect(sizes(wide)[2]).toEqual(sizes(wide)[1]);
    // The same targets every frame.
    expect(wide.map((d) => d.target)).toEqual(narrow.map((d) => d.target));
    of.dispose();
  });

  for (const glsl of [false, true])
    describe(glsl ? 'WebGL 2' : 'WebGPU', () => {
      const renderer = glsl ? glslRenderer() : wgslRenderer();
      it('every pass is a program, of a few textures', () => {
        for (const pictures of [false, true]) {
          const { of, frame } = stage({ pictures });
          for (const { name, material } of frame()) {
            const program = programOf(renderer, material);
            const textures = [...program.matchAll(glsl ? /uniform (?:highp |mediump )?(?:sampler|usampler)\w+ \w+/g : /var \w+ : texture_\w+/g)].length;
            expect(textures, `${name}: ${pictures}`).toBeGreaterThan(0);
            expect(textures, `${name}: ${pictures}`).toBeLessThanOrEqual(7);
          }
          of.dispose();
        }
      });

      it('asks the scene picture for a mark only in a game with sprites', () => {
        const reads = (pictures: boolean): string[] => {
          const { of, frame } = stage({ pictures });
          // The mark's own number, as the program compares it.
          const marked = frame().filter(({ material }) => /2\.015625/.test(programOf(renderer, material)));
          of.dispose();
          return marked.map((d) => d.name);
        };
        expect(reads(false)).toEqual([]);
        expect(reads(true)).toEqual(['source', 'picture']);
      });
    });

  it('reads each pixel of the picture once for the half-size one', () => {
    const { of, frame } = stage({ pictures: true });
    const source = frame()[0]!;
    // Its colour, its distance and its mark, of four pixels.
    expect(programOf(wgslRenderer(), source.material).match(/textureLoad\(/g)).toHaveLength(12);
    of.dispose();
  });

  it('takes what is held in the view as standing in the focus, whatever its depth says', () => {
    const { of, frame } = stage();
    const program = programOf(wgslRenderer(), frame()[0]!.material);
    // Each of the four pixels' distances, as the pass goes on with them: the slice behind the near plane is the held one's.
    const taken = [...program.matchAll(/(nodeVar\d+) = mix\( (nodeVar\d+), (object\.\w+), f32\( \( \2 < \( (object\.\w+) \/ ([\d.]+) \) \) \) \);/g)];
    expect(taken).toHaveLength(4);
    for (const [, is, away, focus, near, share] of taken) {
      expect(Number(share)).toBeCloseTo(1 - HELD_DEPTH.share, 9);
      expect(program).toContain(`${away} = ( - ( ( ${near} * `);
      expect(program).toContain(`( ${is} - ${focus} )`);
    }
    of.dispose();
  });

  it('reads no filtered texture inside a branch, which WebGPU does not take', () => {
    const { of, frame } = stage({ pictures: true });
    for (const { name, material } of frame()) {
      const program = programOf(wgslRenderer(), material);
      const main = program.slice(program.indexOf('@fragment'));
      const [branch, last] = [main.search(/\bif \(/), main.lastIndexOf('textureSample(')];
      if (last !== -1 && branch !== -1) expect(last, name).toBeLessThan(branch);
    }
    of.dispose();
  });

  it('a picture that steps smaller is drawn in part of the textures there are', () => {
    const size = { width: WIDTH, height: HEIGHT };
    const rooms = new PictureRooms({ getDrawingBufferSize: (v) => v.set(WIDTH, HEIGHT) }, 1);
    const { of, frame } = stage({ rooms, size });
    rooms.follow();
    of.set({ focus: 6, aperture: 0.002, maxBlur: 0.01 });
    const first = frame().map(({ target }) => target);
    const made = first.map((t) => ({ ...(t.texture.image as { width: number; height: number }) }));
    let again = 0;
    for (const t of new Set(first)) t.addEventListener('dispose', () => (again += 1));
    [size.width, size.height] = [853, 480];
    const drawn = frame();
    expect([drawn[0]!.target.width, drawn[0]!.target.height]).toEqual([427, 240]);
    expect(drawn.map(({ target }) => target.texture.image)).toMatchObject(made);
    expect(again).toBe(0);
    of.dispose();
  });
});
