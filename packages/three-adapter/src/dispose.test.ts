/**
 * The dispose helpers — a released subtree fires `dispose` on
 * every node (the renderer drops its render objects), lights free their
 * shadows, owned skeletons go, other entities' nodes are skipped; node-made
 * attributes of instanced meshes are deleted from every live renderer's
 * attribute map (never the geometry's own); and the fixes built on them
 * (material library refcounts, look-override copies, batching).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Backend, MeshBasicNodeMaterial, Renderer } from 'three/webgpu';

import { createAutoBatcher, markBatchable } from './batching';
import { disposeObjectTree, installAttributeRelease, installBindingRelease, installUnbuiltRelease, liveRenderers, releaseMrtContexts, releaseNodeAttributes, trackRenderer } from './dispose';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { releaseEmissiveLooks, setEntityLook, SHARED_MATERIAL_KEY } from './node-materials';
import { programRenderer } from './test-programs';

const disposals = (o: THREE.Object3D): { n: number } => {
  const c = { n: 0 };
  o.addEventListener('dispose' as never, () => {
    c.n += 1;
  });
  return c;
};

/** A stub renderer with the private fields dispose.ts reads (three r187: its attribute map holds an interleaved attribute's buffer). */
function stubRenderer(ros: { object: unknown; geometry: THREE.BufferGeometry; extra: unknown[] }[]): { renderer: unknown; deleted: unknown[] } {
  const deleted: unknown[] = [];
  const live = new Set<unknown>(ros.flatMap((r) => r.extra).map((a) => ((a as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute === true ? (a as THREE.InterleavedBufferAttribute).data : a)));
  const renderer = {
    _objects: {
      _renderObjects: new Set(
        ros.map((r) => ({
          object: r.object,
          geometry: r.geometry,
          getAttributes: () => [...Object.values(r.geometry.attributes), ...(r.geometry.index !== null ? [r.geometry.index] : []), ...r.extra],
        })),
      ),
    },
    _attributes: {
      delete(a: unknown) {
        if (!live.has(a)) return null;
        live.delete(a);
        deleted.push(a);
        return {};
      },
    },
  };
  return { renderer, deleted };
}

describe('disposeObjectTree', () => {
  it('disposes every node of the subtree, skips other entities, frees shadows and owned skeletons, keeps geometry and material', () => {
    const geometry = new THREE.BoxGeometry();
    const material = new THREE.MeshStandardMaterial();
    let geometryDisposed = 0;
    let materialDisposed = 0;
    geometry.addEventListener('dispose', () => void (geometryDisposed += 1));
    material.addEventListener('dispose', () => void (materialDisposed += 1));
    const root = new THREE.Group();
    const mesh = new THREE.Mesh(geometry, material);
    const light = new THREE.PointLight(0xffffff, 1);
    light.castShadow = true;
    let shadowDisposed = 0;
    const shadowDispose = light.shadow.dispose.bind(light.shadow);
    light.shadow.dispose = () => {
      shadowDisposed += 1;
      shadowDispose();
    };
    const bone = new THREE.Bone();
    const skinned = new THREE.SkinnedMesh(geometry, material);
    skinned.add(bone);
    skinned.bind(new THREE.Skeleton([bone]));
    let skeletonDisposed = 0;
    skinned.skeleton.dispose = () => void (skeletonDisposed += 1);
    const other = new THREE.Mesh(geometry, material);
    other.userData['entity'] = 'other';
    const otherChild = new THREE.Mesh(geometry, material);
    other.add(otherChild);
    root.add(mesh, light, skinned, other);
    const seen = [root, mesh, light, skinned, bone].map(disposals);
    const notSeen = [other, otherChild].map(disposals);

    const n = disposeObjectTree(root, { skip: (o) => o.userData['entity'] === 'other', ownedSkeletons: true, renderers: [] });
    expect(n).toBe(5);
    expect(seen.map((c) => c.n)).toEqual([1, 1, 1, 1, 1]);
    expect(notSeen.map((c) => c.n)).toEqual([0, 0]);
    expect(shadowDisposed).toBe(1);
    expect(skeletonDisposed).toBe(1);
    // Geometry and material belong to their owners.
    expect(geometryDisposed).toBe(0);
    expect(materialDisposed).toBe(0);
    expect(disposeObjectTree(null)).toBe(0);
  });

  it('releases the node-made attributes of instanced meshes in every live renderer, never the geometry\'s own', () => {
    const geometry = new THREE.BoxGeometry();
    const material = new THREE.MeshBasicMaterial();
    const batch = new THREE.InstancedMesh(geometry, material, 1025);
    const kept = new THREE.InstancedMesh(geometry, material, 1025);
    const matrices = [new THREE.InterleavedBufferAttribute(new THREE.InstancedInterleavedBuffer(new Float32Array(16), 16, 1), 4, 0, false), {}];
    const keptMatrices = [{}];
    const a = stubRenderer([
      { object: batch, geometry, extra: matrices },
      { object: kept, geometry, extra: keptMatrices },
    ]);
    const b = stubRenderer([{ object: batch, geometry, extra: [matrices[1]] }]);
    const untrackA = trackRenderer(a.renderer);
    const untrackB = trackRenderer(b.renderer);
    expect(liveRenderers()).toEqual(expect.arrayContaining([a.renderer, b.renderer]));
    const holder = new THREE.Group();
    holder.add(batch);
    disposeObjectTree(holder);
    // three keys an interleaved attribute's GPU buffer by the buffer it views.
    expect(a.deleted).toEqual([(matrices[0] as THREE.InterleavedBufferAttribute).data, matrices[1]]);
    expect(b.deleted).toEqual([matrices[1]]);
    // The shared geometry's attributes and the other mesh's buffers stay.
    expect(a.deleted).not.toContain(geometry.attributes['position']);
    expect(a.deleted).not.toContain(keptMatrices[0]);
    untrackA();
    untrackB();
    expect(liveRenderers()).not.toContain(a.renderer);
    // Renderers without the private fields (another three version) are skipped, not an error.
    expect(releaseNodeAttributes(new Set([kept]), [{}, null])).toBe(0);
  });
});

describe('three renderer internals (stubbed)', () => {
  it('releaseMrtContexts disposes the render objects drawn with a gone MRT and forgets its contexts', () => {
    const mrt = { id: 7 };
    const other = { id: 8 };
    const disposed: string[] = [];
    const ro = (name: string, m: unknown) => ({ context: { mrt: m }, dispose: () => void disposed.push(name) });
    const renderer = {
      _objects: { _renderObjects: new Set([ro('a', mrt), ro('b', other), ro('c', mrt)]) },
      _renderContexts: { _renderContexts: { 'x-7-0': { mrt }, 'x-7-1': { mrt }, 'x-8-0': { mrt: other }, 'x-default-0': { mrt: null } } as Record<string, { mrt: unknown }> },
    };
    expect(releaseMrtContexts(renderer, mrt)).toBe(2);
    expect(disposed).toEqual(['a', 'c']);
    expect(Object.keys(renderer._renderContexts._renderContexts)).toEqual(['x-8-0', 'x-default-0']);
    expect(releaseMrtContexts(renderer, null)).toBe(0);
  });
});

describe('fixes built on the helpers', () => {
  const RED: MaterialDefLike = { materialId: 'mat-red', name: 'Red', shader: 'standard', params: { color: '#ff0000' }, textures: {} };

  it('the material library releases a built material (and its texture copies) with its last mesh', async () => {
    const tex = new THREE.Texture();
    const lib = createMaterialLibrary({ loadTexture: async () => tex });
    lib.setMaterials([{ ...RED, textures: { map: 'albedo' } }]);
    const source = new THREE.MeshStandardMaterial({ name: 'src' });
    const a = new THREE.Mesh(new THREE.BoxGeometry(), source);
    const b = new THREE.Mesh(new THREE.BoxGeometry(), source);
    const undoA = lib.apply(a, { '*': 'mat-red' });
    const undoB = lib.apply(b, { '*': 'mat-red' });
    const built = a.material as THREE.MeshStandardMaterial;
    expect(b.material).toBe(built);
    await new Promise((r) => setTimeout(r, 0));
    const copy = built.map;
    expect(copy).not.toBeNull();
    expect(copy).not.toBe(tex);
    let builtDisposed = 0;
    let copyDisposed = 0;
    built.addEventListener('dispose', () => void (builtDisposed += 1));
    copy!.addEventListener('dispose', () => void (copyDisposed += 1));
    undoA();
    expect(builtDisposed).toBe(0);
    undoB();
    expect(builtDisposed).toBe(1);
    expect(copyDisposed).toBe(1);
    expect(b.material).toBe(source);
    // A new source (a recreated shared material) builds anew, holding the same decoded texture (not decoded again).
    let texDisposed = 0;
    tex.addEventListener('dispose', () => void (texDisposed += 1));
    const c = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    lib.apply(c, { '*': 'mat-red' });
    expect(c.material).not.toBe(built);
    await new Promise((r) => setTimeout(r, 0));
    expect(texDisposed).toBe(0);
    // The decoded texture is the resource manager's: freed once no material holds it.
    lib.dispose();
    expect(texDisposed).toBe(1);
  });

  it('releaseEmissiveLooks disposes a look override\'s own copy only', () => {
    const shared = new THREE.MeshStandardMaterial();
    shared.userData[SHARED_MATERIAL_KEY] = true;
    let sharedDisposed = 0;
    shared.addEventListener('dispose', () => void (sharedDisposed += 1));
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), shared);
    setEntityLook(mesh, { emissive: '#ffffff', emissiveIntensity: 1 });
    const copy = mesh.material as THREE.Material;
    expect(copy).not.toBe(shared);
    let copyDisposed = 0;
    copy.addEventListener('dispose', () => void (copyDisposed += 1));
    releaseEmissiveLooks(mesh);
    expect(copyDisposed).toBe(1);
    expect(sharedDisposed).toBe(0);
  });

  it('the auto-batcher disposes a released batch (its mesh and its own geometry, never the source geometry)', async () => {
    const scene = new THREE.Scene();
    const geometry = new THREE.BoxGeometry();
    const material = new THREE.MeshLambertMaterial();
    let sourceDisposed = 0;
    geometry.addEventListener('dispose', () => void (sourceDisposed += 1));
    const members = Array.from({ length: 4 }, (_, i) => {
      const m = new THREE.Mesh(geometry, material);
      m.position.x = i;
      markBatchable(m);
      scene.add(m);
      return m;
    });
    const batcher = createAutoBatcher(scene);
    for (const m of members) batcher.listed(m);
    const camera = new THREE.PerspectiveCamera();
    const batchMesh = (): THREE.Mesh | null => {
      let found: THREE.Mesh | null = null;
      scene.traverse((o) => {
        if (o.userData['tlBatch'] === true) found = o as THREE.Mesh;
      });
      return found;
    };
    /** The batch's object and geometry disposals (which buffers the renderer frees is checked in a real browser). */
    const watch = (mesh: THREE.Mesh): { object: number; geometry: number } => {
      const w = { object: 0, geometry: 0 };
      mesh.addEventListener('dispose' as never, () => void (w.object += 1));
      mesh.geometry.addEventListener('dispose', () => void (w.geometry += 1));
      return w;
    };
    batcher.update(camera);
    expect(batcher.diagnostics().groups).toBe(1);
    const first = batchMesh()!;
    expect(first).not.toBeNull();
    expect(first.geometry).not.toBe(geometry);
    expect(first.geometry.getAttribute('position')).toBe(geometry.getAttribute('position'));
    const w1 = watch(first);
    // All but one hidden: what is left has no partner, and the group is released.
    const show = (visible: boolean): void => {
      for (const m of members.slice(1)) {
        m.visible = visible;
        batcher.touch(m);
      }
      batcher.update(camera);
    };
    show(false);
    expect(batcher.diagnostics().groups).toBe(0);
    expect(w1).toEqual({ object: 1, geometry: 1 });
    expect(sourceDisposed).toBe(0);
    // The group forms again; its material disposed before the next frame (the last box went) takes it out at
    // once and disposes it after the material's own listeners ran (the renderer's render objects go by those).
    show(true);
    expect(batcher.diagnostics().groups).toBe(1);
    const again = batchMesh()!;
    const w2 = watch(again);
    material.dispose();
    expect(batchMesh()).toBeNull();
    expect(w2.object).toBe(0);
    await Promise.resolve();
    expect(w2).toEqual({ object: 1, geometry: 1 });
    expect(sourceDisposed).toBe(0);
    batcher.dispose();
  });

});

describe('installBindingRelease, over three\'s own Bindings', () => {
  type BindingsLike = { getForRender(ro: unknown): unknown; deleteForRender(ro: unknown): void };
  /** A renderer of the pinned three (its own Bindings, made by its own init) on a backend that records the uniform buffers it destroys. */
  const rendererOf = async (): Promise<{ renderer: { _bindings: BindingsLike }; destroyed: unknown[] }> => {
    const destroyed: unknown[] = [];
    class Recording extends (Backend as unknown as new () => object) {
      getDomElement(): unknown {
        return { style: {}, width: 1, height: 1, addEventListener: () => undefined, removeEventListener: () => undefined };
      }
      async init(renderer: unknown): Promise<void> {
        (this as unknown as { renderer: unknown }).renderer = renderer;
      }
      createUniformBuffer(): void {}
      destroyUniformBuffer(b: unknown): void {
        destroyed.push(b);
      }
      createBindings(): void {}
      deleteBindGroupData(): void {}
    }
    const renderer = new (Renderer as unknown as new (b: object) => { init(): Promise<unknown>; _bindings: BindingsLike })(new Recording());
    await renderer.init();
    return { renderer, destroyed };
  };
  // One group shared by two render objects of a render context (the camera's uniforms).
  const shared = (): { buffer: unknown; drawn: unknown; compiling: unknown } => {
    const buffer = { isUniformBuffer: true, release: () => undefined };
    const group = { bindings: [buffer] };
    return { buffer, drawn: { getBindings: () => [group] }, compiling: { getBindings: () => [group] } };
  };

  it('a render object disposed before its bindings were made leaves a shared group to the one still drawing', async () => {
    const { renderer, destroyed } = await rendererOf();
    const { buffer, drawn, compiling } = shared();
    renderer._bindings.getForRender(drawn);
    expect(installBindingRelease(renderer)).toBe(true);
    renderer._bindings.deleteForRender(compiling);
    expect(destroyed).toEqual([]);
    // The one that made them releases them as before.
    renderer._bindings.deleteForRender(drawn);
    expect(destroyed).toEqual([buffer]);
  });

  it('without it three destroys the drawing object\'s buffer (the failure it fixes, in the pinned release)', async () => {
    const { renderer, destroyed } = await rendererOf();
    const { buffer, drawn, compiling } = shared();
    renderer._bindings.getForRender(drawn);
    renderer._bindings.deleteForRender(compiling);
    expect(destroyed).toEqual([buffer]);
  });
});

describe('a geometry let go while its draw waits for its program', () => {
  /** How many programs three's own node builder begins for one mesh whose geometry goes while it is built ahead. */
  const begun = async (install: boolean): Promise<number> => {
    let n = 0;
    const renderer = await programRenderer((r) => {
      const nodes = (r as unknown as { _nodes: { _createNodeBuilder(...a: unknown[]): unknown } })._nodes;
      const create = nodes._createNodeBuilder.bind(nodes);
      nodes._createNodeBuilder = (...a) => ((n += 1), create(...a));
      if (install) expect(installUnbuiltRelease(r)).toBe(true);
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new MeshBasicNodeMaterial());
    let gone = false;
    await renderer.ahead(mesh, async () => {
      if (!gone) mesh.geometry.dispose();
      gone = true;
    });
    expect(gone).toBe(true);
    return n;
  };

  it('has no second program built to list what it never had', async () => {
    expect(await begun(true)).toBe(1);
    // Three alone builds one (the failure it fixes, in the pinned release).
    expect(await begun(false)).toBe(2);
  });
});

describe('a renderer let go of after its lost device refused to make a buffer', () => {
  /** Which of the renderer's own `dispose` and of a geometry let go after it throws. */
  const thrown = async (install: boolean): Promise<{ renderer: boolean; geometry: boolean }> => {
    class Losing extends (Backend as unknown as new () => object) {
      getDomElement(): unknown {
        return { style: {}, width: 1, height: 1, addEventListener: () => undefined, removeEventListener: () => undefined };
      }
      async init(renderer: unknown): Promise<void> {
        (this as unknown as { renderer: unknown }).renderer = renderer;
      }
      createAttribute(): void {
        throw new RangeError('the device is lost');
      }
      destroyAttribute(): void {
        throw new TypeError('no buffer to destroy');
      }
      dispose(): void {}
    }
    const renderer = new (Renderer as unknown as new (b: object) => { init(): Promise<unknown>; dispose(): Promise<void>; _geometries: { updateForRender(ro: unknown): void } })(new Losing());
    await renderer.init();
    if (install) expect(installAttributeRelease(renderer)).toBe(true);
    const geometries = [0, 1].map(() => new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)));
    for (const geometry of geometries) expect(() => renderer._geometries.updateForRender({ geometry, material: {}, getAttributes: () => Object.values(geometry.attributes) })).toThrow('lost');
    const ended = await renderer.dispose().then(() => false, () => true);
    try {
      for (const geometry of geometries) geometry.dispose();
    } catch {
      return { renderer: ended, geometry: true };
    }
    return { renderer: ended, geometry: false };
  };

  it('is freed to its end, and hears of no geometry any more', async () => {
    expect(await thrown(true)).toEqual({ renderer: false, geometry: false });
    // Three alone stops half way (the failure it fixes, in the pinned release).
    expect(await thrown(false)).toEqual({ renderer: true, geometry: true });
  });
});
