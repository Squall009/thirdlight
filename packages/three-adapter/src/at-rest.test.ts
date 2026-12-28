/**
 * Placed models no one marked static: which count as static, drawn together through the real render graph and
 * batcher, and what becomes of one that is moved after all (the static shadows are told of the place it leaves, once).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { AtRest } from './at-rest';
import { createAutoBatcher, markBatchable } from './batching';
import { RenderGraph } from './render-graph';
import { markStatic, MERGE_QUIET_MS, staticScopeOf } from './static-merge';

type Doc = { id: string; parentId?: string | null; static?: boolean; keepLoaded?: boolean; components: Record<string, unknown> };
const model = { asset: { assetId: 'crate' } };

/** The rule alone, over documents by id. */
function rule(docs: readonly Doc[]): (id: string) => string | undefined {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const rest = new AtRest({ docOf: (id) => byId.get(id), node: () => undefined, leaves: () => undefined, stirred: () => undefined });
  for (const d of docs) rest.realized(d, 'town');
  return (id) => rest.scopeFor(id);
}

describe('placed models at rest', () => {
  it('count as static in their scene when nothing on them or above them moves them or may', () => {
    const scopeOf = rule([
      { id: 'yard', components: { transform: {}, folder: {} } },
      { id: 'crate', parentId: 'yard', components: { transform: {}, model, collider: {}, materials: {}, light: {} } },
      { id: 'lift', components: { transform: {}, mover: {} } },
      { id: 'cage', parentId: 'lift', components: { transform: {} } },
      { id: 'barrel', parentId: 'cage', components: { transform: {}, model } },
      { id: 'door', components: { transform: {}, model, behavior: {} } },
      { id: 'handle', parentId: 'door', components: { transform: {}, model } },
      { id: 'flag', components: { transform: {}, model, modelAnimation: {} } },
      { id: 'gadget', components: { transform: {}, model, jetpack: {} } },
      { id: 'radio', keepLoaded: true, components: { transform: {}, model } },
      { id: 'lost', parentId: 'elsewhere', components: { transform: {}, model } },
      { id: 'wall', static: true, components: { transform: {}, model } },
      { id: 'lamp', components: { transform: {}, light: {} } },
    ]);
    expect(scopeOf('crate')).toBe('town');
    // On a lift, with a script or below one, animated, a kind nobody knows, kept from scene to scene, no parent here;
    // the author's mark has its own way, and what is no model is not drawn.
    for (const id of ['barrel', 'door', 'handle', 'flag', 'gadget', 'radio', 'lost', 'wall', 'lamp', 'nobody']) expect(scopeOf(id), id).toBeUndefined();
  });

  it('do not when they were spawned (they belong to no scene that would unload them)', () => {
    const doc: Doc = { id: 'crate', components: { transform: {}, model } };
    const rest = new AtRest({ docOf: () => doc, node: () => undefined, leaves: () => undefined, stirred: () => undefined });
    rest.realized(doc, null);
    expect(rest.scopeFor('crate')).toBeUndefined();
  });

  it('are drawn together; one that is moved after all leaves for good, and the static shadows hear where it stood', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const docs = new Map<string, Doc>();
    const graph = new RenderGraph(scene, () => false);
    let now = 0;
    /** Where the static shadows were told of a change (null: anywhere). */
    const told: (readonly number[] | null)[] = [];
    const report = (where: THREE.Object3D | null): void => void told.push(where === null ? null : new THREE.Vector3().setFromMatrixPosition(where.matrixWorld).toArray());
    graph.onStaticChange(report);
    const batcher = createAutoBatcher(scene, { now: () => now, park: (o, on) => graph.park(o, on), staticChanged: report });
    graph.setMembership(batcher);
    const stirred: string[] = [];
    const rest = new AtRest({
      docOf: (id) => docs.get(id),
      node: (id) => graph.node(id),
      leaves: report,
      stirred: (id, root) => {
        stirred.push(id);
        batcher.touch(root);
      },
    });
    graph.onEntityMoved('before', (id) => rest.moves(id));
    const material = new THREE.MeshStandardMaterial();
    const place = (id: string, x: number): void => void graph.world.setLocal(id, [x, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
    const arrive = (id: string): THREE.Mesh => {
      // Each its own shape: none has a partner to be drawn instanced with.
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1 + docs.size, 1), material);
      mesh.castShadow = true;
      graph.nodeFor(id)!.add(mesh);
      markBatchable(mesh);
      const scope = rest.scopeFor(id);
      if (scope !== undefined) markStatic(mesh, scope);
      return mesh;
    };
    const frame = (): void => {
      now += 16;
      graph.update();
      batcher.update(camera);
    };
    const meshes = ['a', 'b', 'c'].map((id, i) => {
      docs.set(id, { id, components: { transform: {}, model } });
      graph.addEntity(id, null);
      rest.realized(docs.get(id)!, 'town');
      place(id, i * 2);
      return arrive(id);
    });
    // Their first placing is no move.
    frame();
    expect(rest.counts()).toEqual({ resting: 3, moved: 0 });
    expect(batcher.diagnostics().merging).toMatchObject({ cells: 1, merged: 3 });
    told.length = 0;

    place('c', 5);
    frame();
    expect(stirred).toEqual(['c']);
    // The place it left; nothing that would have the whole map drawn again.
    expect(told).toEqual([[4, 0, 0]]);
    expect(staticScopeOf(meshes[2]!)).toBeNull();
    expect(meshes[2]!.matrixWorld.elements[12]).toBe(5);
    expect(batcher.diagnostics().merging).toMatchObject({ cells: 1, merged: 2 });
    expect(batcher.drawOf(meshes[2]!)).toBeNull();
    expect(rest.counts()).toEqual({ resting: 2, moved: 1 });

    // It goes on: no one is told any more, and it does not come back once it rests.
    told.length = 0;
    place('c', 6);
    frame();
    now += MERGE_QUIET_MS;
    frame();
    frame();
    expect(told).toEqual([]);
    expect(stirred).toEqual(['c']);
    expect(batcher.diagnostics().merging).toMatchObject({ merged: 2 });
    // Another model for it counts as what moves too; the object gone, one of its name starts anew.
    expect(rest.scopeFor('c')).toBeUndefined();
    rest.released('c');
    rest.realized(docs.get('c')!, 'town');
    expect(rest.scopeFor('c')).toBe('town');
    batcher.dispose();
  });
});
