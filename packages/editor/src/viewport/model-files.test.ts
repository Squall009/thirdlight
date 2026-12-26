/**
 * `ModelFiles` Node tests.
 *
 * Browser-only pixel/WebGL behavior stays UNVERIFIED; these tests use the real
 * pinned GLTFLoader port and a synthetic self-contained GLB (the boundary
 * rules forbid importing another package's test helper or reading fixture
 * files), and assert the resource-ownership ledger instead of pixels.
 */

import { glbBytes } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createResourceManager } from '@thirdlight/runtime';
import { ModelFiles, type VisualDescriptor } from './model-files';

/** A minimal valid glTF 2.0 GLB (empty scene, no buffers). */
function tinyGlb(): Uint8Array {
  const json = JSON.stringify({
    asset: { version: '2.0', generator: 'thirdlight-editor-test' },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
  });
  return glbBytes(json);
}

function descriptor(assetId: string, version: number, byteLength: number): VisualDescriptor {
  return { assetId, version, sourceDigest: 'ab'.repeat(32), sourceByteLength: byteLength };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('ModelFiles — superseded preview disposal (GG-4)', () => {
  it('discards and disposes a stale successful preview instead of leaking it', async () => {
    const scene = new THREE.Scene();
    const bytes = tinyGlb();
    const len = bytes.byteLength;
    let calls = 0;
    const instances = new ModelFiles({
      resolve: async () => {
        calls += 1;
        return bytes;
      },
      descriptorFor: (assetId) => descriptor(assetId, 1, len),
    });

    // Both previews start in the same synchronous block: A's load settles
    // before B supersedes it, so A's late `.then` takes the stale branch.
    const a = instances.previewAsset(descriptor('asset-0000000000000001', 1, len), scene);
    const b = instances.previewAsset(descriptor('asset-0000000000000002', 1, len), scene);
    const [ra, rb] = await Promise.all([a, b]);
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(ra.ok).toBe(false);
    if (!ra.ok) expect(['asset_load_stale', 'asset_load_cancelled']).toContain(ra.code);
    expect(rb.ok).toBe(true);

    // Only the surviving preview holder is attached to the scene.
    expect(instances.previewSession()?.assetId).toBe('asset-0000000000000002');
    expect(scene.children).toHaveLength(1);

    instances.dispose();
    expect(scene.children).toHaveLength(0);
    const own = instances.ownership();
    expect(own.outstanding).toBe(0);
    expect(own.allocations).toBe(own.releases);
  });
});

describe('ModelFiles — a preview and another read of the same file', () => {
  it('a piece or clip read started while the preview loads joins its load instead of superseding it', async () => {
    const scene = new THREE.Scene();
    const bytes = tinyGlb();
    const len = bytes.byteLength;
    let calls = 0;
    const instances = new ModelFiles({
      resolve: async () => {
        calls += 1;
        await flush();
        return bytes;
      },
      descriptorFor: (assetId) => descriptor(assetId, 1, len),
    });
    const id = 'asset-0000000000000004';
    const preview = instances.previewAsset(descriptor(id, 1, len), scene);
    const read = instances.prepared(id);
    const [p, r] = await Promise.all([preview, read]);
    expect(p.ok, JSON.stringify(p)).toBe(true);
    expect(r).not.toBeNull();
    expect(calls).toBe(1);
    expect(instances.previewSession()?.assetId).toBe(id);
    instances.clearPreview();
    instances.dispose();
    await flush();
    expect(instances.ownership().outstanding).toBe(0);
  });
});

/** One triangle with a colour a vertex. */
function colouredGlb(): Uint8Array {
  const bin = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]).buffer);
  const json = JSON.stringify({
    asset: { version: '2.0', generator: 'thirdlight-editor-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 } }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 36 }],
    buffers: [{ byteLength: 72 }],
  });
  return glbBytes(json, bin);
}

describe('ModelFiles — the model an effect draws', () => {
  it('has its vertex colours where the asset says they are its colour, not where they are data; none for a file that cannot be read', async () => {
    const bytes = colouredGlb();
    const files = new ModelFiles({
      resolve: async (d) => {
        if (d.assetId === 'gone') throw new Error('no such file');
        return bytes;
      },
      descriptorFor: (assetId) => descriptor(assetId, 1, bytes.byteLength),
      vertexColorsFor: (assetId) => (assetId === 'bird' ? 'tint' : 'data'),
    });
    const drawn = (root: THREE.Object3D | null): boolean[] => {
      const out: boolean[] = [];
      root?.traverse((o) => {
        if (o instanceof THREE.Mesh) out.push((o.material as THREE.MeshStandardMaterial).vertexColors);
      });
      return out;
    };
    expect(drawn(await files.effectModel('bird'))).toEqual([true]);
    expect(drawn(await files.effectModel('leaf'))).toEqual([false]);
    expect(await files.effectModel('gone')).toBeNull();
    files.dispose();
  });
});

describe('ModelFiles — a query holds a file only while it is handed over', () => {
  it('a piece or thumbnail read leaves nothing resident once the caller has it', async () => {
    const bytes = tinyGlb();
    const len = bytes.byteLength;
    const resources = createResourceManager();
    const files = new ModelFiles({ resolve: async () => bytes, descriptorFor: (assetId) => descriptor(assetId, 1, len), resources });
    expect(await files.prepared('m-q')).not.toBeNull();
    resources.settle();
    expect(resources.has('model', 'm-q@1')).toBe(false);
    files.dispose();
    resources.settle();
    expect(resources.observe().resident).toEqual({});
  });
});
