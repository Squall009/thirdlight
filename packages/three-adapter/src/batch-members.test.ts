/**
 * The members of a scene's batches side by side, against what each batch and each member says of itself: whatever is
 * added, moved, left out or changed between two frames, a lamp is given the batches it would find by asking all of them.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh, type AttributeInstancedMesh } from './attribute-instancing';
import { batchMembersOf, LOOK_FRAMES, membersAreOthers, SIDE_BY_SIDE_KEY } from './batch-members';
import { lookOf, thingLook, thingOf } from './caster-looks';
import { LOD_OWNER_KEY } from './lod-switch';
import { STATIC_CASTER_KEY } from './shadow-casters';

const wood = new THREE.MeshStandardMaterial();
const box = new THREE.BoxGeometry();

/** A batch in `scene` as the batcher makes one, with room for `capacity`. */
function batchIn(scene: THREE.Scene, capacity: number) {
  const members: THREE.Mesh[] = [];
  const inst: AttributeInstancedMesh = createAttributeInstancedMesh(box, wood, capacity);
  inst.mesh.castShadow = true;
  scene.add(inst.mesh);
  batchMembersOf(scene).add(inst, (slot) => members[slot]);
  return {
    inst,
    members,
    /** Its copies are written, as after a move of one of them. */
    write(): void {
      members.forEach((m, i) => m.matrixWorld.toArray(inst.array, i * 16));
      inst.count = members.length;
      inst.markChanged();
    },
  };
}

const made = (x: number, z: number): THREE.Mesh => {
  const m = new THREE.Mesh(box, wood);
  m.matrixWorld.makeTranslation(x, 0, z);
  return m;
};

describe('the members of a scene\'s batches', () => {
  it('give a lamp what asking each batch and each of its members does, whatever happens between two frames', () => {
    const scene = new THREE.Scene();
    const list = batchMembersOf(scene);
    let s = 11;
    const next = (): number => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32;
    const below = (n: number): number => Math.floor(next() * n);
    const batches: ReturnType<typeof batchIn>[] = [];
    /** Since when each member stands (none: it moves). */
    const since = new Map<THREE.Object3D, number>();
    const near = new THREE.Sphere();
    const turn = new THREE.Matrix4().makeRotationY(Math.PI / 2);
    const found = { standing: 0, moving: 0, mixed: 0, none: 0 };
    for (let frame = 1; frame < 3000; frame += 1) {
      const b = batches[below(batches.length)];
      const what = next();
      if (batches.length < 3 || what < 0.02) {
        const made_ = batchIn(scene, 64);
        for (let i = below(5) + 1; i > 0; i -= 1) made_.members.push(made(below(40), below(40)));
        made_.write();
        batches.push(made_);
      } else if (what < 0.03) {
        b!.inst.dispose();
        batches.splice(batches.indexOf(b!), 1);
      } else if (what < 0.3) {
        // One moves, or turns where it is, and stands no more.
        const m = b!.members[below(b!.members.length)]!;
        if (next() < 0.3) m.matrixWorld.multiply(turn);
        else m.matrixWorld.makeTranslation(below(40), 0, below(40));
        since.delete(m);
        b!.write();
      } else if (what < 0.4 && b!.members.length <= 56) {
        for (let i = below(8); i >= 0; i -= 1) b!.members.push(made(below(40), below(40)));
        membersAreOthers(b!.inst.mesh);
        b!.write();
      } else if (what < 0.5 && b!.members.length > 1) {
        // One leaves: the last takes its place.
        const i = below(b!.members.length);
        const last = b!.members.pop()!;
        if (i < b!.members.length) b!.members[i] = last;
        membersAreOthers(b!.inst.mesh);
        b!.write();
      } else if (what < 0.55) {
        // What it wears, or that it is static, changes: it joins its batch anew.
        const m = b!.members[below(b!.members.length)]!;
        if (next() < 0.5) m.userData[STATIC_CASTER_KEY] = m.userData[STATIC_CASTER_KEY] !== true;
        else m.userData[LOD_OWNER_KEY] = m.userData[LOD_OWNER_KEY] === undefined ? new THREE.LOD() : undefined;
        membersAreOthers(b!.inst.mesh);
        b!.write();
      } else if (what < 0.6) {
        b!.inst.mesh.visible = !b!.inst.mesh.visible;
      } else if (what < 0.63) {
        const u = b!.inst.mesh.userData;
        if (u[STATIC_CASTER_KEY] === true) delete u[STATIC_CASTER_KEY];
        else u[STATIC_CASTER_KEY] = true;
        membersAreOthers(b!.inst.mesh);
      }
      // Those that have come to stand by now.
      for (const { members } of batches) for (const m of members) if (!since.has(m) && next() < 0.02) since.set(m, frame);
      list.look((o) => since.get(o) ?? 0);
      expect(list.size).toBe(batches.length);
      near.center.set(below(40), 0, below(40));
      near.radius = 3 + below(12);
      const lists = { standing: [] as THREE.Object3D[], moving: [] as THREE.Object3D[], mixed: [] as THREE.Object3D[] };
      const sum = list.near(near, lists.standing, lists.moving, lists.mixed);
      const unmarked = new Set<string>();
      list.eachUnmarked(near, (thing, as, o, draw) => unmarked.add([thing.id, as, o.id, draw.id].join()));
      // The same, by asking each.
      const wanted = { standing: [] as THREE.Object3D[], moving: [] as THREE.Object3D[], mixed: [] as THREE.Object3D[] };
      const wantedUnmarked = new Set<string>();
      let wantedSum = 0;
      for (const { inst, members } of batches) {
        const { mesh } = inst;
        const isStatic = mesh.userData[STATIC_CASTER_KEY] === true;
        const spheres = inst.slotSpheres();
        const does = members.flatMap((m, i) => {
          if (Math.hypot(spheres[i * 4]! - near.center.x, spheres[i * 4 + 1]!, spheres[i * 4 + 2]! - near.center.z) > spheres[i * 4 + 3]! + near.radius) return [];
          const marked = m.userData[STATIC_CASTER_KEY] === true;
          const at = marked ? 0 : (since.get(m) ?? 0);
          const stands = marked || at !== 0;
          expect(isStatic || list.standsIn(mesh, i) === stands).toBe(true);
          if (stands && !marked && !isStatic && mesh.visible) wantedUnmarked.add([thingOf(m).id, thingLook(m, thingOf(m), at), m.id, mesh.id].join());
          if (stands && !isStatic && mesh.visible) wantedSum = (wantedSum + lookOf(m, at)) | 0;
          return [stands || isStatic];
        });
        if (does.length === 0 || !mesh.visible) continue;
        if (isStatic) wantedSum = (wantedSum + lookOf(mesh, 0)) | 0;
        (does.every((x) => x) ? wanted.standing : does.some((x) => x) ? wanted.mixed : wanted.moving).push(mesh);
      }
      for (const k of ['standing', 'moving', 'mixed'] as const) {
        expect(new Set(lists[k])).toEqual(new Set(wanted[k]));
        expect(lists[k].length).toBe(wanted[k].length);
        if (wanted[k].length > 0) found[k] += 1;
      }
      if (lists.standing.length + lists.moving.length + lists.mixed.length === 0) found.none += 1;
      expect(sum).toBe(wantedSum);
      expect(unmarked).toEqual(wantedUnmarked);
    }
    expect(Math.min(found.standing, found.moving, found.mixed)).toBeGreaterThan(100);
    expect(batches.length).toBeGreaterThan(10);
  });

  it('are asked once while they stand, and in turns whether anything nobody told of is another', () => {
    const scene = new THREE.Scene();
    const list = batchMembersOf(scene);
    const { members, write } = batchIn(scene, 8);
    members.push(made(0, 0), made(1, 0), made(2, 0));
    write();
    const everywhere = new THREE.Sphere(new THREE.Vector3(), 100);
    let asked = 0;
    let since = 5;
    const frame = (): number => {
      list.look(() => {
        asked += 1;
        return since;
      });
      // (More than one lamp asks.)
      const sum = list.near(everywhere, [], [], []);
      expect(list.near(everywhere, [], [], [])).toBe(sum);
      return sum;
    };
    const first = frame();
    expect(asked).toBe(3);
    // One is moved: it alone is asked again.
    members[1]!.matrixWorld.makeTranslation(1, 0, 3);
    write();
    asked = 0;
    frame();
    expect(asked).toBe(1);
    // Nobody tells that they stand since another frame: that is found within a round.
    since = 9;
    asked = 0;
    let found = 0;
    for (let f = 1; f <= LOOK_FRAMES; f += 1) if (frame() !== first && found === 0) found = f;
    expect(found).toBeGreaterThan(0);
    expect(asked).toBe(3);
  });

  it('go with their batch, which the walk of the scene finds again as any other draw', () => {
    const scene = new THREE.Scene();
    const list = batchMembersOf(scene);
    const one = batchIn(scene, 4);
    const other = batchIn(scene, 4);
    for (const b of [one, other]) {
      b.members.push(made(0, 0));
      b.write();
    }
    list.look(() => 1);
    expect(one.inst.mesh.userData[SIDE_BY_SIDE_KEY]).toBe(true);
    one.inst.dispose();
    one.write();
    list.look(() => 1);
    const standing: THREE.Object3D[] = [];
    list.near(new THREE.Sphere(new THREE.Vector3(), 9), standing, [], []);
    expect(standing).toEqual([other.inst.mesh]);
    expect(list.standsIn(one.inst.mesh, 0)).toBeNull();
    expect(one.inst.mesh.userData[SIDE_BY_SIDE_KEY]).toBeUndefined();
  });
});
