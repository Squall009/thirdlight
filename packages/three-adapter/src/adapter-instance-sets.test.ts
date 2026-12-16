/**
 * Instance sets with bounds through the adapter as a page makes it (`createSceneAdapter`, the models block, a real
 * GLB and a real buffer): the realization starts while the adapter is being built, and a set with bounds asks its
 * scene's end then. Without a voxel world the set has no end and loads whole with the start; under a voxel world it
 * is loaded by tile and the start's ready waits on none of it.
 */
import { describe, expect, it } from 'vitest';
import type { Runtime, RuntimeSnapshot } from '@thirdlight/runtime';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { createSceneAdapter, type SceneAdapterModels } from './index';
import { createGltfLoaderPort } from './gltf-loader';
import { buildGlb } from './test-glb';

const MODEL_DIGEST = 'd62fc659f569b42c0f828ebf08eac661b5afe4312f81266a178ea3d3e25678be';
const BUFFER_DIGEST = 'b'.repeat(64);
const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const GLB = buildGlb({ clipNames: [] });

function stubCanvas(): Record<string, unknown> {
  return { getContext: () => null, width: 640, height: 480, clientWidth: 640, clientHeight: 480 };
}

/** Two copies 10 m apart, scale 1. */
function copies(): ArrayBuffer {
  const f = new Float32Array(2 * INSTANCE_FLOATS);
  f.set([0, 0, 0, 0, 0, 0, 1, 1, 1, 1], 0);
  f.set([10, 0, 0, 0, 0, 0, 1, 1, 1, 1], INSTANCE_FLOATS);
  return f.buffer;
}

function scene(withWorld: boolean): unknown {
  const entities: unknown[] = [
    { id: 'cam', components: { transform: { ...T }, camera: { type: 'perspective', fovY: 45, near: 0.1, far: 100 } } },
    {
      id: 'set-1',
      components: {
        transform: { ...T },
        instances: { asset: { assetId: 'asset-rock' }, buffer: BUFFER_DIGEST, count: 2, bounds: { min: [0, 0, 0], max: [10, 0, 0], scale: 1 } },
      },
    },
  ];
  if (withWorld) entities.push({ id: 'world', components: { transform: { ...T }, voxelWorld: { world: 'ground' } } });
  return { schemaVersion: 3, sceneId: 'scene-main', revision: 1, entities };
}

function runtime(): Runtime {
  return {
    getInterpolatedState: () => ({ ok: true, state: { transforms: [] } }),
    getDiagnostics: () => ({ ok: true, diagnostics: { stepIndex: 0 } }),
    dispose: () => undefined,
  } as unknown as Runtime;
}

function models(reads: string[]): SceneAdapterModels {
  return {
    assets: [{ assetId: 'asset-rock', version: 1, sourceDigest: MODEL_DIGEST }],
    animation: [],
    resolveBytes: () => {
      const b = new ArrayBuffer(GLB.byteLength);
      new Uint8Array(b).set(GLB);
      return Promise.resolve(b);
    },
    resolveBuffer: (digest) => {
      reads.push(digest);
      return Promise.resolve(copies());
    },
  };
}

function make(withWorld: boolean, reads: string[]): ReturnType<typeof createSceneAdapter> {
  const s = scene(withWorld);
  return createSceneAdapter(stubCanvas(), {
    runtime: runtime(),
    snapshot: { snapshotId: 'p@r1', projectId: 'p', revision: 1, scene: s } as unknown as RuntimeSnapshot,
    models: models(reads),
    modelsLoader: createGltfLoaderPort(),
  });
}

const settle = (p: Promise<unknown>): Promise<unknown> => p.then((r) => new Promise((res) => setTimeout(() => res(r), 50)));

describe('instance sets with bounds through createSceneAdapter', () => {
  it('no voxel world: the adapter is built and the set loads whole with the start', async () => {
    const reads: string[] = [];
    const adapter = make(false, reads);
    expect(await settle(adapter.modelsSettled!())).toMatchObject({ ok: true });
    expect(reads).toEqual([BUFFER_DIGEST]);
    adapter.dispose();
  });

  it('under a voxel world: the adapter is built, the set is loaded by tile and the start reads none of it', async () => {
    const reads: string[] = [];
    const adapter = make(true, reads);
    expect(await settle(adapter.modelsSettled!())).toMatchObject({ ok: true });
    expect(reads).toEqual([]);
    adapter.dispose();
  });
});
