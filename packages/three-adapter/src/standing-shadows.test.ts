/**
 * What may move and has stood for a while is in the key light's kept map: who says that it stands and what the map is
 * told once it does not, what the map keeps of it, where and when it is drawn again without it, and all of that with
 * the real shadow node over boxes, frame by frame. Counts, places and names, never time: the clock is the test's.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { BATCH_KEY, createAutoBatcher } from './batching';
import { StaticPatcher, type StaticPatchPlan } from './cached-shadow-patch';
import { keyLightStage, looseBox, moveBox, staticBox, SUN } from './key-light-stage-fixture';
import { LOD_OWNER_KEY } from './lod-switch';
import { SceneMovers } from './scene-movers';
import { DrawnCasters, MOVING_CASTER_KEY, reportsOwnCasts, StaticShadowRevision, type StaticChangeSource, type StandingCasters } from './shadow-casters';

const FRAMES_TO_STAND = 30;

const frames = (m: SceneMovers, n = FRAMES_TO_STAND): void => {
  for (let i = 0; i < n; i += 1) m.update();
};

/** Two levels of detail of one thing at (x, 0). */
function levelsAt(x: number): [THREE.Mesh, THREE.Mesh] {
  const lod = new THREE.LOD();
  return ['fine', 'coarse'].map((name) => {
    const o = looseBox(name, x, 0);
    o.userData[LOD_OWNER_KEY] = lod;
    return o;
  }) as [THREE.Mesh, THREE.Mesh];
}

describe('who says that a thing stands', () => {
  /** Movers and what they tell the kept maps. */
  function telling() {
    const told: string[] = [];
    const m = new SceneMovers({
      strayed: (o, speck) => void told.push(`${o.name} ${speck === true ? 'too small to see' : 'strayed'}`),
      relevelled: (o) => void told.push(`${o.name} relevelled`),
    });
    const since = (): string[] => told.splice(0);
    return { m, since };
  }

  it('has it stand once it was not moved for a while, and tells the maps when it is moved, changed where it stands or taken away', () => {
    const { m, since } = telling();
    const crate = looseBox('crate', 1, 0);
    m.listed(crate);
    expect(m.stands(crate)).toBe(false);
    frames(m);
    expect(m.stands(crate)).toBe(true);
    since();
    moveBox(crate, 2);
    m.moved(crate);
    expect([since(), m.stands(crate)]).toEqual([['crate strayed'], false]);
    // It only paused: it has to stay longer than before.
    frames(m);
    expect(m.stands(crate)).toBe(false);
    frames(m, 3 * FRAMES_TO_STAND);
    expect(m.stands(crate)).toBe(true);
    m.changedInPlace(crate);
    expect([since(), m.stands(crate)]).toEqual([['crate strayed'], false]);
    m.unlisted(crate);
    expect([since(), m.stands(crate)]).toEqual([['crate strayed'], false]);
  });

  it('never has that of a figure, of what the wind or a draw of many objects moves, or of what is static anyway', () => {
    const { m, since } = telling();
    const [figure, flag, posts, wall] = [looseBox('figure', 1, 0), looseBox('flag', 2, 0), looseBox('posts', 3, 0), staticBox('wall', 4, 0)];
    figure.userData[MOVING_CASTER_KEY] = true;
    (flag.material as THREE.Material & { positionNode?: unknown }).positionNode = {};
    reportsOwnCasts(posts, () => null);
    for (const o of [figure, flag, posts, wall]) m.listed(o);
    frames(m);
    expect([figure, flag, posts, wall].map((o) => m.stands(o))).toEqual([false, false, false, false]);
    since();
    m.changedInPlace(wall);
    expect(since()).toEqual([]);
  });

  it('has another level of detail stand for the one before it, and says of the last one why it went', () => {
    const { m, since } = telling();
    const [fine, coarse] = levelsAt(1);
    m.listed(fine);
    frames(m);
    expect(m.stands(fine)).toBe(true);
    since();
    m.unlisted(fine, true);
    m.listed(coarse);
    m.update();
    expect(since()).toEqual(['coarse relevelled']);
    // The map holds the one that went: it casts for the thing.
    expect([m.stands(fine), m.stands(coarse)]).toEqual([true, true]);
    m.unlisted(coarse, true);
    m.update();
    expect(since()).toEqual(['coarse too small to see']);
    expect([m.stands(fine), m.stands(coarse)]).toEqual([false, false]);
    m.listed(coarse);
    m.update();
    since();
    m.unlisted(coarse);
    m.update();
    expect(since()).toEqual(['coarse strayed']);
  });
});

describe('what a kept map was drawn with', () => {
  it('is without one that leaves, and without the other levels of detail of its thing, all of them within what is told', () => {
    const [fine, coarse] = levelsAt(1);
    const crate = looseBox('crate', 5, 0);
    const wall = staticBox('wall', 9, 0);
    const drawn = new DrawnCasters();
    moveBox(coarse, 3);
    for (const o of [fine, coarse, crate, wall]) drawn.add(o);
    expect(drawn.standingCount).toBe(3);
    const at = new THREE.Sphere();
    // Moved by now: its shadow is where it was drawn.
    moveBox(crate, 7);
    expect(drawn.leaves(crate, at)).toBe(true);
    expect([at.center.x, drawn.has(crate), drawn.leaves(crate, at)]).toEqual([5, false, false]);
    expect(drawn.leaves(coarse, at)).toBe(true);
    for (const x of [1, 3]) expect(at.distanceToPoint(new THREE.Vector3(x, 0.5, 0))).toBeLessThan(0);
    expect([fine, coarse, wall].map((o) => drawn.stands(o))).toEqual([false, false, true]);
    expect([drawn.leaves(wall, at), drawn.leaves(fine, at), drawn.standingCount]).toEqual([false, false, 0]);
  });

  it('says when something came to it and when something went, and neither where a part of it is only drawn again', () => {
    const drawn = new DrawnCasters();
    let last = [drawn.losses, drawn.gains];
    /** What it says since it was asked last. */
    const said = (): string => {
      const now = [drawn.losses, drawn.gains];
      const out = [now[0] === last[0] ? '' : 'lost', now[1] === last[1] ? '' : 'came'].join('');
      last = now;
      return out;
    };
    const [crate, barrel, wall] = [looseBox('crate', 1, 0), looseBox('barrel', 5, 0), staticBox('wall', 9, 0)];
    const everywhere = (): boolean => true;
    for (const o of [crate, barrel, wall]) {
      drawn.add(o);
      expect(said()).toBe('came');
    }
    drawn.add(crate);
    expect([said(), drawn.drawnAgain([crate, barrel, wall], everywhere, everywhere), said()]).toEqual(['', [], '']);
    // Where the part lies is told by its spheres first: what stands elsewhere is not even asked for.
    const asked: string[] = [];
    const meets = (o: THREE.Object3D): boolean => (asked.push(o.name), o !== wall);
    expect(drawn.drawnAgain([], meets, (at) => at.center.x > 3)).toEqual([]);
    expect([said(), asked.sort(), [crate, barrel, wall].map((o) => drawn.has(o))]).toEqual(['lost', ['barrel', 'wall'], [true, false, true]]);
    drawn.leaves(crate, new THREE.Sphere());
    expect(said()).toBe('lost');
    // Another level of detail of a thing it holds stands in it too: until one is gone, and again once one is drawn.
    const [fine, coarse] = levelsAt(1);
    drawn.add(fine);
    drawn.add(coarse);
    said();
    drawn.drop((o) => o === fine);
    expect([said(), drawn.stands(fine)]).toEqual(['lost', false]);
    drawn.add(coarse);
    expect([said(), drawn.stands(fine)]).toEqual(['came', true]);
    drawn.drop((o) => o === coarse);
    expect([said(), drawn.leaves(fine, new THREE.Sphere()), said()]).toEqual(['lost', false, '']);
  });

  it('is looked at a part a frame, and all of it within a round: another material, a changed one, no shadow, or no longer standing is told', () => {
    const crates = Array.from({ length: 500 }, (_, i) => looseBox(`crate ${i}`, i, 0));
    const drawn = new DrawnCasters();
    for (const o of crates) drawn.add(o);
    let looks = 0;
    const strays = new Set<string>();
    const walks = new Set<THREE.Object3D>();
    const look = (): void => drawn.lookAtStanding((o) => ((looks += 1), !walks.has(o)), (o) => strays.add(o.name));
    look();
    expect(looks).toBeLessThan(crates.length / 4);
    const rounds = Math.ceil(crates.length / looks) + 1;
    for (let i = 0; i < rounds; i += 1) look();
    expect([looks >= crates.length, strays.size]).toEqual([true, 0]);
    crates[3]!.material = new THREE.MeshStandardMaterial();
    (crates[100]!.material as THREE.Material).needsUpdate = true;
    crates[250]!.castShadow = false;
    walks.add(crates[499]!);
    for (let i = 0; i < 2 * rounds; i += 1) look();
    expect([...strays].sort()).toEqual(['crate 100', 'crate 250', 'crate 3', 'crate 499']);
  });

  it('hears of what strays where it holds it, and of a level of detail as something that can wait; each map for itself', () => {
    const revision = new StaticShadowRevision(() => 0);
    const [drawn, other] = [new DrawnCasters(), new DrawnCasters()];
    const beside = revision.beside();
    const reached = (): boolean => true;
    for (const [r, d] of [[revision, drawn], [beside, other]] as const) r.setDrawnCheck((o) => d.has(o), reached, { stands: (o) => d.stands(o), leaves: (o, out) => d.leaves(o, out) });
    const kept = (r: StaticShadowRevision): [StaticChangeSource, number, boolean][] => {
      const out: [StaticChangeSource, number, boolean][] = [];
      r.takeKept(reached, (c) => (out.push([c.source, c.sphere.center.x, c.level]), true));
      return out;
    };
    const crate = looseBox('crate', 5, 0);
    const [fine, coarse] = levelsAt(1);
    drawn.add(crate);
    drawn.add(fine);
    other.add(crate);
    moveBox(crate, 8);
    revision.strayed(crate);
    expect([revision.keeps('stood'), beside.keeps('stood')]).toEqual([true, true]);
    expect([kept(revision), kept(beside)]).toEqual([[['stood', 5, false]], [['stood', 5, false]]]);
    revision.strayed(crate);
    revision.relevelled(coarse);
    expect([revision.keeps('stood'), kept(revision), kept(beside)]).toEqual([false, [['stood', 1, true]], []]);
    revision.strayed(coarse, true);
    expect([kept(revision), drawn.standingCount]).toEqual([[['stood', 1, true]], 0]);
    beside.end();
  });
});

describe('when its place is drawn again', () => {
  it('is before the places of other changes, and again sooner than they are', () => {
    let now = 0;
    const revision = new StaticShadowRevision(() => now);
    const drawn = new DrawnCasters();
    revision.setDrawnCheck((o) => drawn.has(o), () => true, { stands: (o) => drawn.stands(o), leaves: (o, out) => drawn.leaves(o, out) });
    const patcher = new StaticPatcher(revision);
    const camera = new THREE.OrthographicCamera(-32, 32, 32, -32, 1, 90);
    camera.position.copy(SUN).multiplyScalar(-40);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const at = { size: 128, halfExtent: 32, near: 1, far: 90, viewMatrixInverse: camera.matrixWorldInverse };
    const next = (from = new Set<StaticChangeSource>()): StaticPatchPlan | 'whole' | null => patcher.next(at, () => true, new THREE.Vector3(), from);
    const [first, second] = [looseBox('first', -10, 0), looseBox('second', 10, 0)];
    for (const o of [first, second]) drawn.add(o);
    revision.changedWithin(0, 0, 9, 1, 'voxel chunk');
    expect(next()).not.toBeNull();
    revision.changedWithin(0, 0, -9, 1, 'voxel chunk');
    revision.strayed(first);
    now += 10;
    expect(next()).toBeNull();
    now += 40;
    const from = new Set<StaticChangeSource>();
    const plan = next(from) as StaticPatchPlan;
    expect([...from]).toEqual(['stood']);
    expect(plan.sphereMeets(new THREE.Sphere(new THREE.Vector3(-10, 0.5, 0), 0.5))).toBe(true);
    now += 40;
    expect(next(from)).not.toBeNull();
    expect([...from]).toEqual(['stood', 'voxel chunk']);
    // A place rests once it was drawn, but not as long where something left its shadow.
    revision.changedWithin(10, 0, 0, 1, 'voxel chunk');
    now += 40;
    expect(next()).not.toBeNull();
    revision.changedWithin(10, 0, 0, 1, 'voxel chunk');
    now += 50;
    expect(next()).toBeNull();
    revision.strayed(second);
    expect(next()).not.toBeNull();
  });
});

describe('the sun\'s maps over what stands for a while', () => {
  /** A stage whose boxes that are not static are watched as the adapter does. */
  function watched(...casters: THREE.Mesh[]) {
    let movers!: SceneMovers;
    const s = keyLightStage(casters, (revision): StandingCasters => {
      movers = new SceneMovers(revision);
      for (const o of casters) movers.listed(o);
      return movers;
    });
    const frame = () => {
      movers.update();
      s.wait(16);
      return s.frame();
    };
    const run = (n = FRAMES_TO_STAND) => Array.from({ length: n }, frame);
    return { ...s, movers, frame, run };
  }

  it('have it in the moving one first, then in the kept one alone, and in the moving one at once where it is moved: its old place is drawn without it in the same frame', () => {
    const crate = looseBox('crate', 2, 0);
    const s = watched(staticBox('wall', -4, 0), crate);
    expect(s.frame().moving).toEqual(['crate']);
    const later = s.run().filter((f) => f.still.length > 0);
    // It is drawn over what is in the map, once.
    expect(later.map((f) => f.still.map((r) => r.drawn))).toEqual([[['crate']]]);
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
    expect(s.inside.staticNode.drawnWith.has(crate)).toBe(true);
    s.wait(1000);
    moveBox(crate, 6);
    s.movers.moved(crate);
    expect(s.frame()).toMatchObject({ still: [{ drawn: ['static shadow wipe'] }], moving: ['crate'] });
    expect(s.inside.staticNode.drawnWith.has(crate)).toBe(false);
    // It has to stay longer now.
    expect(s.run(2 * FRAMES_TO_STAND).every((f) => f.still.length === 0 && f.moving.length === 1)).toBe(true);
    s.run(2 * FRAMES_TO_STAND);
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
  });

  it('draw what stands beside a place that changes there too, and never twice', () => {
    const [crate, wall] = [looseBox('crate', 2, 0), staticBox('wall', 3, 0)];
    const s = watched(wall, crate);
    s.run();
    s.wait(1000);
    s.scene.remove(wall);
    s.revision.touched(wall);
    const f = s.frame();
    expect([f.still.map((r) => r.drawn), f.moving]).toEqual([[['static shadow wipe', 'crate']], []]);
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
  });

  it('take all levels of detail of a thing out together once it moves', () => {
    const [fine, coarse] = levelsAt(2);
    const s = watched(fine);
    s.run();
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
    s.scene.remove(fine);
    s.movers.unlisted(fine);
    s.scene.add(coarse);
    s.movers.listed(coarse);
    // Its shadow stays the one it has.
    expect(s.run(5).every((f) => f.still.length === 0 && f.moving.length === 0)).toBe(true);
    s.wait(1000);
    moveBox(coarse, 6);
    s.movers.moved(coarse);
    expect(s.frame()).toMatchObject({ still: [{ drawn: ['static shadow wipe'] }], moving: ['coarse'] });
    expect([fine, coarse].map((o) => s.inside.staticNode.drawnWith.has(o))).toEqual([false, false]);
  });

  /** Static walls and carts that may move of one shape and material, drawn in one batch. */
  function together(still: number, moving: number) {
    const [geometry, material] = [new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()];
    const member = (o: THREE.Mesh): THREE.Mesh => {
      o.geometry = geometry;
      o.material = material;
      o.userData[BATCH_KEY] = true;
      return o;
    };
    const walls = Array.from({ length: still }, (_, i) => member(staticBox(`wall ${i}`, -8 + 3 * i, 0)));
    const carts = Array.from({ length: moving }, (_, i) => member(looseBox(`cart ${i}`, 6 + 3 * i, 0)));
    const s = watched(...walls);
    const batcher = createAutoBatcher(s.scene, { merging: 'off', staticChanged: (o) => (o === null ? s.revision.bump() : s.revision.touched(o)), staticApart: () => s.revision.staticApart() });
    for (const o of walls) batcher.listed(o);
    const comes = (): void => {
      for (const cart of carts) {
        s.scene.add(cart);
        s.movers.listed(cart);
        batcher.listed(cart);
      }
    };
    const goes = (): void => {
      for (const cart of carts) {
        s.movers.unlisted(cart);
        s.scene.remove(cart);
        batcher.unlisted(cart);
      }
    };
    const camera = new THREE.PerspectiveCamera();
    const { drawnWith } = s.inside.staticNode;
    /** What draws a wall alone or with others, and whether the kept map holds it. */
    const drawOf = (o: THREE.Mesh): THREE.Object3D => batcher.drawOf(o) ?? o;
    const holds = (o: THREE.Mesh): boolean => drawnWith.has(o) || drawnWith.has(drawOf(o));
    /** Whether its draw is among those of a map (a batch draws what a map takes of it by a mesh of its own). */
    const casts = (drawn: readonly string[], o: THREE.Mesh): boolean => drawn.some((name) => name === drawOf(o).name || name === `${drawOf(o).name}:casters`);
    /** Pictures in each of which every wall is in one of the two maps, and every cart that is there in the moving one; how often all of the kept one was drawn in them, and what was drawn into it or into the moving one. */
    const run = (n: number) => {
      const was = s.frame().by;
      const drawn: string[] = [];
      let by = was;
      for (let i = 0; i < n; i += 1) {
        batcher.update(camera);
        const f = s.frame();
        for (const o of walls) expect([o.name, holds(o) || casts(f.moving, o)]).toEqual([o.name, true]);
        for (const o of carts) if (o.parent !== null) expect([o.name, casts(f.moving, o)]).toEqual([o.name, true]);
        drawn.push(...f.moving, ...f.still.flatMap((r) => r.drawn));
        by = f.by;
      }
      return { whole: by.change - was.change - (by.patch - was.patch) + by.other - was.other, drawn };
    };
    // The kept map is drawn with the batch: it is one caster as long as all of it is static.
    batcher.update(camera);
    s.revision.bump();
    run(2 * FRAMES_TO_STAND);
    return { ...s, walls, comes, goes, run, holds };
  }

  it.each([4, 1])('keep the shadows of what is static in a batch as things that move come to it and leave it (%s static ones)', (still) => {
    const { walls, comes, goes, run, holds, inside } = together(still, 2);
    const { drawnWith } = inside.staticNode;
    expect(walls.some((o) => drawnWith.has(o))).toBe(still === 1);
    expect(walls.map(holds)).toEqual(walls.map(() => true));
    for (let i = 0; i < 3; i += 1) {
      comes();
      expect(run(FRAMES_TO_STAND / 2).whole).toBe(0);
      expect(walls.map((o) => drawnWith.has(o))).toEqual(walls.map(() => true));
      goes();
      // (Each of them is there by itself: the batch, which is static now, need not be.)
      expect(run(FRAMES_TO_STAND / 2)).toEqual({ whole: 0, drawn: [] });
      expect(walls.map(holds)).toEqual(walls.map(() => true));
    }
    // Nothing comes any more: the kept map is what it was, and nothing is drawn over it.
    expect(run(FRAMES_TO_STAND)).toEqual({ whole: 0, drawn: [] });
  });

  it('notice what nobody told of within a round of looks: its material was swapped, it casts no more', () => {
    const [crate, bin] = [looseBox('crate', 2, 0), looseBox('bin', -6, 0)];
    const s = watched(crate, bin);
    s.run();
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
    s.wait(1000);
    bin.castShadow = false;
    const [f] = s.run(1);
    expect(f!.still.map((r) => r.drawn)).toEqual([['static shadow wipe']]);
    expect(f!.moving).toEqual([]);
    crate.material = new THREE.MeshStandardMaterial();
    s.wait(1000);
    expect(s.run(1)[0]).toMatchObject({ still: [{ drawn: ['static shadow wipe'] }], moving: ['crate'] });
  });
});
