/**
 * Places of the sun's kept map drawn again past three: each holds what it holds where three draws every caster into it,
 * and the map is said to hold the same things. The real cached shadow node over three's own renderer; the graphics card
 * only notes.
 */
import * as THREE from 'three/webgpu';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { batchMembersOf } from './batch-members';
import { CachedShadowNode, type ShadowParams } from './cached-shadow';
import { snapToLightGrid } from './cached-shadow-schedule';
import { SUN } from './key-light-stage-fixture';
import { staticDrawsFrame } from './material-looks';
import { setInputRefresh } from './node-inputs';
import { byThree, held, notedViews, type View } from './noted-views-fixture';
import { PassDrawList } from './pass-draw-list';
import { STATIC_CASTER_KEY, StaticShadowRevision } from './shadow-casters';
import { shadowInside } from './shadow-renderer-fixture';
import { installInputRefresh } from './static-draws';

const PARAMS: ShadowParams = { mapSize: 256, halfExtent: 16, near: 1, far: 100, distance: 40, bias: 0, normalBias: 0, turnDegrees: 0.25 };
const TEXEL = (2 * PARAMS.halfExtent) / PARAMS.mapSize;

interface Inside {
  readonly dynamicNode: { readonly shadowMap: THREE.RenderTarget; ensureTarget(builder: unknown): void };
  readonly staticNode: { readonly drawnWith: { has(o: THREE.Object3D): boolean } };
}

/** A yard full of things that stand, seen from above (`fov`: by how wide an angle); `flags`: the page's address. */
async function yard(flags: string, fov = 90) {
  vi.stubGlobal('location', { search: flags });
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const stage = await notedViews(scene, /static shadow (underlay|wipe)/, ['wall']);
  const { card, things } = stage;
  const { r } = card;
  r.shadowMap.enabled = true;
  const stands = <T extends { userData: Record<string, unknown> }>(o: T): T => Object.assign(o, { userData: { ...o.userData, [STATIC_CASTER_KEY]: true } });
  const wood = new THREE.MeshStandardMaterial();
  const places = (n: number, dx: number, dz: number): (readonly [number, number])[] => Array.from({ length: n }, (_, i) => [((i * 5 + dx) % 24) - 12, ((i * 7 + dz) % 22) - 11] as const);
  const all: THREE.Object3D[] = [];
  let posts = 0;
  const post = (x: number, z: number): void => void all.push(stands(things.one(`post${posts++}`, new THREE.CylinderGeometry(0.2, 0.2, 2), wood, x, z)));
  for (const [x, z] of places(9, 1, 2)) post(x, z);
  const crates = things.batch('crates', new THREE.BoxGeometry(1, 1, 1), wood, places(12, 3, 5));
  stands(crates.batch.mesh);
  const wall = things.wall('wall', new THREE.BoxGeometry(0.5, 2, 0.5), new THREE.MeshStandardMaterial(), places(14, 2, 9));
  stands(wall.draw.mesh);
  // What may move, and stands for now or does not: some of a batch, and a thing that is drawn as two levels of detail.
  const carts = things.batch('carts', new THREE.BoxGeometry(0.8, 0.8, 1.4), wood, places(6, 4, 7));
  carts.members.forEach((o, i) => void (o.name = `cart${i}`));
  batchMembersOf(scene).add(carts.batch, (slot) => carts.members[slot]);
  const levels = [0, 12].map((x, i) => things.one(`level${i}`, new THREE.ConeGeometry(0.5, 2), wood, x, 0));
  const still = new Set<THREE.Object3D>(carts.members.slice(0, 4));

  const revision = new StaticShadowRevision(() => now);
  revision.standing = { stands: (o) => still.has(o), stirs: (o) => void still.delete(o), levelsOf: (o) => (levels.includes(o as THREE.Mesh) ? levels : []) };
  const node = new CachedShadowNode(new THREE.DirectionalLight(), revision, PARAMS);
  const builder = { renderer: r, camera: { coordinateSystem: THREE.WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new THREE.RenderTarget(w, h) };
  const inside = shadowInside<Inside>(node);
  node.setup(builder as never);
  inside.dynamicNode.ensureTarget(builder);
  const camera = new THREE.PerspectiveCamera(fov, 1, 0.1, 200);
  const list = new PassDrawList();
  let frameId = 0;
  all.push(crates.batch.mesh, wall.draw.mesh, carts.batch.mesh, ...carts.members, ...levels);
  return {
    /** One more post stands there. */
    post,
    /** Another cart stands from now on, or the thing with two levels. */
    stand: (which: number | 'levels'): void => (which === 'levels' ? levels : [carts.members[which]!]).forEach((o) => still.add(o)),
    /** Something changed in the three metres round (x, z). */
    change: (x: number, z: number): void => revision.changedWithin(x, 1, z, 4, 'voxel node', new THREE.Box3(new THREE.Vector3(x - 3, 0, z - 3), new THREE.Vector3(x + 3, 2, z + 3))),
    /** A frame a fifth of a second later: what was drawn into the kept map, and what that is said to hold. */
    frame(): { still: View[]; holds: string[] } {
      now += 200;
      staticDrawsFrame(r);
      (r as unknown as { _nodes: { nodeFrame: { frameId: number } } })._nodes.nodeFrame.frameId += 1;
      camera.position.set(0, 30, 0);
      camera.rotation.set(-Math.PI / 2, 0, 0);
      camera.updateMatrixWorld();
      const at = new THREE.Vector3();
      const views = stage.frame(() => {
        list.collect(scene, camera);
        node.roll();
        node.follow(at, snapToLightGrid(at, SUN, TEXEL, new THREE.Vector3()), SUN);
        node.updateBefore({ renderer: r, scene, camera, frameId: (frameId += 1) } as never);
      });
      return { still: views.filter((v) => v.into !== inside.dynamicNode.shadowMap), holds: all.filter((o) => inside.staticNode.drawnWith.has(o)).map((o) => o.name) };
    },
  };
}

type Yard = Awaited<ReturnType<typeof yard>>;

describe('a place of the sun’s kept map, drawn again past three', () => {
  beforeAll(() => void installInputRefresh());
  afterAll(() => setInputRefresh(false));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The same frames with every caster handed to three and with those known drawn past it: what the kept map was drawn with, is said to hold, and how many draws were three's. */
  const both = async (frames: number, act: (y: Yard, f: number) => void, fov?: number) => {
    const run = async (flags: string) => {
      const y = await yard(flags, fov);
      const out: { drawn: string[]; holds: string[] }[] = [];
      const three: number[] = [];
      const past: number[] = [];
      for (let f = 0; f < frames; f += 1) {
        act(y, f);
        const { still, holds } = y.frame();
        out.push({ drawn: held(still), holds });
        three.push(byThree(still));
        past.push(still.flatMap((v) => v.past).length);
      }
      return { out, three, past };
    };
    const three = await run('?casterPacks=off');
    vi.restoreAllMocks();
    return { three, past: await run('') };
  };
  const sum = (n: readonly number[], from: number): number => n.slice(from).reduce((a, b) => a + b, 0);

  it('holds what three draws into it, and is said to', async () => {
    const { three, past } = await both(80, (y, f) => y.change(((f * 7) % 20) - 10, ((f * 11) % 20) - 10));
    for (const [f, frame] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(frame);
    expect(sum(three.past, 0)).toBe(0);
    expect(sum(three.three, 50)).toBeGreaterThan(60);
    // Whatever was drawn into some place of it before goes past three.
    expect(sum(past.three, 50)).toBe(0);
    for (const name of ['post', 'crates', 'wall']) expect(three.out.slice(50).flatMap((o) => o.drawn).some((v) => v.includes(name)), name).toBe(true);
  });

  it('takes in what is new by itself, and holds it from then on', async () => {
    const { three, past } = await both(60, (y, f) => {
      if (f === 20) y.post(4.5, 3.5);
      if (f > 40) y.change(4.5, 3.5);
    });
    for (const [f, frame] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(frame);
    const came = past.out.findIndex((o) => o.holds.includes('post9'));
    expect(came).toBeGreaterThanOrEqual(20);
    expect(past.out[came]!.drawn.map((v) => v.split(' | ').slice(1))).toEqual([['post9 4.50 1.00 3.50']]);
    expect(past.out.slice(41).flatMap((o) => o.drawn).every((v) => v.includes('post9 4.50'))).toBe(true);
    // What was drawn into a place of the map once is known from then on.
    expect(sum(past.three, 42)).toBe(0);
  });

  it('takes in what alone came to stand of a batch, and is said to hold that and not the batch', async () => {
    const { three, past } = await both(40, (y, f) => {
      if (f === 20) y.stand(4);
    });
    for (const [f, frame] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(frame);
    const carts = (f: number): string[] => past.out[f]!.holds.filter((name) => name.startsWith('cart'));
    expect(carts(19)).toEqual(['cart0', 'cart1', 'cart2', 'cart3']);
    const came = past.out.findIndex((o) => o.holds.includes('cart4'));
    expect(came).toBeGreaterThanOrEqual(20);
    expect(past.out[came]!.drawn.map((v) => v.split(' | ').slice(1))).toEqual([['carts -12.00 1.00 2.00']]);
    expect(carts(39)).toEqual(['cart0', 'cart1', 'cart2', 'cart3', 'cart4']);
  });

  it('takes in every level of a thing with levels of detail together, also what no view asks for', async () => {
    const { three, past } = await both(40, (y, f) => {
      if (f === 20) y.stand('levels');
    }, 20);
    for (const [f, frame] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(frame);
    const came = past.out.findIndex((o) => o.holds.includes('level0'));
    expect(came).toBeGreaterThanOrEqual(20);
    expect(past.out[came]!.drawn.map((v) => v.split(' | ').slice(1))).toEqual([['level0 0.00 1.00 0.00', 'level1 12.00 1.00 0.00']]);
    expect(past.out[came]!.holds.filter((name) => name.startsWith('level'))).toEqual(['level0', 'level1']);
  });
});
