/**
 * Lamps' views whose casters are drawn past three: each view holds what it holds when three draws every one of them, from
 * where things are in that frame. The real atlas over three's own renderer; the graphics card only notes.
 */
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';
import { positionLocal, vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAttributeInstancedMesh, INSTANCE_MATRIX_FLOATS } from './attribute-instancing';
import { recordsBundles, rendererWithoutCard, type NotedBuffer, type PassedDraw } from './cardless-renderer-fixture';
import { CastersAtOnce } from './casters-at-once';
import { ClusterLights } from './cluster-build';
import { installKeptDraws, keptDrawsOf } from './kept-draws';
import { staticDrawsFrame } from './material-looks';
import { setInputRefresh } from './node-inputs';
import { castByPass } from './pass-casters';
import { AdapterShadowAtlas, type AtlasLight } from './shadow-atlas-draw';
import { STATIC_CASTER_KEY } from './shadow-casters';
import { installInputRefresh } from './static-draws';

const NO_ONE = { changed: [], changedBy: [], shown: [], moved: [], movedBy: [], still: [], relevelled: [] };

/** A view as the card was given it: where it lies, what three drew into it and what was drawn past three, each with where it stands. */
interface View {
  readonly tile: string;
  readonly three: string[];
  readonly past: string[];
}

const at = (x: number, y: number, z: number): string => [x, y, z].map((v) => v.toFixed(2)).join(' ');

/** A room with a lamp at each end, seen from between them; `flags`: the page's address. */
async function room(flags: string) {
  vi.stubGlobal('location', { search: flags });
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000 / 60));
  const card = await rendererWithoutCard();
  const passed: PassedDraw[] = [];
  recordsBundles(card, passed);
  installKeptDraws(card.r as never);
  // (What three draws is noted where it makes its draws.)
  keptDrawsOf(card.r)!.direct = false;
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const views: View[] = [];
  const backend = card.r.backend as unknown as Record<string, (...args: never[]) => unknown> & { get(o: object): { buffer?: NotedBuffer } };
  /** The names of the objects drawn from a buffer of positions. */
  const owners = new Map<unknown, string>();
  /** The numbers last sent of each group of a draw's own. */
  const sent = new Map<object, string>();
  const updateBinding = backend['updateBinding']!.bind(backend) as (b: object) => void;
  Object.assign(backend, {
    updateBinding: (b: { buffer?: Float32Array }) => {
      if (b.buffer !== undefined) sent.set(b, String([...b.buffer]));
      updateBinding(b);
    },
  });
  const begin = backend['beginRender']!.bind(backend) as (c: object) => void;
  const singles = new Map<string, THREE.Mesh>();
  /** Whether what was sent for some draw says that `o` stands where it is. */
  const isSent = (o: THREE.Object3D): boolean => [...sent.values()].some((values) => values.includes(String([...new Float32Array(o.matrixWorld.elements)])));
  const single = (o: THREE.Mesh): string => `${o.name} ${isSent(o) ? at(...o.getWorldPosition(new THREE.Vector3()).toArray()) : 'elsewhere'}`;
  const copies = (name: string, from: Float32Array, first: number, n: number): string => `${name} ${Array.from({ length: n }, (_, i) => at(...(from.slice((first + i) * INSTANCE_MATRIX_FLOATS + 12).slice(0, 3) as unknown as [number, number, number]))).sort().join(', ')}`;
  /** What was drawn past three since the last look goes to the view at hand. */
  const takePassed = (): void => {
    for (const { numbers, vertices, indexed } of passed.splice(0)) {
      const name = vertices.map((v) => owners.get(v)).find((n) => n !== undefined)!;
      const shared = vertices.find((v) => v.label === 'casters');
      expect(vertices.some((v) => v.gone)).toBe(false);
      const [, n, , from] = indexed ? [numbers[0]!, numbers[1]!, numbers[2]!, numbers[4]!] : [numbers[0]!, numbers[1]!, numbers[2]!, numbers[3]!];
      views.at(-1)!.past.push(shared === undefined ? single(singles.get(name)!) : copies(name, new Float32Array(shared.data.buffer), from, n));
    }
  };
  Object.assign(backend, {
    beginRender: (c: { scissorValue: THREE.Vector4; viewportValue: THREE.Vector4; activeCubeFace: number }) => {
      takePassed();
      views.push({ tile: `${c.activeCubeFace}: ${c.viewportValue.toArray().join(' ')}`, three: [], past: [] });
      begin(c);
    },
    draw: (o: { object: THREE.Mesh; geometry: THREE.InstancedBufferGeometry }) => {
      const name = o.object.name.replace(':casters', '');
      if (name.startsWith('shadow atlas')) return void views.at(-1)!.three.push('quad');
      const column = Object.values(o.geometry.attributes).find((a) => (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) as THREE.InterleavedBufferAttribute | undefined;
      views.at(-1)!.three.push(column === undefined ? single(o.object) : copies(name, column.data.array as Float32Array, 0, o.geometry.instanceCount));
    },
  });
  /** Which buffer holds the positions of what is called so, once the card has it. */
  const learn = (): void => {
    scene.traverse((o) => {
      const position = (o as THREE.Mesh).isMesh === true ? backend.get((o as THREE.Mesh).geometry.attributes['position']!).buffer : undefined;
      if (position !== undefined) owners.set(position, o.name);
    });
  };
  const changes = { movers: NO_ONE as { [K in keyof typeof NO_ONE]: number[] }, spheres: [] as number[] };
  const atlas = new AdapterShadowAtlas({ movers: () => changes.movers, staticRevision: () => 0, staticChanges: () => ({ spheres: changes.spheres, levels: [], all: false }) }, 1024);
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
    /** One object of its own. */
    one(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, x: number, z: number): THREE.Mesh {
      const m = new THREE.Mesh(geometry, material);
      m.name = name;
      m.castShadow = true;
      m.position.set(x, 1, z);
      m.updateMatrixWorld(true);
      singles.set(name, m);
      scene.add(m);
      return m;
    },
    /** A batch of `places`. */
    batch(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, places: readonly (readonly [number, number])[]) {
      const batch = createAttributeInstancedMesh(geometry, material, places.length);
      batch.mesh.name = name;
      const members = places.map(() => new THREE.Object3D());
      const put = (i: number, x: number, z: number): void => {
        new THREE.Matrix4().makeTranslation(x, 1, z).toArray(batch.array, i * INSTANCE_MATRIX_FLOATS);
        batch.markChanged();
      };
      places.forEach(([x, z], i) => put(i, x, z));
      batch.count = places.length;
      batch.markChanged();
      batch.mesh.castShadow = true;
      batch.mesh.updateMatrixWorld(true);
      castByPass(batch, geometry, (i) => members[i]);
      scene.add(batch.mesh);
      return { batch, put, members };
    },
    /** One frame: the views it drew. */
    frame(): View[] {
      staticDrawsFrame(card.r);
      (card.r as unknown as { _nodes: { nodeFrame: { frameId: number } } })._nodes.nodeFrame.frameId += 1;
      views.length = 0;
      learn();
      atlas.prepare(card.r as never, { setAtlas: () => undefined } as never, [camera], lights, input);
      atlas.draw(card.r as never, scene, camera);
      takePassed();
      return [...views];
    },
    dispose: () => atlas.dispose(),
  };
}

type Room = Awaited<ReturnType<typeof room>>;

/** What each view holds, whoever drew it. */
const held = (views: readonly View[]): string[] => views.map(({ tile, three, past }) => `${tile} | ${[...three, ...past].sort().join(' | ')}`);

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
  const post = r.one('post', new THREE.CylinderGeometry(0.2, 0.2, 2), wood, -1, 1);
  post.userData[STATIC_CASTER_KEY] = true;
  const walker = r.one('walker', new THREE.BoxGeometry(0.5, 1.8, 0.5), new THREE.MeshStandardMaterial(), 0, 2);
  const waving = new THREE.MeshStandardNodeMaterial();
  waving.positionNode = positionLocal.add(vec3(0.1, 0, 0));
  const flag = r.one('flag', new THREE.PlaneGeometry(1, 3, 1, 4), waving, 2, 1);
  return {
    crates, leaves, twigs, balls, post, walker, flag, scene,
    /** Things go round: in every frame some of them are elsewhere. */
    go(f: number): void {
      const x = 6 * Math.cos(f / 9), z = 3 * Math.sin(f / 9);
      walker.position.set(x, 1, z);
      walker.updateMatrixWorld(true);
      balls.put(0, -x, z);
      leaves.put(1, 4 + Math.sin(f / 5), 3);
      flag.position.x = 2 + Math.cos(f / 7);
      flag.updateMatrixWorld(true);
      r.changes.movers = { ...NO_ONE, moved: [x, 1, z, 1.2, -x, 1, z, 0.6, 4, 1, 3, 1.8, 2, 1, 1, 2.8] };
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
        counts.push({ three: views.flatMap((v) => v.three).filter((n) => n !== 'quad').length, past: views.flatMap((v) => v.past).length });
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
    for (const name of ['leaves', 'balls', 'walker', 'flag']) expect(three.out.slice(40).flat().some((v) => v.includes(name)), name).toBe(true);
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
