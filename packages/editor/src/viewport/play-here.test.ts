/** Where "Play from here" puts the player: the ground under the pointer or in the middle of the view, drawn or of a voxel world. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { groundOnRay, PlayHere, type MetSurface, type PlayHereHost } from './play-here';

type V3 = readonly [number, number, number];

describe('the ground a look along a ray means', () => {
  const asked: { origin: V3; dir: V3; reach: number }[] = [];
  const answers = (...met: (MetSurface | null)[]) => async (origin: V3, dir: V3, reach: number): Promise<MetSurface | null> => {
    asked.push({ origin, dir, reach });
    return met[asked.length - 1] ?? null;
  };
  const surface = (point: V3, normal: V3): MetSurface => ({ point, normal, owner: null });

  it('is what the ray meets when a character can stand on it, a slope included', async () => {
    asked.length = 0;
    const slope = surface([3, 1, 0], [0.7, 0.71, 0]);
    expect(await groundOnRay(answers(slope), [0, 5, 0], [1, -1, 0], 50)).toBe(slope);
    expect(asked).toHaveLength(1);
  });

  it('is the floor in front of a wall it meets, looked for straight down', async () => {
    asked.length = 0;
    const floor = surface([2.5, 0, 0], [0, 1, 0]);
    expect(await groundOnRay(answers(surface([3, 2, 0], [-1, 0, 0]), floor), [0, 2, 0], [1, 0, 0], 50)).toBe(floor);
    expect(asked[1]).toMatchObject({ origin: [2.5, 2, 0], dir: [0, -1, 0] });
  });

  it('is nothing where the ray meets nothing', async () => {
    asked.length = 0;
    expect(await groundOnRay(answers(null), [0, 5, 0], [0, 1, 0], 50)).toBeNull();
    expect(asked).toHaveLength(1);
  });
});

/** A view 800 x 400 over a scene of `floor` (a slab with its top at y = 0) and what else is given, seen from (0, 10, 10) looking at (0, 0, 0). */
function view(more: Partial<PlayHereHost> & { land?: { t: number; normal: V3; grid?: number; notBelow?: boolean } | null; floor?: boolean } = {}) {
  const camera = new THREE.PerspectiveCamera(50, 2, 0.1, 1000);
  camera.position.set(0, 10, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  const slab = new THREE.Mesh(new THREE.BoxGeometry(100, 1, 100));
  slab.position.y = -0.5;
  slab.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster();
  const { land = null, floor = true, ...host } = more;
  const lands: number[] = [];
  const here = new PlayHere({
    camera,
    root: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }) }) as HTMLElement,
    queries: {
      raycaster,
      castRay: (origin: V3, dir: V3, far: number) => {
        raycaster.set(new THREE.Vector3(...origin), new THREE.Vector3(...dir));
        raycaster.far = far;
        return floor ? raycaster.intersectObject(slab) : [];
      },
    } as never,
    voxels: () =>
      ({
        pickHit: (_o: THREE.Vector3, d: THREE.Vector3, reach: number) => {
          lands.push(reach);
          return Promise.resolve(land === null || land.t > reach || (land.notBelow === true && d.y === -1) ? null : { world: 'land', grid: land.grid ?? 0, t: land.t, cell: [0, 0, 0], normal: land.normal, record: 1 });
        },
        // A house turned a quarter about the vertical.
        mapInput: () => ({ extent: null, structures: [{ id: 'house', world: 'land', box: null, place: { gridId: 7, position: [5, 0, 0], yawRad: Math.PI / 2 } }], plantTiles: [] }),
      }) as never,
    synced: new Map([['ground', { id: 'ground', components: { voxelWorld: { world: 'land' } } }]]) as never,
    entityOf: () => 'slab',
    focus: () => new THREE.Vector3(0, 0, 0),
    pointer: () => null,
    elsewhere: () => null,
    ...host,
  });
  return { here, lands };
}
const rounded = (p: { position: readonly number[]; yaw?: number; owner: string | null } | { refused: string }) => ('refused' in p ? p : { ...p, position: p.position.map((v) => Math.round(v * 100) / 100 + 0), ...(p.yaw !== undefined ? { yaw: Math.round(p.yaw) } : {}) });

describe('the place Play starts at', () => {
  it('is the ground in the middle of the view, facing the way the view looks', async () => {
    expect(rounded(await view().here.find(null))).toEqual({ position: [0, 0, 0], yaw: 180, owner: 'slab' });
  });

  it('is under the pointer while it is over the view, and at the point given before both', async () => {
    const { here } = view({ pointer: () => ({ x: 600, y: 200 }) });
    const under = rounded(await here.find(null)) as { position: number[] };
    expect(under.position[0]).toBeGreaterThan(3);
    const asked = rounded(await here.find({ x: 200, y: 200 })) as { position: number[] };
    expect(asked.position[0]).toBeLessThan(-3);
  });

  it('is on the nearer of what is drawn and the voxel land, and says whose it is', async () => {
    const land = view({ land: { t: 5, normal: [0, 1, 0] } });
    expect(rounded(await land.here.find(null))).toEqual({ position: [0, 6.46, 6.46], yaw: 180, owner: 'ground' });
    expect(rounded(await view({ land: { t: 500, normal: [0, 1, 0] } }).here.find(null))).toMatchObject({ position: [0, 0, 0], owner: 'slab' });
  });

  it("reads a structure's wall in the world: the floor is looked for on its outer side", async () => {
    // Its own +x faces the world's -z here, so a stop on that face is a wall facing away; the slab under it is the floor.
    const wall = view({ land: { t: 5, normal: [1, 0, 0], grid: 7, notBelow: true } });
    expect(rounded(await wall.here.find(null))).toEqual({ position: [0, 0, 5.96], yaw: 180, owner: 'slab' });
  });

  it('is below the point the view turns about when neither the pointer nor the middle meets ground', async () => {
    const { here, lands } = view({ floor: false, pointer: () => ({ x: 400, y: 10 }), land: null });
    expect(await here.find(null)).toEqual({ refused: 'there is nothing to stand on there' });
    // The pointer as far as the view reaches, the middle twice as far as what it looks at, then straight down.
    expect(lands.map(Math.round)).toEqual([1000, 28, 500]);
  });

  it('is the point of the plane itself in a scene that has one: the player drops from it', async () => {
    const { here, lands } = view();
    expect(rounded(await here.find({ x: 400, y: 200 }, { axis: 'z', origin: 5 }))).toEqual({ position: [0, 5, 5], owner: null });
    expect(await here.find(null, { axis: 'z', origin: 20 })).toMatchObject({ refused: expect.stringContaining('plane') });
    expect(lands).toEqual([]);
  });

  it('is refused where the view shows no level', async () => {
    expect(await view({ elsewhere: () => 'the world map is open' }).here.find(null)).toEqual({ refused: 'the world map is open' });
  });
});

describe('the place something new is put', () => {
  it('is what the view looks at, whole millimetres of it', async () => {
    expect(await view().here.spot()).toEqual([0, 0, 0]);
    expect(await view({ land: { t: 5.00004, normal: [0, 1, 0] } }).here.spot()).toEqual([0, 6.464, 6.464]);
    expect(await view().here.spot({ axis: 'z', origin: 5 })).toEqual([0, 5, 5]);
  });

  it('is on the empty ground there while nothing is built', async () => {
    const above = { floor: false, focus: () => new THREE.Vector3(0, 0.5, 0.5) };
    expect(await view(above).here.spot()).toEqual([0, 0, 0]);
  });

  it('is what the view turns about when even that is far off, and where the view shows no level', async () => {
    const near = { floor: false, focus: () => new THREE.Vector3(0, 8, 8) };
    expect(await view(near).here.spot()).toEqual([0, 8, 8]);
    expect(await view({ floor: false, focus: () => new THREE.Vector3(1, 2, 3) }).here.spot({ axis: 'z', origin: 20 })).toEqual([1, 2, 3]);
  });
});
