import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { BATCH_KEY, createAutoBatcher, type BatchMembership } from './batching';
import { LOD_CULL_LEVEL_KEY } from './lod-switch';
import { hearObject, movesAreTold } from './object-news';
import { applyLodGroups } from './pieces';
import { movedAnything, RenderGraph } from './render-graph';
import { STATIC_KEY } from './static-merge';

const near = (a: THREE.Vector3, b: [number, number, number]): void => {
  expect(a.x).toBeCloseTo(b[0], 9);
  expect(a.y).toBeCloseTo(b[1], 9);
  expect(a.z).toBeCloseTo(b[2], 9);
};

/** A model file's shape: a root, an empty group with an offset, a mesh inside it. */
function fileTree(): { root: THREE.Group; mesh: THREE.Mesh } {
  const root = new THREE.Group();
  const inner = new THREE.Group();
  inner.position.set(0, 1, 0);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  mesh.position.set(1, 0, 0);
  inner.add(mesh);
  root.add(inner);
  return { root, mesh };
}

describe('RenderGraph', () => {
  it('lists only drawables in the scene, placed by the entity world matrix and the baked file offset', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    graph.addEntity('parent', null);
    graph.addEntity('child', 'parent');
    graph.addEntity('marker', 'parent');
    graph.world.setLocal('parent', [10, 0, 0], [0, 0, 0, 1], [2, 2, 2]);
    graph.world.setLocal('child', [0, 0, 5], [0, 0, 0, 1], [1, 1, 1]);
    const { root, mesh } = fileTree();
    graph.nodeFor('child')!.add(root);
    graph.update();
    // The scene holds the mesh alone: no entity, holder or file group.
    expect(scene.children).toEqual([mesh]);
    expect(mesh.parent?.parent).toBe(root);
    expect(graph.node('marker')).toBeUndefined();
    expect(graph.counts()).toMatchObject({ objects: 1, drawables: 1, containers: 0, entities: 1, listed: 1 });
    // parent (10,0,0)·2 ∘ child (0,0,5) ∘ inner (0,1,0) ∘ mesh (1,0,0)
    near(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), [12, 2, 10]);
    // Moving the parent moves the drawable at the next update.
    graph.world.setLocal('parent', [0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
    graph.update();
    near(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), [1, 1, 5]);
    // A three update of the scene keeps the written matrix.
    scene.updateMatrixWorld(true);
    near(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), [1, 1, 5]);
  });

  it('hides an entity with its children, and gives a removed subtree back as it was', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    graph.addEntity('a', null);
    graph.addEntity('b', 'a');
    const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    graph.nodeFor('b')!.add(box);
    graph.update();
    const hidden = graph.setHidden(new Set(['a']));
    expect(hidden.has('b')).toBe(true);
    expect(scene.children).toEqual([]);
    graph.setHidden(new Set());
    expect(scene.children).toEqual([box]);
    expect(box.visible).toBe(true);
    box.removeFromParent();
    expect(scene.children).toEqual([]);
    expect(box.matrixAutoUpdate).toBe(true);
    expect(box.matrixWorldAutoUpdate).toBe(true);
  });

  it('hides what is any depth below a hidden entity, also what comes to it later, and shows it with it again', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    const box = (id: string): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      graph.nodeFor(id)!.add(m);
      return m;
    };
    graph.addEntity('house', null);
    graph.addEntity('floor', 'house');
    graph.addEntity('chair', 'floor');
    const own = new Set(['house']);
    expect([...graph.setHidden(own)].sort()).toEqual(['chair', 'floor', 'house']);
    const chair = box('chair');
    expect(scene.children).toEqual([]);
    // One that comes under it is hidden by the next look, made again or new.
    graph.removeEntity('chair');
    graph.addEntity('chair', 'floor');
    graph.addEntity('table', 'floor');
    const [again, table] = [box('chair'), box('table')];
    graph.setHidden(own);
    expect(scene.children).toEqual([]);
    graph.setHidden(new Set());
    expect(new Set(scene.children)).toEqual(new Set([again, table]));
    expect(scene.children).not.toContain(chair);
  });

  it('counts on an object\'s node what came or went below it, at any depth, and nothing on another\'s', () => {
    const graph = new RenderGraph(new THREE.Scene(), () => false);
    graph.addEntity('a', null);
    graph.addEntity('b', 'a');
    const [a, b] = [graph.nodeFor('a')!, graph.nodeFor('b')!];
    const { root, mesh } = fileTree();
    const inner = mesh.parent!;
    b.add(root);
    graph.update();
    /** Whether `change` counts on the node of each. */
    const counts = (change: () => void): [boolean, boolean] => {
      const before = [a.changes, b.changes];
      change();
      return [a.changes !== before[0], b.changes !== before[1]];
    };
    const held = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    expect(counts(() => inner.add(held))).toEqual([false, true]);
    expect(counts(() => held.removeFromParent())).toEqual([false, true]);
    expect(counts(() => a.add(held))).toEqual([true, false]);
    // What only moves, and what goes with an object above it, changes nothing of what each draws.
    expect(counts(() => {
      graph.world.setLocal('a', [1, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      graph.update();
    })).toEqual([false, false]);
    expect(counts(() => root.removeFromParent())).toEqual([false, true]);
  });

  it('names the nodes below an entity as they are now, looked up once while nothing comes or goes', () => {
    const graph = new RenderGraph(new THREE.Scene(), () => false);
    for (const [id, parent] of [['a', null], ['b', 'a'], ['c', 'b'], ['d', null]] as const) graph.addEntity(id, parent);
    const names = (id = 'a'): string[] => graph.subtreeNodes(id).map((n) => n.entityId);
    expect(names()).toEqual([]);
    for (const id of ['a', 'c', 'd']) graph.nodeFor(id);
    expect([names(), names('b'), names('d')]).toEqual([['a', 'c'], ['c'], ['d']]);
    const known = graph.subtreeNodes('a');
    graph.world.setLocal('a', [1, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
    graph.update();
    expect(graph.nodeFor('c')).toBe(known[1]);
    expect(graph.subtreeNodes('a')).toBe(known);
    graph.nodeFor('b');
    expect(names()).toEqual(['a', 'b', 'c']);
    graph.addEntity('d', 'c');
    expect(names()).toEqual(['a', 'b', 'c', 'd']);
    graph.removeEntity('b');
    expect([names(), names('b')]).toEqual([['a'], []]);
    graph.addEntity('b', 'a');
    expect(names()).toEqual(['a', 'c', 'd']);
  });

  it('tells everyone who hears of moves where an object is placed, each until that one is done', () => {
    const graph = new RenderGraph(new THREE.Scene(), () => false);
    graph.addEntity('a', null);
    graph.nodeFor('a')!.add(fileTree().root);
    const heard: string[] = [];
    const done = graph.onEntityMoved('after', (id) => heard.push(`first ${id}`));
    graph.onEntityMoved('after', (id) => heard.push(`second ${id}`));
    graph.onEntityMoved('before', (id) => heard.push(`before ${id}`));
    const moved = (x: number): string[] => {
      heard.length = 0;
      graph.world.setLocal('a', [x, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      graph.update();
      return [...heard];
    };
    moved(1);
    expect(moved(2)).toEqual(['before a', 'first a', 'second a']);
    done();
    // (Said twice, it ends nobody else's.)
    done();
    expect(moved(3)).toEqual(['before a', 'second a']);
  });

  it('keeps an animated hierarchy outside the scene and poses it after the animation step', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, (id) => id === 'walker');
    graph.addEntity('walker', null);
    graph.world.setLocal('walker', [0, 0, 3], [0, 0, 0, 1], [1, 1, 1]);
    const { root, mesh } = fileTree();
    graph.nodeFor('walker')!.add(root);
    graph.update();
    // The mixer moves a node inside the file.
    mesh.position.set(0, 0, 1);
    graph.poseAnimated();
    scene.updateMatrixWorld();
    expect(scene.children).toEqual([mesh]);
    near(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), [0, 1, 4]);
  });
});

describe('RenderGraph: who keeps something of what it places', () => {
  /** Keeps something of every object, a new one each time it is asked: who was told is noted in `heard` ("by name": it was looked for). */
  const keeper = (name: string, heard: string[]): BatchMembership => {
    let asked = 0;
    return {
      listed: () => undefined,
      unlisted: () => undefined,
      dropped: () => undefined,
      moved: (o) => void heard.push(`${name}: ${o.name} by name`),
      hears: (o, into) => {
        asked += 1;
        const kept = `${name}: ${o.name} ${asked}`;
        into.push({ moved: () => void heard.push(kept) });
      },
    };
  };
  const crate = (name: string): THREE.Mesh => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    m.name = name;
    return m;
  };

  it('is told directly at each placing while the object is in the scene, and is asked for anew once it was out of it or somebody else is told', () => {
    const graph = new RenderGraph(new THREE.Scene(), () => false);
    const heard: string[] = [];
    graph.setMembership(keeper('a', heard));
    graph.addEntity('crate', null);
    graph.nodeFor('crate')!.add(crate('crate'));
    let x = 0;
    const place = (): string[] => {
      heard.length = 0;
      x += 1;
      graph.world.setLocal('crate', [x, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      graph.update();
      return [...heard];
    };
    expect([place(), place()]).toEqual([['a: crate 1'], ['a: crate 1']]);
    graph.setHidden(new Set(['crate']));
    expect(place()).toEqual([]);
    graph.setHidden(new Set());
    expect([place(), place()]).toEqual([['a: crate 2'], ['a: crate 2']]);
    graph.setMembership(keeper('b', heard));
    expect([place(), place()]).toEqual([['b: crate 1'], ['b: crate 1']]);
    // One that hands nothing out is told by name.
    const { hears: _, ...plain } = keeper('c', heard);
    graph.setMembership(plain);
    expect(place()).toEqual(['c: crate by name']);
    graph.setMembership(null);
    expect(place()).toEqual([]);
  });

  it('is told of what is posed, each time it is', () => {
    const graph = new RenderGraph(new THREE.Scene(), () => true);
    const heard: string[] = [];
    graph.setMembership(keeper('a', heard));
    graph.addEntity('walker', null);
    graph.nodeFor('walker')!.add(crate('head'), crate('hat'));
    graph.update();
    expect(heard).toEqual([]);
    graph.poseAnimated();
    graph.poseAnimated();
    expect(heard).toEqual(['a: head 1', 'a: hat 2', 'a: head 1', 'a: hat 2']);
  });

  it('says of what it places that its moves are told, for as long as it does, and of what places itself that they are not', () => {
    const graph = new RenderGraph(new THREE.Scene(), () => false);
    graph.addEntity('crate', null);
    const [placed, loose] = [crate('placed'), crate('loose')];
    graph.nodeFor('crate')!.add(placed);
    graph.listStatic(loose);
    expect([placed, loose].map(movesAreTold)).toEqual([true, false]);
    placed.removeFromParent();
    expect(movesAreTold(placed)).toBe(false);
  });

  it('hears that an object comes back into the scene, which may have moved while it was out of it', () => {
    const graph = new RenderGraph(new THREE.Scene(), () => false);
    graph.addEntity('crate', null);
    const mesh = crate('crate');
    graph.nodeFor('crate')!.add(mesh);
    graph.update();
    let told = 0;
    hearObject(mesh, { stirred: () => void (told += 1), recounted: () => undefined, shifted: () => undefined });
    const place = (x: number): number => {
      graph.world.setLocal('crate', [x, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      graph.update();
      return told;
    };
    expect(place(1)).toBe(1);
    graph.setHidden(new Set(['crate']));
    expect(place(2)).toBe(1);
    graph.setHidden(new Set());
    expect(told).toBe(2);
  });
});

describe('RenderGraph: a flat list that keeps what the hierarchy meant', () => {
  it('a node hidden in the file (visible = false) keeps the meshes below it out of the scene', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    graph.addEntity('prop', null);
    const { root, mesh } = fileTree();
    mesh.parent!.visible = false;
    const shown = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    root.add(shown);
    graph.nodeFor('prop')!.add(root);
    graph.update();
    expect(scene.children).toEqual([shown]);
    // And as an animated hierarchy.
    const g2 = new RenderGraph(new THREE.Scene(), () => true);
    g2.addEntity('walker', null);
    const t = fileTree();
    t.mesh.parent!.visible = false;
    g2.nodeFor('walker')!.add(t.root);
    expect(g2.counts().listed).toBe(0);
  });

  it('a mesh added later deeper into a shown model is drawn, and leaves with what it was added to', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    graph.addEntity('prop', null);
    graph.world.setLocal('prop', [5, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
    const { root, mesh } = fileTree();
    graph.nodeFor('prop')!.add(root);
    graph.update();
    expect(scene.children).toEqual([mesh]);
    // A late attachment inside the file's group (a socketed prop, a part loaded on demand).
    const late = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    late.position.set(0, 0, 2);
    const holder = new THREE.Group();
    holder.add(late);
    mesh.parent!.add(holder);
    expect(scene.children).toContain(late);
    // Placed by the entity and the file's offsets: prop (5,0,0) ∘ inner (0,1,0) ∘ late (0,0,2).
    near(new THREE.Vector3().setFromMatrixPosition(late.matrixWorld), [5, 1, 2]);
    // Removed again: out of the scene; the rest stays.
    holder.removeFromParent();
    expect(scene.children).toEqual([mesh]);
    // A mesh of the original file removed from its group leaves too.
    mesh.removeFromParent();
    expect(scene.children).toEqual([]);
  });

  it('an entity whose animator starts after it was shown is posed from then on (its offsets are not baked)', () => {
    const scene = new THREE.Scene();
    let animated = false;
    const graph = new RenderGraph(scene, () => animated);
    graph.addEntity('door', null);
    graph.world.setLocal('door', [0, 0, 3], [0, 0, 0, 1], [1, 1, 1]);
    const { root, mesh } = fileTree();
    graph.nodeFor('door')!.add(root);
    graph.update();
    // Its animator's poses arrive: the mixer moves a node inside the file.
    animated = true;
    graph.ensureAnimated('door');
    mesh.position.set(0, 0, 1);
    graph.poseAnimated();
    expect(scene.children).toEqual([mesh]);
    near(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), [0, 1, 4]);
  });
});

describe('RenderGraph: only what moved, one LOD level, flat model files', () => {
  it('writes no matrix while nothing moves, and only the moved entity and its children when one does', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    for (const [id, parent] of [['a', null], ['a1', 'a'], ['b', null]] as const) {
      graph.addEntity(id, parent);
      graph.nodeFor(id)!.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    }
    graph.update();
    for (let f = 0; f < 3; f += 1) {
      for (const id of ['a', 'a1', 'b']) graph.world.setLocal(id, [0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      graph.update();
      expect(graph.counts().matrixWrites).toEqual({ entities: 0, drawables: 0, posed: 0 });
      expect(movedAnything(graph.writes)).toBe(false);
    }
    const total = graph.counts().matrixWritesTotal;
    graph.world.setLocal('a', [0, 2, 0], [0, 0, 0, 1], [1, 1, 1]);
    graph.update();
    expect(graph.counts().matrixWrites).toEqual({ entities: 2, drawables: 2, posed: 0 });
    expect(movedAnything(graph.writes)).toBe(true);
    expect(graph.counts().matrixWritesTotal).toBe(total + 4);
    near(new THREE.Vector3().setFromMatrixPosition((graph.node('a1')!.children[0] as THREE.Mesh).matrixWorld), [0, 2, 0]);
  });

  it('attaches only the level a LOD draws, switching where three would, and nothing else of it', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    graph.addEntity('tree', null);
    graph.world.setLocal('tree', [0, 0, -5], [0, 0, 0, 1], [1, 1, 1]);
    const holder = new THREE.Group();
    const lod = new THREE.LOD();
    lod.position.set(0, 0, -5);
    const near0 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const far = new THREE.Group();
    const far1 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const far2 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    far.add(far1, far2);
    lod.addLevel(near0, 0);
    lod.addLevel(far, 20);
    holder.add(lod);
    graph.nodeFor('tree')!.add(holder);
    graph.update();
    // The LOD sits at z = -10 in the world; the camera walks out along +z.
    const camera = new THREE.PerspectiveCamera();
    const at = (z: number): void => {
      camera.position.set(0, 0, z);
      graph.updateLods(camera);
    };
    at(0);
    expect(scene.children).toEqual([near0]);
    at(9.9);
    expect(scene.children).toEqual([near0]);
    at(10);
    expect(new Set(scene.children)).toEqual(new Set([far1, far2]));
    const c = graph.counts();
    expect(c).toMatchObject({ objects: 2, drawables: 2, lods: 0, containers: 0, lodSwitches: 1, listed: 2, unattached: 1 });
    at(0);
    expect(scene.children).toEqual([near0]);
    // The level's world matrix was written while it was not attached.
    near(new THREE.Vector3().setFromMatrixPosition(far1.matrixWorld), [0, 0, -10]);
    holder.removeFromParent();
    expect(scene.children).toEqual([]);
    expect(graph.counts().lodSwitches).toBe(0);
  });

  it('a model whose LOD nodes sit under a scaled unit node switches where the same model unscaled does, moved out by the object scale only', () => {
    /** The model as a file holds it: `unit` scales `size`-metre LOD nodes to the same 1 m box either way. */
    const model = (unit: number): THREE.Group => {
      const root = new THREE.Group();
      const holder = new THREE.Group();
      holder.scale.setScalar(unit);
      for (const n of [0, 1]) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(1 / unit, 1 / unit, 1 / unit), new THREE.MeshBasicMaterial());
        m.name = `Box_LOD${n}`;
        holder.add(m);
      }
      root.add(holder);
      expect(applyLodGroups(root)).toBe(1);
      return root;
    };
    /** Where level 1 takes over for a model placed at `objectScale`, found by walking the camera out. */
    const switchAt = (unit: number, objectScale: number): { at: number; levelDistance: number } => {
      const scene = new THREE.Scene();
      const graph = new RenderGraph(scene, () => false);
      graph.addEntity('m', null);
      graph.world.setLocal('m', [0, 0, 0], [0, 0, 0, 1], [objectScale, objectScale, objectScale]);
      const root = model(unit);
      let lod: THREE.LOD | null = null;
      root.traverse((o) => {
        if ((o as THREE.LOD).isLOD === true) lod = o as THREE.LOD;
      });
      graph.nodeFor('m')!.add(root);
      graph.update();
      const camera = new THREE.PerspectiveCamera();
      const lod0 = lod!.levels[0]!.object;
      for (let z = 0.5; z < 1000; z += 0.25) {
        camera.position.set(0, 0, z);
        graph.updateLods(camera);
        if (!scene.children.includes(lod0 as THREE.Mesh)) return { at: z, levelDistance: lod!.levels[1]!.distance };
      }
      return { at: Number.NaN, levelDistance: lod!.levels[1]!.distance };
    };
    const flat = switchAt(1, 1);
    const unitScaled = switchAt(0.01, 1);
    expect(flat.at).toBeGreaterThan(1);
    // The 0.01 unit node is not counted a second time: the same switch point.
    expect(unitScaled.at).toBe(flat.at);
    expect(unitScaled.levelDistance).toBeCloseTo(flat.levelDistance, 6);
    // The object's scale moves it out (twice the size: twice as far), as an instance-set copy's level distance × its scale.
    const doubled = switchAt(0.01, 2);
    expect(doubled.at).toBeGreaterThanOrEqual(2 * unitScaled.levelDistance);
    expect(doubled.at).toBeLessThan(2 * unitScaled.levelDistance + 0.25 + 1e-9);
  });

  it.each([1, 3])('picks the levels it would pick by looking at every LOD each frame, over a walk with stops, jumps, moving and posed objects (seen from %i eyes)', (views) => {
    let seed = 5;
    const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const build = (): { graph: RenderGraph; drawn: () => string[] } => {
      const scene = new THREE.Scene();
      const graph = new RenderGraph(scene, () => false);
      return { graph, drawn: () => scene.children.map((c) => c.name).sort() };
    };
    const a = build();
    const every = build();
    const both = [a, every];
    const add = (id: string, at: [number, number, number], first: number): void => {
      for (const { graph } of both) {
        const lod = new THREE.LOD();
        for (let l = 0; l < 3; l += 1) {
          const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
          m.name = `${id}:${l}`;
          lod.addLevel(m, l * first, 0.05);
        }
        graph.addEntity(id, null);
        graph.world.setLocal(id, at, [0, 0, 0, 1], [1, 1, 1]);
        graph.nodeFor(id)!.add(lod);
      }
    };
    for (let i = 0; i < 60; i += 1) add(`o${i}`, [rnd() * 80 - 40, 0, rnd() * 80 - 40], 4 + rnd() * 20);
    const camera = new THREE.PerspectiveCamera();
    // The others go their own ways: one walks and looks through a scope now and then, one stands elsewhere and is not always there.
    const others = [new THREE.PerspectiveCamera(), new THREE.PerspectiveCamera()] as const;
    let heading = 0;
    for (let f = 0; f < 600; f += 1) {
      if (f % 97 === 96) camera.position.set(rnd() * 60 - 30, 0, rnd() * 60 - 30);
      else if (f % 50 < 40) {
        heading += rnd() - 0.5;
        camera.position.x += Math.cos(heading) * 0.12;
        camera.position.z += Math.sin(heading) * 0.12;
      } else if (f % 100 >= 50) {
        // It breathes where it stands.
        camera.position.x += Math.cos(f) * 0.03;
      }
      others[0].position.set(20 * Math.cos(f / 90), 0, 20 * Math.sin(f / 70));
      others[0].zoom = f % 200 > 150 ? 3 : 1;
      if (f % 150 === 149) others[1].position.set(rnd() * 60 - 30, 0, rnd() * 60 - 30);
      const cameras = views === 1 ? camera : [camera, others[0], ...(f % 130 < 80 ? [others[1]] : [])];
      if (f % 41 === 40) for (const { graph } of both) graph.world.setLocal('o3', [camera.position.x + (f % 30), 0, camera.position.z], [0, 0, 0, 1], [1, 1, 1]);
      if (f === 300) add('late', [camera.position.x, 0, camera.position.z + 6], 6);
      (every.graph as unknown as { lodPick: { dirty: boolean } }).lodPick.dirty = true;
      const sway = [rnd() - 0.5, rnd() - 0.5, rnd() * 6] as const;
      for (const { graph } of both) {
        graph.update();
        // Two posed by an animation: one sways where it stands, one roams with the camera and changes size.
        for (const sw of (graph as unknown as { switches: Set<{ lod: THREE.LOD; entityId: string }> }).switches) {
          if (sw.entityId !== 'o5' && sw.entityId !== 'o6') continue;
          const roams = sw.entityId === 'o6';
          const at = roams ? new THREE.Vector3(camera.position.x + (f % 60) * 0.7, 0, camera.position.z) : new THREE.Vector3(sway[0] * 0.1, 0, sway[1] * 0.1);
          sw.lod.matrixWorld.compose(at, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), sway[2]), new THREE.Vector3().setScalar(roams && f % 120 > 60 ? 2 : 1));
          (graph as unknown as { movedSwitches: Set<unknown> }).movedSwitches.add(sw);
        }
        graph.updateLods(cameras);
      }
      expect(a.drawn(), `frame ${f}`).toEqual(every.drawn());
    }
  });

  it('while the camera sways where it stands and one object goes about, only that one is looked at, and what is about to switch', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    let looks = 0;
    const add = (id: string, z: number): void => {
      const lod = new THREE.LOD();
      for (let l = 0; l < 3; l += 1) lod.addLevel(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()), l * 20);
      graph.addEntity(id, null);
      graph.world.setLocal(id, [0, 0, z], [0, 0, 0, 1], [1, 1, 1]);
      graph.nodeFor(id)!.add(lod);
      graph.update();
      const { matrixWorld } = lod;
      Object.defineProperty(lod, 'matrixWorld', { get: () => ((looks += 1), matrixWorld) });
    };
    // Half a metre apart along the way it looks: one stands where it switches, its neighbours half a metre off it.
    for (let i = 0; i < 40; i += 1) add(`o${i}`, -10 - i / 2);
    const camera = new THREE.PerspectiveCamera();
    const frame = (f: number, id: string | null): number => {
      if (id !== null) graph.world.setLocal(id, [f / 100, 0, -10], [0, 0, 0, 1], [1, 1, 1]);
      graph.update();
      looks = 0;
      camera.position.set(1.5 + 0.02 * Math.sin(f), 0.02 * Math.cos(f / 7), 0.02 * Math.cos(f));
      graph.updateLods(camera);
      return looks;
    };
    const one = frame(0, null) / 40;
    expect(one).toBeGreaterThanOrEqual(1);
    // (It sways a dozen metres in all.)
    const each = Array.from({ length: 600 }, (_, f) => frame(f + 1, 'o5'));
    expect(Math.max(...each)).toBeLessThanOrEqual(2 * one);
    // Something new here is looked at, and nothing else for it.
    add('late', -12);
    expect(frame(700, null)).toBeLessThanOrEqual(2 * one);
    expect(graph.counts().lodSwitches).toBe(41);
    expect(scene.children).toHaveLength(41);
  });

  it('gives an object the level of the picture that shows it largest, and none only where no picture shows it', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    const lod = new THREE.LOD();
    ['near', 'mid', 'gone'].forEach((name, l) => lod.addLevel(Object.assign(name === 'gone' ? new THREE.Group() : new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()), { name, userData: name === 'gone' ? { [LOD_CULL_LEVEL_KEY]: true } : {} }), [0, 10, 100][l]!));
    graph.addEntity('tree', null);
    graph.nodeFor('tree')!.add(lod);
    graph.update();
    const eye = (z: number, zoom = 1): THREE.PerspectiveCamera => {
      const camera = Object.assign(new THREE.PerspectiveCamera(), { zoom });
      camera.position.z = z;
      return camera;
    };
    const seen = (...cameras: THREE.PerspectiveCamera[]): string => {
      graph.updateLods(cameras);
      return scene.children.map((o) => o.name).join(' ');
    };
    expect([seen(eye(500)), seen(eye(500), eye(5)), seen(eye(5), eye(500)), seen(eye(500), eye(50)), seen(eye(500), eye(600))]).toEqual(['', 'near', 'near', 'mid', '']);
    // Through a scope of ten, 500 m are 50.
    expect(seen(eye(600), eye(500, 10))).toBe('mid');
    expect([graph.endsBefore('tree', [eye(600), eye(500, 10)], 0), graph.endsBefore('tree', [eye(600), eye(500)], 0), graph.endsBefore('tree', [eye(600), eye(500)], 450)]).toEqual([false, true, false]);
  });

  it("moves a static mesh's child nodes beside it (their offset baked) and puts them back when the model leaves", () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    graph.addEntity('house', null);
    graph.world.setLocal('house', [10, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
    const root = new THREE.Group();
    const walls = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    walls.position.set(0, 1, 0);
    walls.scale.set(2, 2, 2);
    const door = new THREE.Group();
    door.position.set(0, 0, 1);
    const knob = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    knob.position.set(0.5, 0, 0);
    door.add(knob);
    const empty = new THREE.Object3D();
    walls.add(door, empty);
    root.add(walls);
    graph.nodeFor('house')!.add(root);
    graph.update();
    // Only the two meshes, each without children, are in the scene.
    expect(new Set(scene.children)).toEqual(new Set([walls, knob]));
    expect(walls.children.length).toBe(0);
    expect(graph.counts()).toMatchObject({ objects: 2, containers: 0 });
    // house (10,0,0) ∘ walls (0,1,0)·2 ∘ door (0,0,1) ∘ knob (0.5,0,0)
    near(new THREE.Vector3().setFromMatrixPosition(knob.matrixWorld), [11, 1, 2]);
    root.removeFromParent();
    expect(walls.children.length).toBe(2);
    expect(walls.children[0]).toBe(door);
    expect(walls.children[1]).toBe(empty);
    expect(door.matrixAutoUpdate).toBe(true);
    door.updateMatrix();
    near(new THREE.Vector3().setFromMatrixPosition(door.matrix), [0, 0, 1]);
  });
});

describe('RenderGraph and the batcher: regroup only on a change', () => {
  it('an idle frame regroups and copies nothing; a move, a hide and a LOD switch touch only that member', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    const batcher = createAutoBatcher(scene);
    graph.setMembership(batcher);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 10);
    const nearGeo = new THREE.BoxGeometry();
    const farGeo = new THREE.BoxGeometry(0.9, 0.9, 0.9);
    const mat = new THREE.MeshBasicMaterial();
    const other = new THREE.MeshBasicMaterial();
    const levels: THREE.Mesh[][] = [];
    for (let i = 0; i < 5; i += 1) {
      // A tree with two levels, and a plain box of another material beside it.
      graph.addEntity(`tree${i}`, null);
      graph.world.setLocal(`tree${i}`, [i * 2, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      const lod = new THREE.LOD();
      const a = new THREE.Mesh(nearGeo, mat);
      const f = new THREE.Mesh(farGeo, mat);
      a.userData[BATCH_KEY] = true;
      f.userData[BATCH_KEY] = true;
      lod.addLevel(a, 0);
      lod.addLevel(f, 30);
      graph.nodeFor(`tree${i}`)!.add(lod);
      levels.push([a, f]);
      graph.addEntity(`box${i}`, null);
      graph.world.setLocal(`box${i}`, [i * 2, 3, 0], [0, 0, 0, 1], [1, 1, 1]);
      const box = new THREE.Mesh(nearGeo, other);
      box.userData[BATCH_KEY] = true;
      graph.nodeFor(`box${i}`)!.add(box);
    }
    const frame = (): [number, number] => {
      graph.update();
      graph.updateLods(camera);
      batcher.update(camera);
      const d = batcher.diagnostics();
      return [d.regroups, d.matrixCopies];
    };
    frame();
    expect(batcher.diagnostics()).toMatchObject({ groups: 2, batched: 10 });
    // Idle: nothing.
    expect(frame()).toEqual([0, 0]);
    expect(frame()).toEqual([0, 0]);
    // One tree moves: its matrix only.
    graph.world.setLocal('tree1', [2, 1, 0], [0, 0, 0, 1], [1, 1, 1]);
    expect(frame()).toEqual([0, 1]);
    expect(frame()).toEqual([0, 0]);
    // One box hidden: its group regroups (the last box takes its slot), the trees' does not.
    graph.setHidden(new Set(['box2']));
    expect(frame()).toEqual([1, 1]);
    expect(batcher.diagnostics()).toMatchObject({ groups: 2, batched: 9 });
    // One tree goes far: its far level is attached, its near level leaves (two groups: near and far), nothing else.
    graph.world.setLocal('tree3', [6, 0, -100], [0, 0, 0, 1], [1, 1, 1]);
    const [regroups, copies] = frame();
    expect(regroups).toBe(2);
    expect(copies).toBeLessThanOrEqual(2);
    expect(levels[3]![1]!.parent).not.toBeNull();
    expect(scene.children).toContain(levels[3]![1]!);
    expect(scene.children).not.toContain(levels[3]![0]!);
    expect(batcher.diagnostics()).toMatchObject({ groups: 2, batched: 8, single: 1 });
    expect(frame()).toEqual([0, 0]);
  });
});

describe('RenderGraph and static batching', () => {
  it('says which of the parked are in no list of batches, whatever draws them from one frame to the next', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    const thing = (id: string): THREE.Mesh => {
      graph.addEntity(id, null);
      const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      graph.nodeFor(id)!.add(m);
      return m;
    };
    const [a, b, c] = [thing('a'), thing('b'), thing('c')];
    graph.update();
    graph.park(a, true, true);
    graph.park(b, true);
    expect([...graph.parkedObjects().all]).toEqual([a, b]);
    expect([...graph.parkedObjects().apart]).toEqual([b]);
    // One goes from a batch into a merged cell, the other the other way; none of them comes back between.
    graph.park(a, true, false);
    graph.park(b, true, true);
    expect([...graph.parkedObjects().apart]).toEqual([a]);
    expect(scene.children).not.toContain(a);
    // (One that is no longer in the scene's children for another reason is not parked by that.)
    graph.nodeFor('c')!.remove(c);
    graph.update();
    graph.park(c, true);
    expect(graph.parkedObjects().all.has(c)).toBe(false);
    expect(graph.parkedObjects().apart.has(c)).toBe(false);
    graph.park(a, false);
    expect([...graph.parkedObjects().apart]).toEqual([]);
    expect(scene.children).toContain(a);
    expect(graph.parkedObjects().all.has(b)).toBe(true);
  });

  it('merges static placements per material with every LOD level; members drawn through batches leave the scene but stay pickable', () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    const batcher = createAutoBatcher(scene, { park: (o, on) => graph.park(o, on) });
    graph.setMembership(batcher);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 10);
    const mat = new THREE.MeshBasicMaterial();
    const nears: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i += 1) {
      // Distinct models (no instancing partner) sharing one material, two levels each.
      graph.addEntity(`prop${i}`, null);
      graph.world.setLocal(`prop${i}`, [i * 2, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      const lod = new THREE.LOD();
      const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1 + i * 0.1, 1), mat);
      const f = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9 + i * 0.1, 0.9), mat);
      for (const m of [a, f]) {
        m.userData[BATCH_KEY] = true;
        m.userData[STATIC_KEY] = 'scene-main';
      }
      lod.addLevel(a, 0);
      lod.addLevel(f, 30);
      graph.nodeFor(`prop${i}`)!.add(lod);
      nears.push(a);
    }
    const frame = (): void => {
      graph.update();
      graph.updateLods(camera);
      batcher.update(camera);
    };
    frame();
    const merged = scene.children.filter((o) => o.name.startsWith('tl-merged:')) as THREE.Mesh[];
    expect(merged.length).toBe(1);
    // Both levels of all three copied; the near ones drawn.
    expect(batcher.diagnostics().merging).toMatchObject({ cells: 1, merged: 3, slots: 6 });
    expect(merged[0]!.geometry.drawRange.count).toBe(3 * 36);
    // The members are out of the scene's children, and still what a ray picks.
    for (const a of nears) expect(scene.children).not.toContain(a);
    const picks = graph.pickables();
    for (const a of nears) expect(picks).toContain(a);
    // A hidden prop leaves the draw (and comes back into nothing: it is not drawn at all).
    graph.setHidden(new Set(['prop1']));
    frame();
    expect(merged[0]!.geometry.drawRange.count).toBe(2 * 36);
    expect(graph.pickables()).not.toContain(nears[1]);
    // The camera backs off: every prop draws its far level, from the same copy (the index only, no build).
    const builds = batcher.diagnostics().merging!.buildsTotal;
    camera.position.set(0, 0, 200);
    frame();
    expect(batcher.diagnostics().merging).toMatchObject({ buildsTotal: builds, merged: 2 });
    expect(merged[0]!.geometry.drawRange.count).toBe(2 * 36);
    // One that moves leaves the merged draw (drawn on its own until it stays put).
    graph.world.setLocal('prop2', [4, 0, 1], [0, 0, 0, 1], [1, 1, 1]);
    frame();
    expect(merged[0]!.geometry.drawRange.count).toBe(36);
    expect(scene.children.filter((o) => (o as THREE.Mesh).isMesh === true && !o.name.startsWith('tl-merged:')).length).toBe(1);
    // Gone for good: the copies go.
    graph.removeEntity('prop0');
    graph.removeEntity('prop1');
    graph.removeEntity('prop2');
    frame();
    expect(scene.children).toEqual([]);
    expect(batcher.diagnostics().merging!.slots).toBe(0);
  });
});
