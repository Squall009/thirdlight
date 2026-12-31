/**
 * The objects held in the view, each frame: put before the very camera the
 * frame is drawn with, wherever between two steps that is and whatever they
 * hang under; their meshes marked for everything that would draw them by the
 * world's rules, and given back as they were. Browser-free.
 */
import type { HeldObject } from '@thirdlight/runtime';
import * as THREE from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';

import { BATCH_KEY, batchRefusal } from './batching';
import { HeldObjects } from './held-objects';
import { heldSightOf, toSeenPlace } from './held-sight';
import { LeftOutView } from './left-out-view';
import { programKeyOf } from './program-warmer';
import { objectDecalLayers } from './projected-decals';
import { RenderGraph } from './render-graph';
import { keepFromOcclusion, keptFromOcclusion, OFF_VIEW_LAYER } from './view-hidden';

const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 400);
const place = (x: number, y: number, z: number, q: readonly number[] = [0, 0, 0, 1], s: readonly number[] = [1, 1, 1]): number[] => [x, y, z, ...q, ...s];
/** A half turn about +Y and a quarter turn, as quaternions. */
const HALF = [0, 1, 0, 0];
const QUARTER = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
const held = (id: string, now: number[], more: Partial<HeldObject> = {}): HeldObject => ({ id, was: now, now, ...more });

function setup() {
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => false);
  const ids = new Set<string>();
  const regrouped: THREE.Object3D[] = [];
  let shadows = 0;
  const objects = new HeldObjects({ ids: () => ids, nodes: (id) => graph.subtreeNodes(id), world: graph.world, update: () => graph.update(), regroup: (o) => void regrouped.push(o), shadowsChanged: () => void (shadows += 1) });
  /** An object with a mesh that casts a shadow, standing somewhere under its parent. */
  const add = (id: string, parent: string | null = null, at: [number, number, number] = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1]): THREE.Mesh => {
    graph.addEntity(id, parent);
    graph.world.setLocal(id, at, rotation, scale);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    mesh.castShadow = true;
    mesh.userData[BATCH_KEY] = true;
    graph.nodeFor(id)!.add(mesh);
    graph.update();
    return mesh;
  };
  /** A frame begins, and these are held in its view. */
  const frame = (held: readonly HeldObject[] | undefined, between = 1): void => {
    objects.begin();
    objects.place(camera, held, between);
  };
  return { graph, ids, objects, add, frame, regrouped, shadows: () => shadows };
}

/** Where a mesh stands before the camera: right, up and ahead of it. */
const inView = (mesh: THREE.Object3D): number[] => {
  const p = new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
  return [p.x, p.y, -p.z];
};
const near = (a: readonly number[], b: readonly number[]): void => a.forEach((v, i) => expect(v, `[${i}]`).toBeCloseTo(b[i]!, 9));
const look = (x: number, y: number, z: number, yaw: number, pitch = 0): void => {
  camera.position.set(x, y, z);
  camera.rotation.set(pitch, yaw, 0, 'YXZ');
  camera.updateMatrixWorld();
};

describe('held objects are placed', () => {
  it('before the camera the frame is drawn with, whatever they hang under and wherever the simulation has them', () => {
    const s = setup();
    s.add('cart', null, [7, 0, -3], QUARTER, [2, 3, 2]);
    const tool = s.add('tool', 'cart', [1, 1, 1]);
    const tip = s.add('tip', 'tool', [0, 0, 0.3]);
    s.ids.add('tool');
    for (const [x, yaw, pitch] of [[5000.123, 0.4, 0.2], [5000.187, 0.33, 0.24]] as const) {
      look(x, 1.7, 40, yaw, pitch);
      s.frame([held('tool', place(0.2, -0.1, -0.5, HALF))], 0.37);
      near(inView(tool), [0.2, -0.1, 0.5]);
      // What is below it goes with it: 0.3 m in front of an object that faces ahead.
      near(inView(tip), [0.2, -0.1, 0.8]);
      expect(new THREE.Vector3().setFromMatrixScale(tool.matrixWorld).x).toBeCloseTo(1, 9);
    }
  });

  it('between their places at the last two steps, as far as the camera is between its own', () => {
    const s = setup();
    const tool = s.add('tool');
    s.ids.add('tool');
    look(3, 2, 1, 1);
    const moved = { id: 'tool', was: place(0, -0.2, -0.5), now: place(0.2, -0.1, -0.3, QUARTER, [3, 1, 1]) };
    s.frame([moved], 0.25);
    near(inView(tool), [0.05, -0.175, 0.45]);
    const turn = new THREE.Quaternion();
    const size = new THREE.Vector3();
    tool.matrixWorld.clone().premultiply(camera.matrixWorldInverse).decompose(new THREE.Vector3(), turn, size);
    expect(2 * Math.acos(turn.w)).toBeCloseTo(Math.PI / 8, 9);
    expect(size.x).toBeCloseTo(1.5, 9);
  });

  it('one below another held one by its own place, not carried twice', () => {
    const s = setup();
    const hands = s.add('hands');
    const watch = s.add('watch', 'hands', [9, 9, 9]);
    s.ids.add('hands').add('watch');
    look(0, 1.6, 0, 0.5);
    s.frame([held('hands', place(0, -0.3, -0.4, QUARTER)), held('watch', place(-0.2, -0.2, -0.3))]);
    near(inView(hands), [0, -0.3, 0.4]);
    near(inView(watch), [-0.2, -0.2, 0.3]);
  });

  it('and go where the simulation has them once they are let go of', () => {
    const s = setup();
    const tool = s.add('tool', null, [1, 2, 3]);
    look(0, 1.6, 0, 0);
    s.frame([held('tool', place(0, 0, -1))]);
    s.frame(undefined);
    // The same transform again, as the simulation gives it each frame.
    s.graph.world.setLocal('tool', [1, 2, 3], [0, 0, 0, 1], [1, 1, 1]);
    s.graph.update();
    near(new THREE.Vector3().setFromMatrixPosition(tool.matrixWorld).toArray(), [1, 2, 3]);
  });
});

describe('the meshes of held objects', () => {
  const asBefore = (m: THREE.Mesh): void => {
    expect(heldSightOf(m)).toBeUndefined();
    expect([m.frustumCulled, m.castShadow, keptFromOcclusion(m), batchRefusal(m)]).toEqual([true, true, false, null]);
    expect(objectDecalLayers(m)).not.toBe(0);
  };

  it('are drawn on their own, always, without a shadow or a decal, from their first frame on; and given back as they were', () => {
    const s = setup();
    const tool = s.add('tool');
    const other = s.add('other');
    const key = programKeyOf(tool);
    s.ids.add('tool');
    s.objects.mark(camera);
    const isHeld = (m: THREE.Mesh): void => {
      expect(heldSightOf(m)?.camera).toBe(camera);
      expect([m.frustumCulled, m.castShadow, keptFromOcclusion(m), batchRefusal(m)]).toEqual([false, false, true, 'held in the view']);
      expect(objectDecalLayers(m)).toBe(0);
    };
    isHeld(tool);
    asBefore(other);
    // Its program is another than the one the same mesh has in the world: both are built ahead.
    expect(programKeyOf(tool)).not.toBe(key);
    expect(s.regrouped).toEqual([tool]);
    expect(s.shadows()).toBe(1);
    // A level of detail comes in; a change of its flags would have it cast a shadow again.
    const later = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    later.userData[BATCH_KEY] = true;
    s.graph.node('tool')!.add(later);
    tool.castShadow = true;
    s.objects.mark(camera);
    isHeld(tool);
    isHeld(later);
    s.objects.mark(camera);
    expect(s.regrouped).toEqual([tool, later]);
    s.ids.delete('tool');
    s.objects.mark(camera);
    asBefore(tool);
    expect(later.castShadow).toBe(false);
    expect(heldSightOf(s.graph.node('tool')!)).toBeUndefined();
    // The Scene view holds nothing.
    s.ids.add('tool');
    s.objects.mark(camera);
    s.objects.mark(null);
    asBefore(tool);
  });

  it('are gone through again only once something came or went below them, and are right in every frame', () => {
    const s = setup();
    const tool = s.add('tool');
    const node = s.graph.node('tool')!;
    const walked = vi.spyOn(node, 'traverse');
    /** Whether `mark` went through the tool's parts. */
    const goesThrough = (): boolean => {
      walked.mockClear();
      s.objects.mark(camera);
      return walked.mock.calls.length > 0;
    };
    const isHeld = (m: THREE.Mesh): void => {
      expect(heldSightOf(m)).toBe(heldSightOf(node));
      expect([m.frustumCulled, m.castShadow, keptFromOcclusion(m)]).toEqual([false, false, true]);
    };
    const part = (): THREE.Mesh => Object.assign(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()), { castShadow: true });
    s.ids.add('tool');
    expect(goesThrough()).toBe(true);
    expect(goesThrough()).toBe(false);
    // Shown in the view or not.
    look(0, 1.6, 0, 0);
    s.frame([held('tool', place(0, 0, -1))]);
    expect(goesThrough()).toBe(false);
    // Elsewhere things come and go.
    s.add('other');
    expect(goesThrough()).toBe(false);
    s.graph.removeEntity('other');
    expect(goesThrough()).toBe(false);
    // Whatever others set on it since.
    [tool.castShadow, tool.frustumCulled] = [true, true];
    keepFromOcclusion(tool, false);
    const shadows = s.shadows();
    expect(goesThrough()).toBe(false);
    isHeld(tool);
    expect(s.shadows()).toBe(shadows + 1);

    const more = Object.assign(part(), { castShadow: false });
    node.add(more);
    expect(goesThrough()).toBe(true);
    isHeld(more);
    more.castShadow = true;
    expect(goesThrough()).toBe(false);
    isHeld(more);
    // Hung on a mesh or beside a LOD's levels: nobody is told of that.
    const onMesh = part();
    tool.add(onMesh);
    expect(goesThrough()).toBe(true);
    isHeld(onMesh);
    const lod = new THREE.LOD().addLevel(part(), 0);
    node.add(lod);
    expect(goesThrough()).toBe(true);
    isHeld(lod.levels[0]!.object as THREE.Mesh);
    const beside = part();
    lod.add(beside);
    expect(goesThrough()).toBe(true);
    isHeld(beside);
    tool.remove(onMesh);
    expect(goesThrough()).toBe(true);
    asBefore(Object.assign(onMesh, { userData: { ...onMesh.userData, [BATCH_KEY]: true } }));
    // An object that comes to ride on it, one that is realized later, and one that leaves.
    const clip = s.add('clip', 'tool');
    expect(goesThrough()).toBe(true);
    isHeld(clip);
    s.graph.removeEntity('clip');
    const next = s.add('next', 'tool');
    expect(goesThrough()).toBe(true);
    asBefore(clip);
    isHeld(next);
    s.graph.removeEntity('next');
    expect(goesThrough()).toBe(true);
    asBefore(next);
    s.ids.add('later');
    expect(goesThrough()).toBe(false);
    const late = s.add('later');
    expect(goesThrough()).toBe(true);
    expect(heldSightOf(late)).toBe(heldSightOf(s.graph.node('later')!));
    expect(late.castShadow).toBe(false);
    expect(goesThrough()).toBe(false);
    // Let go of all at once, and held again.
    s.objects.mark(null);
    asBefore(tool);
    expect(more.castShadow).toBe(true);
    expect(goesThrough()).toBe(true);
    isHeld(tool);
  });

  it('are those of another object as soon as that is held instead, whether the scene says so or the view', () => {
    const s = setup();
    const both = [s.add('tool'), s.add('other')];
    const areHeld = (): boolean[] => {
      s.objects.mark(camera);
      return both.map((m) => heldSightOf(m) !== undefined && !m.castShadow);
    };
    s.ids.add('tool');
    expect(areHeld()).toEqual([true, false]);
    s.ids.clear();
    s.ids.add('other');
    expect(areHeld()).toEqual([false, true]);
    s.ids.clear();
    look(0, 1.6, 0, 0);
    s.frame([held('tool', place(0, 0, -0.5))]);
    expect(areHeld()).toEqual([true, false]);
    s.frame([held('other', place(0, 0, -0.5))]);
    expect(areHeld()).toEqual([false, true]);
  });

  it('that ride on another held one keep a sight of their own, in whatever order they are placed', () => {
    const s = setup();
    const hands = s.add('hands');
    const watch = s.add('watch', 'hands');
    s.ids.add('hands').add('watch');
    look(0, 1.6, 0, 0);
    const all = [held('hands', place(0, 0, -0.5)), held('watch', place(0, 0, -0.4), { fovY: 45 })];
    const other = new THREE.PerspectiveCamera(60, 1.6, 0.1, 400);
    for (const now of [all, all, [...all].reverse(), all.slice(0, 1)]) {
      s.frame(now);
      s.objects.mark(camera);
      const own = heldSightOf(watch)!;
      expect(own).toBe(heldSightOf(s.graph.node('watch')!));
      expect(own).not.toBe(heldSightOf(s.graph.node('hands')!));
      expect(own.camera).toBe(camera);
    }
    expect(s.regrouped).toEqual([hands, watch]);
    // One that no view shows would be seen from where the first view is now.
    s.frame(all.slice(0, 1));
    s.objects.mark(other);
    expect([heldSightOf(s.graph.node('hands')!)!.camera, heldSightOf(watch)!.camera]).toEqual([camera, other]);
  });

  it('take along what rides on them, and let it go with a shadow of its own', () => {
    const s = setup();
    s.add('hands');
    const knife = s.add('knife');
    s.ids.add('hands');
    look(0, 1.6, 0, 0);
    const both = [held('hands', place(0, 0, -0.5), { fovY: 45 }), held('knife', place(0, 0, -0.8), { fovY: 45 })];
    s.frame(both);
    s.objects.mark(camera);
    expect(knife.castShadow).toBe(false);
    expect(heldSightOf(knife)?.across).toBeCloseTo(Math.tan(Math.PI / 6) / Math.tan(Math.PI / 8), 12);
    s.frame(both.slice(0, 1));
    const before = s.shadows();
    s.objects.mark(camera);
    asBefore(knife);
    expect(s.shadows()).toBe(before + 1);
  });

  it('know how wide they were drawn on the last frame, while the view zooms and when they come back', () => {
    const s = setup();
    const tool = s.add('tool');
    s.ids.add('tool');
    const wide = (fov: number, own = 45): number => Math.tan((fov * Math.PI) / 360) / Math.tan((own * Math.PI) / 360);
    const frame = (fov: number, shown = true): number[] => {
      camera.fov = fov;
      s.frame(shown ? [held('tool', place(0, 0, -0.5), { fovY: 45 })] : undefined);
      s.objects.mark(camera);
      const sight = heldSightOf(tool)!;
      return [sight.across, sight.acrossWas];
    };
    near(frame(60), [wide(60), wide(60)]);
    near(frame(50), [wide(50), wide(60)]);
    near(frame(50), [wide(50), wide(50)]);
    frame(40, false);
    near(frame(30), [wide(30), wide(30)]);
    camera.fov = 60;
  });

  it('stay in the picture of a view that leaves its own character out, though the character carries them', () => {
    const s = setup();
    const body = s.add('hero');
    const tool = s.add('tool', 'hero');
    s.ids.add('tool');
    const leftOut = new LeftOutView({ nodes: (id) => s.graph.subtreeNodes(id), regroup: () => undefined });
    s.objects.mark(camera);
    leftOut.beforeBatch([{ slot: 0, view: { leftOut: ['hero'] } }], []);
    leftOut.hide();
    expect([body.layers.isEnabled(0), body.layers.isEnabled(OFF_VIEW_LAYER)]).toEqual([false, true]);
    expect(tool.layers.isEnabled(0)).toBe(true);
  });

  it('of several players are each in the view of their own', () => {
    const s = setup();
    const [mine, theirs, away, both] = ['mine', 'theirs', 'away', 'both'].map((id) => s.add(id)) as [THREE.Mesh, THREE.Mesh, THREE.Mesh, THREE.Mesh];
    for (const id of ['mine', 'theirs', 'away', 'both']) s.ids.add(id);
    look(0, 1.6, 0, 0);
    const other = new THREE.PerspectiveCamera(60, 0.8, 0.1, 400);
    other.position.set(40, 1.6, 7);
    other.rotation.y = 1.2;
    const seenBy = (c: THREE.Camera, m: THREE.Mesh): number[] => {
      const p = new THREE.Vector3().setFromMatrixPosition(m.matrixWorld).applyMatrix4(c.matrixWorldInverse);
      return [p.x, p.y, -p.z];
    };
    for (let i = 0; i < 2; i += 1) {
      s.frame([held('mine', place(0.2, -0.1, -0.5)), held('both', place(0, 0, -0.4))]);
      s.objects.place(other, [held('theirs', place(-0.2, -0.1, -0.6)), held('both', place(0, 0, -0.9))], 1);
      s.objects.mark(camera);
      near(seenBy(camera, mine), [0.2, -0.1, 0.5]);
      near(seenBy(other, theirs), [-0.2, -0.1, 0.6]);
      // In both (two views of one camera): where the first has it.
      near(seenBy(camera, both), [0, 0, 0.4]);
      // What is in no view is built as the first would have it.
      expect([mine, theirs, away, both].map((m) => heldSightOf(m)?.camera === camera)).toEqual([true, false, true, true]);
      expect(heldSightOf(theirs)?.camera).toBe(other);
    }
    // The other player puts it away, and this one takes it.
    s.frame([held('theirs', place(0.1, 0, -0.5))]);
    s.objects.mark(camera);
    near(seenBy(camera, theirs), [0.1, 0, 0.5]);
    expect(heldSightOf(theirs)?.camera).toBe(camera);
  });

  it('have their effects where they are seen: at the end of a tool drawn by its own field of view', () => {
    const s = setup();
    const tool = s.add('tool');
    s.ids.add('tool');
    look(4, 1.6, -2, 0.7, 0.1);
    const tip = [0.2, -0.1, 0.9] as const;
    const world = (): THREE.Vector3 => new THREE.Vector3(tip[0], tip[1], -tip[2]).applyMatrix4(camera.matrixWorld);
    const place3 = (o: THREE.Object3D): number[] => {
      const p = toSeenPlace(o, world()).applyMatrix4(camera.matrixWorldInverse);
      return [p.x, p.y, -p.z];
    };
    s.frame([held('tool', place(0.2, -0.1, -0.5))]);
    near(place3(s.graph.node('tool')!), [...tip]);
    s.frame([held('tool', place(0.2, -0.1, -0.5), { fovY: 45 })]);
    const across = Math.tan(Math.PI / 6) / Math.tan(Math.PI / 8);
    near(place3(s.graph.node('tool')!), [0.2 * across, -0.1 * across, 0.9]);
    // On what is not held an effect stays where it is.
    s.objects.dispose();
    near(place3(tool), [...tip]);
  });
});
