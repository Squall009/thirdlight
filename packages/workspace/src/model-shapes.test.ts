/** Rough shapes joined into one model file: every part of each still finds its own data in it. */
import { glbBytes, readGlb } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { joinShapes, modelPieces } from './model-shapes';

type Json = Record<string, unknown>;
type Lists = Record<string, Record<string, unknown>[]>;

/** A shape with a child that is skinned and moves: one triangle of `size`, its lowest point at `low`. */
function shape(size: number, low: number): Uint8Array {
  const numbers = new Float32Array([0, low, 0, size, low, 0, 0, low + size, 0, 0, 1, size, size]);
  const bin = new Uint8Array(numbers.buffer);
  const accessor = (bufferView: number, count: number, type: string, more: object = {}): object => ({ bufferView, componentType: 5126, count, type, ...more });
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'draft_LOD0', mesh: 0, children: [1] }, { name: 'arm', skin: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ name: String(size) }],
    skins: [{ joints: [1], skeleton: 0 }],
    animations: [{ name: 'turn', channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }], samplers: [{ input: 1, output: 0 }] }],
    accessors: [accessor(0, 3, 'VEC3', { min: [0, low, 0], max: [size, low + size, 0] }), accessor(1, 2, 'SCALAR', { min: [0], max: [1] })],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 8 }],
    buffers: [{ byteLength: bin.length }],
  };
  return glbBytes(JSON.stringify(json), bin);
}

/** The first numbers an accessor of a file reads. */
function numbersAt(glb: { json: Json; bin: Uint8Array | null }, accessor: number, count: number): number[] {
  const { accessors, bufferViews } = glb.json as unknown as Lists;
  const { byteOffset } = bufferViews![accessors![accessor]!['bufferView'] as number]! as { byteOffset: number };
  return [...new Float32Array(glb.bin!.slice(byteOffset, byteOffset + 4 * count).buffer)];
}

describe('rough shapes joined into one file', () => {
  it('has each as the piece it is named, with its own data', () => {
    const joined = readGlb(joinShapes([{ name: 'small', glb: shape(1, 0.5) }, { name: 'big', glb: shape(3, 0) }], {})!);
    if (typeof joined === 'string') throw new Error(joined);
    const { nodes, meshes, skins, animations, scenes, materials } = joined.json as unknown as Lists;
    expect(nodes!.map((n) => [n['name'], n['mesh'], n['children'], n['skin']])).toEqual([['small_LOD0', 0, [1], undefined], ['arm', undefined, undefined, 0], ['big_LOD0', 1, [3], undefined], ['arm', undefined, undefined, 1]]);
    expect([scenes![0]!['nodes'], materials!.map((m) => m['name'])]).toEqual([[0, 2], ['1', '3']]);
    expect([skins![1], (animations![1]!['channels'] as { target: Json }[])[0]!.target]).toEqual([{ joints: [3], skeleton: 2 }, { node: 3, path: 'translation' }]);
    const primitive = (meshes![1]!['primitives'] as { attributes: { POSITION: number }; material: number }[])[0]!;
    expect([primitive.material, numbersAt(joined, primitive.attributes.POSITION, 6)]).toEqual([1, [0, 0, 0, 3, 0, 0]]);
    const sampler = (animations![1]!['samplers'] as { input: number; output: number }[])[0]!;
    expect([numbersAt(joined, sampler.input, 2), numbersAt(joined, sampler.output, 4)]).toEqual([[0, 1], [0, 0, 0, 3]]);
  });

  it('puts back where its own file has it what was stood on the ground, nothing else', () => {
    const lows = (floors: Record<string, number>, low: number): unknown => (readGlb(joinShapes([{ name: 'blade', glb: shape(1, low) }], floors)!) as { json: Lists }).json['nodes']![0]!['translation'];
    expect([lows({ blade: -0.4 }, 0), lows({ blade: 0 }, 0), lows({ other: -0.4 }, 0), lows({ blade: -0.4 }, 0.2)]).toEqual([[0, -0.4, 0], undefined, undefined, undefined]);
  });

  it('is refused for what is no shape', () => {
    expect(joinShapes([{ name: 'a', glb: new Uint8Array([1, 2, 3]) }], {})).toBeNull();
    expect(joinShapes([{ name: 'a', glb: glbBytes(JSON.stringify({ asset: { version: '2.0' }, images: [{ uri: 'bark.png' }] }), new Uint8Array(4)) }], {})).toBeNull();
  });
});

describe('the pieces of a model\'s file', () => {
  it('are as large as they are seen close up, each where the file has it', () => {
    const two = joinShapes([{ name: 'blade', glb: shape(1, 0) }, { name: 'grip', glb: shape(2, 0.25) }], { blade: -0.4 })!;
    expect(modelPieces(two)).toEqual([
      { name: 'blade', min: [0, -0.4, 0], max: [1, 0.6, 0], solid: false },
      { name: 'grip', min: [0, 0.25, 0], max: [2, 2.25, 0], solid: false },
    ]);
    expect(modelPieces(new Uint8Array([1, 2, 3]))).toEqual([]);
  });

  it('are solid when the file has a collision part for them, which is no piece itself; coarser levels are none either', () => {
    const { json, bin } = readGlb(shape(2, 0)) as { json: Json & Lists; bin: Uint8Array };
    const at = (name: string, more: object = {}): Record<string, unknown> => ({ name, mesh: 0, ...more });
    json['nodes'] = [at('crate_LOD0', { translation: [1, 0, 0], scale: [2, 1, 1] }), at('crate_LOD1', { scale: [9, 9, 9] }), at('crate_COL'), at('lid_LOD0'), { name: 'empty' }];
    json['scenes'] = [{ nodes: [0, 1, 2, 3, 4] }];
    expect(modelPieces(glbBytes(JSON.stringify(json), bin))).toEqual([
      { name: 'crate', min: [1, 0, 0], max: [5, 2, 0], solid: true },
      { name: 'lid', min: [0, 0, 0], max: [2, 2, 0], solid: false },
    ]);
  });
});
