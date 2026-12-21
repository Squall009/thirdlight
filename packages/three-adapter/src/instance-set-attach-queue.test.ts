import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { InstanceSetAttachQueue } from './instance-set-attach-queue';
import { createModelsRealization, type InstanceSetRef, type SceneAdapterModels } from './models';
import { createGltfLoaderPort } from './gltf-loader';
import { buildGlb } from './test-glb';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

const DIGEST = 'd62fc659f569b42c0f828ebf08eac661b5afe4312f81266a178ea3d3e25678be';
const BUF_DIGEST = 'a'.repeat(64);
const GLB_BYTES = buildGlb({ clipNames: [] });

function makeBuffer(count = 1): ArrayBuffer {
  const f = new Float32Array(count * INSTANCE_FLOATS);
  for (let i = 0; i < count; i += 1) {
    f[i * INSTANCE_FLOATS] = i;
    f[i * INSTANCE_FLOATS + 6] = 1;
    f[i * INSTANCE_FLOATS + 7] = 1;
    f[i * INSTANCE_FLOATS + 8] = 1;
    f[i * INSTANCE_FLOATS + 9] = 1;
  }
  return f.buffer;
}

describe('InstanceSetAttachQueue', () => {
  it('drains FIFO within budget, defers on zero budget up to maxDeferFrames, and skips removed or not-ready entries', () => {
    const q = new InstanceSetAttachQueue();
    let clock = 0;
    const order: string[] = [];

    q.enqueue('a');
    q.enqueue('skip');
    q.enqueue('b');
    q.enqueue('c');
    q.enqueue('removed');
    q.remove('removed');
    expect(q.size).toBe(4);
    expect(q.has('removed')).toBe(false);

    // Zero budget defers up to maxDeferFrames (2), then attaches one for forward progress.
    expect(q.drain(0, () => clock, (id) => (order.push(id), true), 2)).toBe(0);
    expect(q.drain(0, () => clock, (id) => (order.push(id), true), 2)).toBe(0);
    expect(q.drain(0, () => clock, (id) => (order.push(id), true), 2)).toBe(1);
    expect(order).toEqual(['a']);

    // Skipped entry returning false does not consume the frame's slot; budget stops after 'b' finishes past 2 ms.
    const attached = q.drain(2, () => clock, (id) => {
      if (id === 'skip') return false;
      order.push(id);
      clock += 3;
      return true;
    });
    expect(attached).toBe(1);
    expect(order).toEqual(['a', 'b']);
    expect(q.size).toBe(1);

    // Remaining entry drains next.
    expect(q.drain(5, () => clock, (id) => (order.push(id), true))).toBe(1);
    expect(order).toEqual(['a', 'b', 'c']);
    expect(q.size).toBe(0);
  });

  it('spreads bulk arriving instance sets across frames when budgetedSetAttach is enabled', async () => {
    const holders = new Map<string, THREE.Group>();
    const ids = ['set-1', 'set-2', 'set-3'];
    const instances = new Map<string, InstanceSetRef>();
    for (const id of ids) {
      holders.set(id, new THREE.Group());
      instances.set(id, { assetId: 'tree', buffer: BUF_DIGEST, count: 1 });
    }
    const buf = makeBuffer(1);
    const models: SceneAdapterModels = {
      assets: [{ assetId: 'tree', version: 1, sourceDigest: DIGEST }],
      animation: [],
      resolveBytes: async () => GLB_BYTES.slice().buffer,
      resolveBuffer: async () => buf.slice(0),
    };
    const res = createModelsRealization({
      schemaVersion: 4,
      models,
      loader: createGltfLoaderPort(),
      modelEntities: new Map(),
      modelAnimationEntities: new Map(),
      instanceEntities: instances,
      holderFor: (id) => holders.get(id) ?? null,
      viewFor: () => null,
      budgetedSetAttach: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const real = res.realization;
    try {
      await real.settled();
      await new Promise((r) => setTimeout(r, 10));
      expect(real.pendingSetCount?.()).toBe(3);
      expect(real.instanceSet('set-1')).toBeNull();

      let clock = 0;
      const step = (): number => real.drainPendingSets!(1, () => (clock += 2));
      expect(step()).toBe(1);
      expect(real.pendingSetCount?.()).toBe(2);
      expect(real.instanceSet('set-1')).not.toBeNull();
      expect(real.instanceSet('set-2')).toBeNull();

      // Remove one queued set before it attaches.
      real.removeEntities(new Set(['set-2']));
      expect(real.pendingSetCount?.()).toBe(1);

      expect(real.drainPendingSets!(Number.POSITIVE_INFINITY, () => clock)).toBe(1);
      expect(real.pendingSetCount?.()).toBe(0);
      expect(real.instanceSet('set-3')).not.toBeNull();
    } finally {
      real.dispose();
    }
  });
});
