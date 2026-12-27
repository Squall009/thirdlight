/**
 * The one pointer → ray of the Scene view's tools (`aimAtPointer`): the
 * pointer's client position over its element's rectangle, the element's
 * offset on the page included, gives the ray through that point of the
 * camera's picture. And the click pick on it: the nearest entity under the
 * pointer that is shown and not locked, the ones in front of it skipped.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import type { ProjectedEntity } from '../session/projection';
import { lightGizmo } from './helper-shapes';
import { aimAtPointer, SceneQueries, type SceneQueriesHost } from './scene-queries';

function camera(): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
  c.position.set(1, 2, 3);
  c.lookAt(1, 2, -10);
  c.updateMatrixWorld(true);
  return c;
}

describe('aimAtPointer', () => {
  const rect = { left: 40, top: 30, width: 800, height: 400 };

  it('aims through the camera\'s middle from the rectangle\'s middle, wherever the element sits', () => {
    const r = new THREE.Raycaster();
    aimAtPointer(r, camera(), 440, 230, rect);
    expect(r.ray.origin.distanceTo(new THREE.Vector3(1, 2, 3))).toBeLessThan(1e-9);
    expect(r.ray.direction.distanceTo(new THREE.Vector3(0, 0, -1))).toBeLessThan(1e-9);
  });

  it('maps the rectangle\'s corners to the picture\'s corners (y down on screen is down in the picture)', () => {
    const c = camera();
    const r = new THREE.Raycaster();
    aimAtPointer(r, c, rect.left, rect.top, rect);
    const topLeft = new THREE.Vector3(-1, 1, 0.5).unproject(c).sub(c.position).normalize();
    expect(r.ray.direction.distanceTo(topLeft)).toBeLessThan(1e-9);
    aimAtPointer(r, c, rect.left + rect.width, rect.top + rect.height, rect);
    const bottomRight = new THREE.Vector3(1, -1, 0.5).unproject(c).sub(c.position).normalize();
    expect(r.ray.direction.distanceTo(bottomRight)).toBeLessThan(1e-9);
    expect(r.ray.direction.y).toBeLessThan(0);
  });

  it('is the formula every tool used: client over the rectangle, ×2 − 1, y flipped', () => {
    const c = camera();
    const a = new THREE.Raycaster();
    const b = new THREE.Raycaster();
    for (const [x, y] of [[123, 77], [40, 430], [839, 31], [500, 300]] as const) {
      aimAtPointer(a, c, x, y, rect);
      b.setFromCamera(new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1), c);
      expect(a.ray.direction.toArray()).toEqual(b.ray.direction.toArray());
      expect(a.ray.origin.toArray()).toEqual(b.ray.origin.toArray());
    }
  });
});

describe('a model\'s bounds for "Fit to model"', () => {
  it('are the world\'s round its place, or its own whichever way it is turned and however large it is', () => {
    // 0.5 m wide, 1 m tall, 2 m long, standing on its origin; turned a quarter and twice the size.
    const root = new THREE.Object3D();
    root.position.set(3, 1, -2);
    root.rotation.y = Math.PI / 2;
    root.scale.setScalar(2);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1, 2), new THREE.MeshBasicMaterial());
    mesh.position.set(0, 0.5, 0.25);
    root.add(mesh);
    root.updateMatrixWorld(true);
    const cow = { id: 'cow', kind: 'model', parentId: null, position: [3, 1, -2], rotation: root.quaternion.toArray(), scale: [2, 2, 2], components: {} };
    const host = { adapter: () => ({ entityObject: () => root, worldMatrix: (_id: string, out: THREE.Matrix4) => out.copy(root.matrixWorld) === out }), synced: new Map([['cow', cow]]), projected: () => [cow], overlay: new THREE.Group() } as unknown as SceneQueriesHost;
    const queries = new SceneQueries(host);
    const near = (b: { min: number[]; max: number[] } | null, min: number[], max: number[]): void => {
      b!.min.forEach((x, k) => expect(x).toBeCloseTo(min[k]!, 9));
      b!.max.forEach((x, k) => expect(x).toBeCloseTo(max[k]!, 9));
    };
    near(queries.modelBounds('cow'), [0.5 - 2, 0, -0.5], [0.5 + 2, 2, 0.5]);
    near(queries.modelBounds('cow', true), [-0.25, 0, 0.25 - 1], [0.25, 1, 0.25 + 1]);
  });
});

describe('an object whose models are on their way', () => {
  /** A guard with a vest and a rifle on it and a lamp: what is drawn, what could not be read, what is switched off. */
  function waits(drawn: readonly string[], failed: readonly string[] = [], off: readonly string[] = []): boolean {
    const model = (id: string, parentId: string | null): ProjectedEntity => ({ id, kind: 'model', parentId, components: { model: { asset: { assetId: `asset-${id}` } } } }) as unknown as ProjectedEntity;
    const all = [model('guard', null), model('vest', 'guard'), model('rifle', 'guard'), { id: 'lamp', kind: 'light', parentId: 'vest', components: { light: {} } } as unknown as ProjectedEntity, model('other', null)];
    const nodes = new Map(drawn.map((id) => [id, new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())]));
    const host = {
      adapter: () => ({ entityObject: (id: string) => nodes.get(id) ?? null, modelFailures: () => new Map(failed.map((id) => [`asset-${id}`, { code: 'asset_corrupt', message: '' }])) }),
      synced: new Map(all.map((e) => [e.id, e])),
      projected: () => all,
      flags: () => new Map(all.map((e) => [e.id, { active: !off.includes(e.id), locked: false }])),
      overlay: new THREE.Group(),
    } as unknown as SceneQueriesHost;
    return new SceneQueries(host).awaitsModels('guard');
  }

  it('waits until each of them is here, its own and those of the objects under it', () => {
    expect(waits([])).toBe(true);
    expect(waits(['rifle'])).toBe(true);
    expect(waits(['rifle', 'guard'])).toBe(true);
    expect(waits(['rifle', 'guard', 'vest'])).toBe(false);
  });

  it('waits for none that could not be read, and for none switched off', () => {
    expect(waits(['guard', 'vest'], ['rifle'])).toBe(false);
    expect(waits(['guard', 'rifle'], [], ['vest'])).toBe(false);
  });
});

describe('the Scene view\'s click pick', () => {
  type Flags = { active: boolean; locked: boolean };
  /** Boxes on the camera's axis, nearest first (1 m apart from 5 m out), each an entity's drawable. */
  function view(ids: readonly string[], flags: Record<string, Flags>, extra?: (scene: THREE.Scene) => void): { queries: SceneQueries; meshes: Map<string, THREE.Mesh> } {
    const scene = new THREE.Scene();
    extra?.(scene);
    const meshes = new Map<string, THREE.Mesh>();
    ids.forEach((id, i) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshBasicMaterial());
      m.position.set(0, 0, -5 - i);
      m.userData['entityId'] = id;
      scene.add(m);
      meshes.set(id, m);
    });
    scene.updateMatrixWorld(true);
    const cam = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
    cam.updateMatrixWorld(true);
    const host = {
      adapter: () => ({
        threeScene: () => scene,
        // An entity's node and everything hung on it (overlays included) are the entity's.
        entityOf: (o: THREE.Object3D) => {
          for (let n: THREE.Object3D | null = o; n !== null; n = n.parent) if (typeof n.userData['entityId'] === 'string') return n.userData['entityId'] as string;
          return null;
        },
      }),
      root: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }) }),
      camera: cam,
      overlay: new THREE.Group(),
      synced: new Map([...ids, ...Object.keys(flags)].map((id) => [id, {}])),
      projected: () => [],
      flags: () => new Map(Object.entries(flags)),
      isolation: { hits: (h: THREE.Intersection[]) => h },
      helpers: { capsuleAt: () => null },
      focus: () => new THREE.Vector3(),
      snapping: () => false,
    } as unknown as SceneQueriesHost;
    return { queries: new SceneQueries(host), meshes };
  }
  const shown = { active: true, locked: false };
  /** The client point (800 x 400 view, camera at the origin looking down -Z, 60 degrees high) over a world point. */
  const aimNear = (x: number, y: number, z: number): [number, number] => {
    const cam = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
    cam.updateMatrixWorld(true);
    const p = new THREE.Vector3(x, y, z).project(cam);
    return [(p.x + 1) * 400, (1 - p.y) * 200];
  };
  const middle = [400, 200] as const;

  it('picks the nearest entity under the pointer and says how far along the ray it was', () => {
    const { queries } = view(['near', 'far'], { near: shown, far: shown });
    expect(queries.pick(...middle)).toBe('near');
    expect(queries.pickedAt).toBeCloseTo(4.75, 6);
    expect(queries.pick(10, 10)).toBeNull();
    expect(queries.pickedAt).toBe(Infinity);
  });

  it('casts a ray from anywhere before the pointer aimed one, sprites in its way included', () => {
    const { queries, meshes } = view(['near'], { near: shown });
    const sprite = new THREE.Sprite();
    sprite.position.set(0, 3, -5);
    meshes.get('near')!.parent!.add(sprite);
    sprite.updateMatrixWorld(true);
    const hits = queries.castRay([0, 10, -5], [0, -1, 0], 20);
    expect(hits.at(-1)?.object).toBe(meshes.get('near'));
  });

  it('skips a locked entity and a hidden (inactive) one in front, and picks what is behind them', () => {
    const { queries } = view(['locked', 'hidden', 'behind'], { locked: { active: true, locked: true }, hidden: { active: false, locked: false }, behind: shown });
    expect(queries.pick(...middle)).toBe('behind');
    expect(queries.pickedAt).toBeCloseTo(6.75, 6);
    expect(queries.pickable('locked')).toBe(false);
    expect(queries.pickable('hidden')).toBe(false);
    // An entity with no flags of its own is pickable.
    expect(queries.pickable('unlisted')).toBe(true);
  });

  it('skips a drawable that is not drawn (visible off), and picks nothing when only unpickable ones are hit', () => {
    const a = view(['off', 'behind'], { off: shown, behind: shown });
    a.meshes.get('off')!.visible = false;
    expect(a.queries.pick(...middle)).toBe('behind');
    const b = view(['locked'], { locked: { active: true, locked: true } });
    expect(b.queries.pick(...middle)).toBeNull();
  });

  /** A point light 12 m out with a 10 m range, as the Scene view hangs it: its icon and its three range circles (one crosses the view's axis 2 m out). */
  function lamp(scene: THREE.Scene): void {
    const node = new THREE.Group();
    node.userData['entityId'] = 'lamp';
    node.position.set(0, 0, -12);
    node.add(new THREE.Sprite(new THREE.SpriteMaterial()));
    const circles = lightGizmo({ id: 'lamp', light: { type: 'point', range: 10 } } as unknown as ProjectedEntity);
    circles.userData['gizmo'] = 'light';
    node.add(circles);
    scene.add(node);
  }

  it('picks a light by its icon, never by its range circles: what stands inside the range is picked', () => {
    // A chair 5 m out, inside the lamp's range, behind the circle that crosses the view's axis 2 m out.
    const inRange = view(['chair'], { chair: shown, lamp: shown }, lamp);
    expect(inRange.queries.pick(...middle)).toBe('chair');
    expect(inRange.queries.pickedAt).toBeCloseTo(4.75, 6);
    // Near the circle but off the chair and the icon: nothing.
    expect(inRange.queries.pick(...aimNear(0, 0.6, -2))).toBeNull();
    // The icon picks the light.
    const alone = view([], { lamp: shown }, lamp);
    expect(alone.queries.pick(...middle)).toBe('lamp');
    expect(alone.queries.pickedAt).toBeGreaterThan(11);
  });
});
