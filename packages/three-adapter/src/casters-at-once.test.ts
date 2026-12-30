/**
 * Lamps' views whose casters are drawn past three: each view holds what it holds when three draws every one of them, from
 * where things are in that frame. The real atlas over three's own renderer; the graphics card only notes.
 */
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';
import { instanceIndex, positionLocal, vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { rendererWithoutCard } from './cardless-renderer-fixture';
import { CastersAtOnce } from './casters-at-once';
import { ClusterLights } from './cluster-build';
import { staticDrawsFrame } from './material-looks';
import { setInputRefresh } from './node-inputs';
import { byThree, held, notedViews, type View } from './noted-views-fixture';
import { AdapterShadowAtlas, type AtlasLight } from './shadow-atlas-draw';
import { STATIC_CASTER_KEY } from './shadow-casters';
import { installInputRefresh } from './static-draws';

const NO_ONE = { changed: [], changedBy: [], shown: [], moved: [], movedBy: [], still: [], relevelled: [] };

/** What is drawn by programs that count its copies. */
const COUNTED = ['numbered', 'wall'];

/** A room with a lamp at each end, seen from between them; `flags`: the page's address. */
async function room(flags: string) {
  vi.stubGlobal('location', { search: flags });
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const stage = await notedViews(scene, /^shadow atlas/, COUNTED);
  const { card } = stage;
  const changes = { movers: NO_ONE as { [K in keyof typeof NO_ONE]: number[] }, spheres: [] as number[], revision: 0 };
  const atlas = new AdapterShadowAtlas({ movers: () => changes.movers, staticRevision: () => changes.revision, staticChanges: () => ({ spheres: changes.spheres, levels: [], all: false }) }, 1024);
  const input = new ClusterLights();
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 200);
  camera.position.set(0, 2, 12);
  camera.updateMatrixWorld(true);
  const lights: AtlasLight[] = [-4, 4].map((x) => {
    const position = new THREE.Vector3(x, 3, 0);
    const slot = input.add({ kind: 'point', position: position.toArray(), color: [1, 1, 1], reach: 9 });
    return { slot, key: { x }, kind: 'point', spot: null, position, turn: null, reach: 9, range: 9, seen: true, casterMask: LIGHT_LAYERS_ALL, shadowed: true, cookie: false, twoSided: false };
  });
  return {
    card,
    scene,
    changes,
    atOnce: (): CastersAtOnce | null | undefined => (atlas as unknown as { gpu: { known?: CastersAtOnce | null } }).gpu.known,
    ...stage.things,
    /** One frame: the views it drew. */
    frame(): View[] {
      now += 1000 / 60;
      staticDrawsFrame(card.r);
      (card.r as unknown as { _nodes: { nodeFrame: { frameId: number } } })._nodes.nodeFrame.frameId += 1;
      return stage.frame(() => {
        atlas.prepare(card.r as never, { setAtlas: () => undefined } as never, [camera], lights, input);
        atlas.draw(card.r as never, scene, camera);
      });
    },
    dispose: () => atlas.dispose(),
  };
}

type Room = Awaited<ReturnType<typeof room>>;

const cutOut = (alphaTest: number): THREE.MeshStandardMaterial => {
  const map = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1);
  map.needsUpdate = true;
  return new THREE.MeshStandardMaterial({ map, alphaTest });
};

/** Crates and leaves that stand and a few things that go round among them, and what a test does to them in frame `f`. */
function furnish(r: Room) {
  const { scene } = r;
  const wood = new THREE.MeshStandardMaterial();
  const crates = r.batch('crates', new THREE.BoxGeometry(1, 1, 1), wood, [[-6, 2], [-3, -2], [3, 2], [5, -3]]);
  crates.batch.mesh.userData[STATIC_CASTER_KEY] = true;
  const leaves = r.batch('leaves', new THREE.PlaneGeometry(1, 1), cutOut(0.5), [[-5, -2], [4, 3], [2, -2]]);
  const twigs = r.batch('twigs', new THREE.PlaneGeometry(1, 2), cutOut(0.2), [[-2, 2], [6, 1]]);
  const balls = r.batch('balls', new THREE.SphereGeometry(0.5, 6, 4).toNonIndexed(), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), [[0, 0], [-4, 3], [4, -1]]);
  const counting = new THREE.MeshStandardNodeMaterial();
  counting.positionNode = positionLocal.add(vec3(0, instanceIndex.toFloat().mul(0.01), 0));
  const numbered = r.batch('numbered', new THREE.ConeGeometry(0.4, 1, 5), counting, [[1, -1], [-5, 1], [3, 0]]);
  // (Drawn after those, from the start of the copies all share.)
  const pegs = r.batch('pegs', new THREE.CylinderGeometry(0.1, 0.1, 1, 5), new THREE.MeshStandardMaterial(), [[-2, -1], [4, 1]]);
  const post = r.one('post', new THREE.CylinderGeometry(0.2, 0.2, 2), wood, -1, 1);
  post.userData[STATIC_CASTER_KEY] = true;
  const walker = r.one('walker', new THREE.BoxGeometry(0.5, 1.8, 0.5), new THREE.MeshStandardMaterial(), 0, 2);
  const waving = new THREE.MeshStandardNodeMaterial();
  waving.positionNode = positionLocal.add(vec3(0.1, 0, 0));
  const flag = r.one('flag', new THREE.PlaneGeometry(1, 3, 1, 4), waving, 2, 1);
  return {
    crates, leaves, twigs, balls, numbered, pegs, post, walker, flag, scene,
    /** Things go round: in every frame some of them are elsewhere. */
    go(f: number): void {
      const x = 6 * Math.cos(f / 9), z = 3 * Math.sin(f / 9);
      walker.position.set(x, 1, z);
      walker.updateMatrixWorld(true);
      balls.put(0, -x, z);
      leaves.put(1, 4 + Math.sin(f / 5), 3);
      numbered.put(1, x, -z);
      pegs.put(1, 4, 1 + Math.sin(f / 6));
      flag.position.x = 2 + Math.cos(f / 7);
      flag.updateMatrixWorld(true);
      r.changes.movers = { ...NO_ONE, moved: [x, 1, z, 1.2, x, 1, -z, 0.7, -x, 1, z, 0.6, 4, 1, 3, 1.8, 2, 1, 1, 2.8, 4, 1, 1, 1.6] };
    },
  };
}

describe('the casters of lamps’ views, drawn past three', () => {
  beforeAll(() => void installInputRefresh());
  afterAll(() => setInputRefresh(false));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The same frames with every caster handed to three and with those known drawn past it: what each view held, and how many each drew. */
  const both = async (frames: number, act: (t: ReturnType<typeof furnish>, f: number, r: Room) => void) => {
    const run = async (flags: string) => {
      const r = await room(flags);
      const t = furnish(r);
      const out: string[][] = [];
      const counts: { three: number; past: number }[] = [];
      for (let f = 0; f < frames; f += 1) {
        t.go(f);
        act(t, f, r);
        const views = r.frame();
        out.push(held(views));
        counts.push({ three: byThree(views), past: views.flatMap((v) => v.past).length });
      }
      return { out, counts, r };
    };
    const three = await run('?casterPacks=off');
    vi.restoreAllMocks();
    const past = await run('');
    expect(three.r.atOnce()).toBeNull();
    expect(three.counts.every((c) => c.past === 0)).toBe(true);
    return { three, past };
  };

  it('are in each view what three draws into it, where they are in that frame, and three is handed none of them once they settled', async () => {
    const { three, past } = await both(90, () => undefined);
    for (const [f, views] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(views);
    const late = past.counts.slice(40);
    expect(late.reduce((n, c) => n + c.past, 0)).toBeGreaterThan(200);
    expect(late.every((c) => c.three === 0)).toBe(true);
    // Every kind of them is among those.
    for (const name of ['leaves', 'balls', 'walker', 'flag', 'numbered', 'pegs']) expect(three.out.slice(40).flat().some((v) => v.includes(name)), name).toBe(true);
  });

  it('go to three again, once, when they wear something else, have another shape or are turned inside out', async () => {
    const asked: Record<number, (t: ReturnType<typeof furnish>) => void> = {
      50: (t) => void (t.walker.material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide })),
      58: (t) => void (t.walker.geometry = new THREE.BoxGeometry(0.7, 1.8, 0.7)),
      66: (t) => void t.walker.scale.setX(-1),
      74: (t) => void ((t.leaves.batch.mesh.material as THREE.MeshStandardMaterial).map = cutOut(1).map),
      82: (t) => void (t.walker.castShadow = false),
    };
    const { three, past } = await both(94, (t, f) => {
      asked[f]?.(t);
      if (f === 66) t.walker.updateMatrixWorld(true);
    });
    for (const [f, views] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(views);
    const went = (f: number): number => past.counts.slice(f, f + 6).reduce((n, c) => n + c.three, 0);
    for (const f of [50, 58, 66, 74]) {
      expect(went(f), `after frame ${f}`).toBeGreaterThan(0);
      expect(past.counts[f + 7]!.three, `long after frame ${f}`).toBe(0);
    }
    expect(three.out.slice(84).flat().some((v) => v.includes('walker'))).toBe(false);
  });

  it('are the pieces of a wall that a view takes, as they are now, also once the wall is another draw', async () => {
    const run = async (flags: string) => {
      const r = await room(flags);
      const wood = new THREE.MeshStandardMaterial();
      const wall = r.wall('wall', new THREE.BoxGeometry(0.5, 2, 0.5), wood, [[-6, -1], [-3, 1], [2, 3], [6, -1], [4.5, 1], [-4, -2]]);
      const out: string[][] = [];
      const three: number[] = [];
      for (let f = 0; f < 60; f += 1) {
        // (It is built on and shot at: in each frame what stands is drawn again round where it changed.)
        const at = 3 + 2 * Math.sin(f);
        wall.put(2, at, 3);
        if (f >= 30) wall.draw.mesh.position.set(0, 0.5, 0);
        if (f === 40) wall.draw.mesh.userData = { ...wall.draw.mesh.userData };
        wall.draw.mesh.updateMatrix();
        wall.draw.mesh.updateMatrixWorld(true);
        r.changes.revision += 1;
        r.changes.spheres = [at, 1, 3, 2.5, -at, 1, -1, 2.5];
        const views = r.frame();
        out.push(held(views));
        three.push(byThree(views));
      }
      return { out, three };
    };
    const three = await run('?casterPacks=off');
    vi.restoreAllMocks();
    const past = await run('');
    for (const [f, views] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(views);
    const drawnIn = (views: readonly string[][], from: number, to: number): number => views.slice(from, to).filter((v) => v.some((view) => view.includes('wall'))).length;
    const ofThree = (from: number, to: number): number => past.three.slice(from, to).reduce((n, k) => n + k, 0);
    // (Its first draws are three's, and as many when it is marked otherwise.)
    for (const [from, to] of [[10, 40], [50, 60]] as const) {
      expect(drawnIn(three.out, from, to), `from frame ${from} on`).toBeGreaterThan(4);
      expect(ofThree(from, to), `from frame ${from} on`).toBe(0);
    }
    expect(ofThree(40, 50)).toBeGreaterThan(0);
  });

  it('are drawn whole where there is no room for all their copies, from then on past three with more room', async () => {
    const grid = Array.from({ length: 600 }, (_, i) => [(i % 30) * 0.4 - 6, Math.floor(i / 30) * 0.4 - 4] as const);
    let many: ReturnType<Room['batch']> | null = null;
    const { three, past } = await both(60, (_, f, r) => {
      if (f === 20) many = r.batch('many', new THREE.OctahedronGeometry(0.1), new THREE.MeshStandardMaterial(), grid);
      if (f >= 20) many!.put(0, 2 + f / 60, 2);
    });
    for (const [f, views] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(views);
    expect(past.counts.slice(50).every((c) => c.three === 0)).toBe(true);
    expect(three.out.slice(50).flat().some((v) => v.includes('many') && v.split(',').length > 100)).toBe(true);
  });

  it('are not drawn from what was destroyed, and are forgotten once no view takes them any more', async () => {
    const { three, past } = await both(60, (t, f) => {
      // (Three makes its buffers anew as it draws it again.)
      if (f === 45) t.walker.geometry.dispose();
      if (f !== 40) return;
      t.balls.batch.dispose();
      t.scene.remove(t.balls.batch.mesh);
      t.balls.batch.mesh.geometry.dispose();
    });
    for (const [f, views] of three.out.entries()) expect(past.out[f], `frame ${f}`).toEqual(views);
    expect(past.counts[55]!.three).toBe(0);
    const known = past.r.atOnce()!;
    const members = (known as unknown as { members: Map<THREE.Object3D, unknown> }).members;
    const before = members.size;
    for (let f = 60; members.size === before && f < 400; f += 1) {
      past.r.changes.movers = { ...NO_ONE, moved: [-4, 1, 0, 3] };
      past.r.frame();
    }
    expect([...members.keys()].map((o) => o.name)).not.toContain('balls');
    expect(members.size).toBe(before - 1);
    past.r.dispose();
  });

  it('are three’s alone where it keeps no draws', async () => {
    const card = await rendererWithoutCard();
    expect(CastersAtOnce.for(card.r)).toBeNull();
  });
});
