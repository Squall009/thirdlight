/**
 * A model file read into packed clips, against three's own GLTFLoader over the
 * same bytes: the same clips, tracks, keys and interpolations, however the
 * file stores them; and the reads' two ends over a real structured clone.
 */
import { describe, expect, it } from 'vitest';
import type { AnimationClip, Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { glbBytes } from '@thirdlight/shared';
import { MODEL_CHANNEL_WORDS, readModelFile, type ModelFile } from '@thirdlight/project-model/model-file';
import { createGltfLoaderPort } from './gltf-loader';
import { sha256Hex } from '@thirdlight/shared';
import { createModelFileReader, FILE_READS_AT_ONCE, runModelFileWorker } from './model-file-worker';
import type { MeshWorkerPort } from './worker-port';
import { buildGlb, descriptorFor } from './test-glb';

interface Built {
  json: { nodes: object[]; meshes?: object[]; accessors: Record<string, unknown>[]; bufferViews: Record<string, unknown>[]; animations: { name?: string; samplers: Record<string, unknown>[]; channels: { sampler: number; target: { node?: number; path: string } }[] }[]; [k: string]: unknown };
  bin: number[];
}

/** A skeleton file of `bones` nodes and three clips: float keys, one shared time list, normalized shorts, stepped scales, a channel with no node. */
function skeletonFile(edit: (b: Built) => void = () => undefined): Uint8Array {
  const bones = 5;
  const b: Built = { json: { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [], accessors: [], bufferViews: [], animations: [] }, bin: [] };
  for (let i = 0; i < bones; i += 1) b.json.nodes.push({ ...(i === 3 ? {} : { name: `Bone.${i}` }), ...(i + 1 < bones ? { children: [i + 1] } : {}) });
  const accessor = (data: Float32Array | Int16Array, type: string, count: number, more: object = {}): number => {
    const bytes = new Uint8Array(data.buffer);
    while (b.bin.length % 4 !== 0) b.bin.push(0);
    b.json.bufferViews.push({ buffer: 0, byteOffset: b.bin.length, byteLength: bytes.length });
    b.bin.push(...bytes);
    b.json.accessors.push({ bufferView: b.json.bufferViews.length - 1, componentType: data instanceof Float32Array ? 5126 : 5122, type, count, ...more });
    return b.json.accessors.length - 1;
  };
  const times = accessor(Float32Array.of(0, 0.5, 1.25), 'SCALAR', 3);
  for (let c = 0; c < 3; c += 1) {
    const clip: Built['json']['animations'][number] = { ...(c === 1 ? {} : { name: `clip ${c}` }), samplers: [], channels: [] };
    const channel = (node: number | undefined, path: string, output: number, interpolation?: string): void => {
      clip.samplers.push({ input: times, output, ...(interpolation !== undefined ? { interpolation } : {}) });
      clip.channels.push({ sampler: clip.samplers.length - 1, target: { ...(node !== undefined ? { node } : {}), path } });
    };
    for (let n = 0; n < bones; n += 1) {
      channel(n, 'translation', accessor(Float32Array.from({ length: 9 }, (_, i) => c + n * 0.1 + i), 'VEC3', 3));
      channel(n, 'rotation', accessor(Int16Array.from({ length: 12 }, (_, i) => 32767 - i * 700 - n), 'VEC4', 3, { normalized: true }), 'LINEAR');
      channel(n, 'scale', accessor(Float32Array.from({ length: 9 }, (_, i) => 1 + i * 0.01), 'VEC3', 3), 'STEP');
    }
    channel(undefined, 'scale', 1);
    b.json.animations.push(clip);
  }
  edit(b);
  return glbBytes(JSON.stringify({ ...b.json, buffers: [{ byteLength: b.bin.length }] }), Uint8Array.from(b.bin));
}

const plain = (clips: readonly AnimationClip[]): unknown =>
  clips.map((c) => ({ name: c.name, duration: c.duration, tracks: c.tracks.map((t) => [t.name.replace(/^[0-9a-f-]{36}\./, 'unnamed.'), t.constructor.name, t.getInterpolation(), [...t.times], [...t.values]]) }));
const three = async (bytes: Uint8Array): Promise<readonly AnimationClip[]> => (await new GLTFLoader().parseAsync(bytes.slice().buffer, '')).animations;
const ours = (bytes: Uint8Array, files?: ReturnType<typeof createModelFileReader>) => createGltfLoaderPort(files !== undefined ? { files } : {}).load(bytes, { signal: new AbortController().signal, descriptor: descriptorFor(bytes) });
const readOf = (bytes: Uint8Array): ModelFile => {
  const f = readModelFile(bytes);
  if (typeof f === 'string') throw new Error(f);
  return f;
};

describe('a model file read into packed clips', () => {
  it("gives three's own clips: names, durations, tracks, interpolations and keys", async () => {
    for (const bytes of [skeletonFile(), buildGlb({ clipNames: ['Idle', 'Run'] })]) {
      const loaded = await ours(bytes);
      expect(loaded.clipFacts).toHaveLength(loaded.animations.length);
      expect(plain(loaded.animations)).toEqual(plain(await three(bytes)));
      expect(loaded.clipFacts!.map((f) => f.tracks)).toEqual(loaded.animations.map((c) => c.tracks.length));
    }
  });

  it('keeps each clip as numbers: shared times once, and nothing of the clips left in the document or its bytes', () => {
    const f = readOf(skeletonFile());
    expect(f.clips).toHaveLength(3);
    expect(f.clips![0]!.channels.length).toBe(15 * MODEL_CHANNEL_WORDS);
    // 3 times, then 9 + 12 + 9 values a bone and clip.
    expect(f.keys.length).toBe(3 + 3 * 5 * 30);
    expect(f.json['animations']).toBeUndefined();
    expect(f.json['accessors']).toEqual([]);
    expect(f.json['bufferViews']).toEqual([]);
    expect(f.bin).toBeNull();
  });

  it("keeps a mesh's accessors and bytes where a clip shares them", async () => {
    // The clip's times are the mesh's own custom attribute.
    const bytes = skeletonFile((b) => {
      b.json.meshes = [{ primitives: [{ attributes: { POSITION: 1, _TIMES: 0 } }] }];
      b.json.nodes[4] = { name: 'Body', mesh: 0 };
    });
    const f = readOf(bytes);
    expect((f.json['accessors'] as unknown[]).length).toBe(2);
    const loaded = await ours(bytes);
    const mesh = loaded.root.getObjectByName('Body') as Mesh;
    expect([...mesh.geometry.getAttribute('position').array]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...mesh.geometry.getAttribute('_times').array]).toEqual([0, 0.5, 1.25]);
    expect(plain(loaded.animations)).toEqual(plain(await three(bytes)));
  });

  it("keeps the bytes a morph target's sparse part names where a clip shares them", async () => {
    // It moves the vertex the first two bytes of the clips' times name (the first), by the first bone's first scale.
    const bytes = skeletonFile((b) => {
      b.json.accessors.push({ componentType: 5126, type: 'VEC3', count: 3, sparse: { count: 1, indices: { bufferView: 0, componentType: 5123 }, values: { bufferView: 3 } } });
      b.json.meshes = [{ primitives: [{ attributes: { POSITION: 1 }, targets: [{ POSITION: b.json.accessors.length - 1 }] }] }];
      b.json.nodes[4] = { name: 'Body', mesh: 0 };
    });
    const kept = readOf(bytes).json['bufferViews'] as unknown[];
    expect(kept.flatMap((v, i) => (v !== null ? [i] : []))).toEqual([0, 1, 3]);
    const mesh = (await ours(bytes)).root.getObjectByName('Body') as Mesh;
    expect([...mesh.geometry.morphAttributes.position![0]!.array]).toEqual([1, 1.01, 1.02, 0, 0, 0, 0, 0, 0].map(Math.fround));
  });

  it('leaves clips it does not read to the loader, whole', async () => {
    const cubic = skeletonFile((b) => {
      const s = b.json.animations[0]!.samplers[1]!;
      s['interpolation'] = 'CUBICSPLINE';
    });
    const backwards = skeletonFile((b) => {
      const v = new Uint8Array(Float32Array.of(0, 2, 1).buffer);
      for (let i = 0; i < v.length; i += 1) b.bin[i] = v[i]!;
    });
    for (const bytes of [cubic, backwards]) {
      expect(readOf(bytes).clips).toBeNull();
      const loaded = await ours(bytes);
      expect(loaded.clipFacts).toBeUndefined();
      expect(loaded.animations).toHaveLength(3);
    }
    expect(readOf(buildGlb({ clip: false })).clips).toEqual([]);
  });

  it('digests a file on the other end, the buffer handed over and back; a broken worker says the file is lost', async () => {
    const { port1, port2 } = new MessageChannel();
    let served = 0;
    runModelFileWorker({ post: (m, t) => (served++, port2.postMessage(m, t === undefined ? [] : [...t])), listen: (on) => void (port2.onmessage = (e) => on(e.data)) }, () => () => Promise.reject(new Error('no files here')));
    let broke: (m: string) => void = () => undefined;
    let deaf = false;
    const port: MeshWorkerPort = { post: (m, t) => void (deaf || port1.postMessage(m, t === undefined ? [] : [...t])), listen: (on) => void (port1.onmessage = (e) => on(e.data)), onError: (h) => void (broke = h), terminate: () => undefined };
    const files = createModelFileReader(() => port);
    const bytes = new Uint8Array(200_000).fill(7);
    const hex = sha256Hex(bytes);
    try {
      const given = bytes.slice().buffer;
      const back = await files.digest(given);
      expect(served).toBe(1);
      expect(given.byteLength).toBe(0);
      expect(back?.hex).toBe(hex);
      expect(new Uint8Array(back!.bytes)).toEqual(bytes);
      // A small file never leaves the page.
      expect((await files.digest(new ArrayBuffer(8)))?.hex).toBe(sha256Hex(new Uint8Array(8)));
      expect(served).toBe(1);
      deaf = true;
      const lost = files.digest(bytes.slice().buffer);
      broke('gone');
      expect(await lost).toBeNull();
      expect((await files.digest(bytes.slice().buffer))?.hex).toBe(hex);
    } finally {
      port1.close();
      port2.close();
    }
  });

  it("reads a build's files on the other end in the order asked, a few at once however many are asked for", async () => {
    const { port1, port2 } = new MessageChannel();
    const begun: string[] = [];
    let asked = 0;
    const give = new Map<string, (failed?: string) => void>();
    runModelFileWorker({ post: (m, t) => port2.postMessage(m, t === undefined ? [] : [...t]), listen: (on) => void (port2.onmessage = (e) => (on(e.data), void (asked += 1))) }, (root) => (path) => {
      begun.push(root + path);
      return new Promise((ok, no) => give.set(path, (failed) => (failed !== undefined ? no(new Error(failed)) : ok(new TextEncoder().encode(path).buffer))));
    });
    const port: MeshWorkerPort = { post: (m, t) => port1.postMessage(m, t === undefined ? [] : [...t]), listen: (on) => void (port1.onmessage = (e) => on(e.data)), onError: () => undefined, terminate: () => undefined };
    const files = createModelFileReader(() => port, 'build/');
    const names = Array.from({ length: 30 }, (_, i) => `f${i}`);
    // Messages and digests take as long as the machine lets them: what must come is waited for, and a turn more for what must not.
    const turn = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
    const until = async (there: () => boolean): Promise<void> => {
      while (!there()) await turn();
      await turn();
    };
    try {
      const answers = names.map((n) => files.file(n).then((f) => new TextDecoder().decode(f!.bytes), (e: Error) => e.message));
      await until(() => asked === names.length);
      expect(begun).toEqual(names.slice(0, FILE_READS_AT_ONCE).map((n) => `build/${n}`));
      // One done and one that failed: the next two are read, whatever was asked for in between.
      give.get('f3')!();
      give.get('f0')!('HTTP 404');
      await until(() => begun.length >= FILE_READS_AT_ONCE + 2);
      expect(begun).toHaveLength(FILE_READS_AT_ONCE + 2);
      for (const name of names) {
        await until(() => give.has(name));
        give.get(name)!();
      }
      expect(await Promise.all(answers)).toEqual(names.map((n) => (n === 'f0' ? 'HTTP 404' : n)));
      expect(begun).toEqual(names.map((n) => `build/${n}`));
    } finally {
      port1.close();
      port2.close();
    }
  });

  it('reads on the other end of a worker channel, and on the page when the worker breaks', async () => {
    const { port1, port2 } = new MessageChannel();
    let served = 0;
    runModelFileWorker({ post: (m, t) => (served++, port2.postMessage(m, t === undefined ? [] : [...t])), listen: (on) => void (port2.onmessage = (e) => on(e.data)) }, () => () => Promise.reject(new Error('no files here')));
    let broke: (m: string) => void = () => undefined;
    let deaf = false;
    const port: MeshWorkerPort = { post: (m, t) => void (deaf || port1.postMessage(m, t === undefined ? [] : [...t])), listen: (on) => void (port1.onmessage = (e) => on(e.data)), onError: (h) => void (broke = h), terminate: () => undefined };
    const files = createModelFileReader(() => port);
    const bytes = skeletonFile();
    try {
      const loaded = await ours(bytes, files);
      expect(served).toBe(1);
      expect(plain(loaded.animations)).toEqual(plain(await three(bytes)));
      expect(bytes.length).toBeGreaterThan(0);
      deaf = true;
      const left = files.read(bytes);
      broke('the script could not be loaded');
      expect(await left).toEqual(readModelFile(bytes));
      expect(served).toBe(1);
      expect(await files.read(bytes)).toEqual(readModelFile(bytes));
      expect(await files.read(new Uint8Array(40))).toBe('not a GLB (version 2)');
    } finally {
      port1.close();
      port2.close();
    }
  });
});
