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
import { CullView } from './view-cull';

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
    /** Member `i` moved: its copy is written by itself, if that can be (true). */
    shift(i: number): boolean {
      members[i]!.matrixWorld.toArray(inst.array, i * 16);
      if (inst.shift(i)) return true;
      this.write();
      return false;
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
    const found = { standing: 0, moving: 0, mixed: 0, none: 0, shifted: 0 };
    const view = new CullView();
    const eye = new THREE.PerspectiveCamera(70, 1, 0.1, 30);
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
        const i = below(b!.members.length);
        const m = b!.members[i]!;
        if (next() < 0.3) m.matrixWorld.multiply(turn);
        else m.matrixWorld.makeTranslation(below(40), 0, below(40));
        since.delete(m);
        if (b!.shift(i)) found.shifted += 1;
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
      // (They are put in order for a view, which looks round: a copy that moves in one that is goes by itself.)
      eye.position.set(20, 0, 20);
      eye.rotation.y = Math.floor(frame / 50);
      eye.updateMatrixWorld();
      view.set(eye);
      list.cull(view);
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
    expect(Math.min(found.standing, found.moving, found.mixed, found.shifted)).toBeGreaterThan(100);
    expect(batches.length).toBeGreaterThan(10);
  });

  it('put each batch in order for a view as it would itself, however the view goes on and its members change', () => {
    const scene = new THREE.Scene();
    const list = batchMembersOf(scene);
    const own = new THREE.Scene();
    let s = 5;
    const next = (): number => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32;
    const below = (n: number): number => Math.floor(next() * n);
    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.1, 60);
    const [view, other] = [new CullView(), new CullView()];
    /** `shifted`: one of its copies was written by itself since they were all put in order: they are where they were in that. */
    interface Pair { readonly ours: ReturnType<typeof batchIn>; readonly twin: AttributeInstancedMesh; shifted: boolean }
    const pairs: Pair[] = [];
    /** What a batch draws in the view: how many, their copies in order, and where it is sorted. */
    const drawnBy = ({ mesh, inView, array: slots, count }: AttributeInstancedMesh, whole: number, shifted: boolean): unknown => {
      const g = mesh.geometry as THREE.InstancedBufferGeometry;
      mesh.onBeforeRender(null as never, scene as never, camera, g, wood, null as never);
      const { array } = (g.getAttribute('tlInstanceMatrix3') as THREE.InterleavedBufferAttribute).data;
      const { center: c, radius } = g.boundingSphere!;
      const copies = Array.from({ length: inView === 0 ? whole : g.instanceCount }, (_, i) => array.slice(i * 16, i * 16 + 16).join());
      // (With none in view the order says nothing: all there are.)
      const any = inView === 0 || shifted;
      // Its bounds hold every copy, wherever they are sorted by.
      for (let i = 0; i < count; i += 1) expect(Math.hypot(slots[i * 16 + 12]! - c.x, slots[i * 16 + 13]! - c.y, slots[i * 16 + 14]! - c.z) + Math.sqrt(3) / 2).toBeLessThan(radius + 1e-3);
      return { inView, count: g.instanceCount, copies: any ? copies.sort() : copies, at: any ? 0 : [c.x, c.y, c.z, radius] };
    };
    const seen = { some: 0, none: 0, all: 0, held: 0, shifted: 0 };
    let [yaw, before] = [0, 0];
    for (let frame = 0; frame < 2000; frame += 1) {
      const what = next();
      if (pairs.length < 12 || what < 0.01) {
        const ours = batchIn(scene, 48);
        for (let i = below(6) + 1; i > 0; i -= 1) ours.members.push(made(below(80) - 40, below(80) - 40));
        const twin = createAttributeInstancedMesh(box, wood, 48);
        own.add(twin.mesh);
        pairs.push({ ours, twin, shifted: false });
        ours.write();
      } else if (what < 0.3) {
        const pair = pairs[below(pairs.length)]!;
        const { ours } = pair;
        if (what < 0.05 && ours.members.length > 1) ours.members.pop();
        else if (what < 0.15 && ours.members.length < 48) ours.members.push(made(below(80) - 40, below(80) - 40));
        const i = below(ours.members.length);
        if (what >= 0.15) ours.members[i]!.matrixWorld.makeTranslation(below(80) - 40, 0, below(80) - 40);
        if (what >= 0.2 && ours.shift(i)) {
          pair.shifted = true;
          seen.shifted += 1;
        } else {
          pair.shifted = false;
          ours.write();
        }
      } else if (what < 0.31 && pairs.length > 12) {
        const [gone] = pairs.splice(below(pairs.length), 1);
        gone!.ours.inst.dispose();
        gone!.twin.dispose();
      }
      // It stands, walks, turns, jumps, or is another's view for once.
      const goes = next();
      if (goes < 0.02) camera.position.set(below(60) - 30, 1, below(60) - 30);
      else if (goes < 0.5) camera.position.x += next() * 0.3;
      if (goes > 0.7) yaw += next() * 0.05;
      camera.rotation.set(0, yaw, 0);
      camera.updateMatrixWorld();
      const now = goes > 0.99 ? other : view;
      now.set(camera);
      for (const { ours, twin } of pairs) {
        if (twin.count !== ours.inst.count || twin.array.some((x, i) => x !== ours.inst.array[i])) {
          twin.array.set(ours.inst.array);
          twin.count = ours.inst.count;
          twin.markChanged();
        }
        twin.cull(now);
      }
      list.cull(now);
      let changed = 0;
      for (const { ours: { inst }, twin, shifted } of pairs) {
        expect(drawnBy(inst, inst.count, shifted), `frame ${frame}`).toEqual(drawnBy(twin, inst.count, shifted));
        expect(inst.viewDraw()).not.toBeNull();
        seen[inst.inView === 0 ? 'none' : inst.inView === inst.count ? 'all' : 'some'] += 1;
        changed += inst.viewDraw()!.version;
      }
      if (changed === before) seen.held += 1;
      before = changed;
    }
    // (Each case was met often, and most frames wrote nothing.)
    expect(Math.min(seen.some, seen.none, seen.all, seen.shifted)).toBeGreaterThan(150);
    expect(seen.held).toBeGreaterThan(700);
  });

  it('are sent one by one only where the batch is as it was put in order: not while it waits to be written, or where the card picks its copies', () => {
    const scene = new THREE.Scene();
    const list = batchMembersOf(scene);
    const b = batchIn(scene, 8);
    const { inst } = b;
    b.members.push(made(0, 0), made(4, 0), made(8, 0));
    const view = new CullView();
    const eye = new THREE.PerspectiveCamera();
    const cull = (): void => {
      eye.position.set(4, 0, 30);
      eye.updateMatrixWorld();
      view.set(eye);
      list.cull(view);
    };
    const sent: number[] = [];
    const card = { backend: { device: { queue: { writeBuffer: (_: unknown, at: number, __: unknown, ___: number, count: number) => void sent.push(at / 64, count / 16) } }, get: () => ({ buffer: {} }) } };
    const { array: drawn } = (inst.mesh.geometry.getAttribute('tlInstanceMatrix0') as THREE.InterleavedBufferAttribute).data;
    const refused = (): void => {
      const [before, { slotsVersion }] = [drawn.slice(), inst];
      expect(inst.shift(1)).toBe(false);
      expect([drawn, inst.slotsVersion]).toEqual([before, slotsVersion]);
      inst.sendShifted(card);
      expect(sent).toEqual([]);
    };
    const xs = (): number[] => [0, 1, 2].map((i) => drawn[i * 16 + 12]!);
    b.write();
    refused();
    cull();
    const order = xs();
    b.members[1]!.matrixWorld.makeTranslation(4.5, 0, 0);
    expect(b.shift(1)).toBe(true);
    b.members[2]!.matrixWorld.makeTranslation(8.5, 0, 0);
    expect(b.shift(2)).toBe(true);
    // They are written where they lay; what is sent is the part they lie in, once.
    expect(xs()).toEqual(order.map((x) => (x === 0 ? 0 : x + 0.5)));
    inst.sendShifted(card);
    inst.sendShifted(card);
    const [i, k] = [order.indexOf(4), order.indexOf(8)];
    expect(sent.splice(0)).toEqual([Math.min(i, k), Math.abs(i - k) + 1]);
    inst.count = 2;
    refused();
    inst.count = 3;
    b.write();
    refused();
    cull();
    expect(inst.shift(3)).toBe(false);
    inst.indirect = { draw: () => undefined, release: () => undefined };
    refused();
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

  it('are found not to be in a kept map once, until something came to that map', () => {
    const scene = new THREE.Scene();
    const list = batchMembersOf(scene);
    const { inst, members, write } = batchIn(scene, 8);
    members.push(made(0, 0), made(1, 0), made(2, 0));
    write();
    const kept = new Set<THREE.Object3D>([members[0]!]);
    let state = { losses: 1, gains: 2 };
    const asked: number[] = [];
    /** The members asked for, and whether the map that goes over the kept one draws the batch. */
    const over = (): [number[], boolean] => {
      list.look(() => 0);
      asked.length = 0;
      let drawn = false;
      list.eachOver({
        get holding() {
          return state;
        },
        holdsWhole: () => false,
        byMember: true,
        holdsMember: (o) => {
          asked.push(members.indexOf(o as THREE.Mesh));
          return kept.has(o);
        },
        meetsView: () => true,
        walked: () => true,
        known: null,
      }, (mesh) => void (drawn ||= mesh === inst.mesh));
      return [[...asked], drawn];
    };
    expect(over()).toEqual([[0, 1, 2], true]);
    expect(over()).toEqual([[], true]);
    // It is moved: that the kept map has not got it stands.
    members[1]!.matrixWorld.makeTranslation(1, 0, 3);
    write();
    expect(over()).toEqual([[], true]);
    // The kept map took both of the others.
    kept.add(members[1]!).add(members[2]!);
    state = { losses: 1, gains: 3 };
    expect(over()).toEqual([[1, 2], false]);
    // And lost one that stands in the place of another by then.
    kept.delete(members[2]!);
    state = { losses: 4, gains: 3 };
    members.shift();
    membersAreOthers(inst.mesh);
    write();
    expect(over()).toEqual([[0, 1], true]);
    expect(over()).toEqual([[], true]);
    // It loses the other as well: that it has not got the first stands.
    kept.delete(members[0]!);
    state = { losses: 5, gains: 3 };
    expect(over()).toEqual([[0], true]);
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

  it('hand on a batch for the part of a map that takes a member of it, or, where all of it is static, the batch', () => {
    const scene = new THREE.Scene();
    const list = batchMembersOf(scene);
    const [still, mixed] = [batchIn(scene, 8), batchIn(scene, 8)];
    for (const b of [still, mixed]) {
      b.members.push(made(0, 0), made(4, 0));
      b.write();
    }
    still.inst.mesh.userData[STATIC_CASTER_KEY] = true;
    list.casting();
    const name = (mesh: THREE.Object3D): string => (mesh === still.inst.mesh ? 'still' : 'mixed');
    const near = (meets: ((s: THREE.Sphere) => boolean) | null): string[] => {
      const names: string[] = [];
      list.eachCasting(meets, (mesh) => void names.push(name(mesh)));
      return names;
    };
    expect(near(null)).toEqual(['still', 'mixed']);
    // Only where a member lies in that part.
    expect(near((s) => s.center.x > 20)).toEqual([]);
    const having = (...these: THREE.Object3D[]): string[] => {
      const names: string[] = [];
      list.eachCastingOf(new Set(these), (mesh) => void names.push(name(mesh)));
      return names;
    };
    let asked = 0;
    // Nobody says who draws them, and then the batches' own maker does: it is asked of those alone.
    for (const drawOf of [null, (o: THREE.Object3D) => ((asked += 1), [still, mixed].find((b) => b.members.includes(o as THREE.Mesh))?.inst.mesh ?? null)]) {
      list.drawOf = drawOf;
      expect(having(still.members[1]!)).toEqual(['still']);
      expect(having(mixed.members[1]!, mixed.members[0]!)).toEqual(['mixed']);
      expect(having(still.inst.mesh)).toEqual(['still']);
      expect(having(mixed.inst.mesh, new THREE.Object3D())).toEqual([]);
      mixed.inst.mesh.castShadow = false;
      list.casting();
      expect(having(mixed.members[1]!, still.members[0]!)).toEqual(['still']);
      mixed.inst.mesh.castShadow = true;
      list.casting();
    }
    expect(asked).toBe(6);
  });
});
