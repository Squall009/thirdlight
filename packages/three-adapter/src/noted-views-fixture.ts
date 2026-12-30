/**
 * Test-only: what a renderer without a graphics card draws into each of its views, whoever drew it: three, or what draws
 * past it (`casters-at-once.ts`), every object by its name and where it stands by the numbers the card was given. With
 * it, the things to draw: single objects, batches, and pieces of a wall.
 */
import * as THREE from 'three/webgpu';

import { createAttributeInstancedMesh, INSTANCE_MATRIX_FLOATS } from './attribute-instancing';
import { recordsBundles, rendererWithoutCard, type NotedBuffer, type PassedDraw } from './cardless-renderer-fixture';
import { installKeptDraws, keptDrawsOf } from './kept-draws';
import { castByPass } from './pass-casters';
import { setCasterBoundsTest, type CasterRegionTest } from './shadow-casters';
import { PieceCasters } from './voxel-piece-casters';
import { PieceDraw } from './voxel-piece-draw';
import { PIECE_DATA_FLOATS } from './voxel-trim-u';

/** A view as the card was given it: what it is drawn into and which part of that (and the part of it alone that it can write), what three drew into it and what was drawn past three. */
export interface View {
  readonly into: THREE.RenderTarget | null;
  readonly tile: string;
  readonly three: string[];
  readonly past: string[];
}

/** What each view holds, whoever drew it. (A render that was handed something none of which is there draws nothing, and one more what the view begins with.) */
export const held = (views: readonly View[]): string[] => views.filter((v) => v.three.length + v.past.length > 0).map(({ tile, three, past }) => `${tile} | ${[...three, ...past].sort().join(' | ')}`);

/** How many draws of `views` were three's, but what the views begin with. */
export const byThree = (views: readonly View[]): number => views.flatMap((v) => v.three).filter((n) => n !== UNDER).length;

/** What a view begins with is called so in it. */
export const UNDER = 'quad';

const at = (x: number, y: number, z: number): string => [x, y, z].map((v) => v.toFixed(2)).join(' ');
const copies = (name: string, from: Float32Array, first: number, n: number): string => `${name} ${Array.from({ length: n }, (_, i) => at(...(from.slice((first + i) * INSTANCE_MATRIX_FLOATS + 12).slice(0, 3) as unknown as [number, number, number]))).join(', ')}`;

/**
 * A renderer without a card whose views of `scene` are noted. `under`: how the draws are called that a view begins with;
 * `counted`: what is drawn by programs that count their copies: of those the first has to be number 0, as three has it.
 */
export async function notedViews(scene: THREE.Scene, under: RegExp, counted: readonly string[]) {
  const card = await rendererWithoutCard();
  const passed: PassedDraw[] = [];
  recordsBundles(card, passed);
  installKeptDraws(card.r as never);
  // (What three draws is noted where it makes its draws.)
  keptDrawsOf(card.r)!.direct = false;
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
  /** What was drawn past three since the last look goes to the view at hand. */
  const takePassed = (): void => {
    for (const { numbers, vertices, from, indexed } of passed.splice(0)) {
      const name = vertices.map((v) => owners.get(v)).find((n) => n !== undefined)!;
      const shared = vertices.find((v) => v.label === 'casters');
      if (vertices.some((v) => v.gone)) throw new Error(`${name} is drawn from what is gone`);
      const [, n, , first] = indexed ? [numbers[0]!, numbers[1]!, numbers[2]!, numbers[4]!] : [numbers[0]!, numbers[1]!, numbers[2]!, numbers[3]!];
      // (A program that counts its copies finds the first of them to be number 0, as three has it.)
      if (counted.includes(name) && first !== 0) throw new Error(`${name} begins at copy ${first}`);
      views.at(-1)!.past.push(shared === undefined ? single(singles.get(name)!) : copies(name, new Float32Array(shared.data.buffer, from[vertices.indexOf(shared)]), first, n));
    }
  };
  Object.assign(backend, {
    beginRender: (c: { renderTarget: THREE.RenderTarget | null; scissorValue: THREE.Vector4; viewportValue: THREE.Vector4; activeCubeFace: number }) => {
      takePassed();
      views.push({ into: c.renderTarget, tile: `${c.activeCubeFace}: ${c.viewportValue.toArray().join(' ')} in ${c.scissorValue.toArray().join(' ')}`, three: [], past: [] });
      begin(c);
    },
    draw: (o: { object: THREE.Mesh; geometry: THREE.InstancedBufferGeometry }) => {
      const name = o.object.name.replace(':casters', '');
      if (under.test(name)) return void views.at(-1)!.three.push(UNDER);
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
  return {
    card,
    /** One frame of `draw`: the views it drew. */
    frame(draw: () => void): View[] {
      views.length = 0;
      learn();
      draw();
      takePassed();
      return [...views];
    },
    things: {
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
      /** A batch of what stands at `places`. */
      batch(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, places: readonly (readonly [number, number])[]) {
        const batch = createAttributeInstancedMesh(geometry, material, places.length);
        batch.mesh.name = name;
        const members = places.map(() => Object.assign(new THREE.Mesh(geometry, material), { castShadow: true }));
        const put = (i: number, x: number, z: number): void => {
          members[i]!.position.set(x, 1, z);
          members[i]!.updateMatrixWorld(true);
          members[i]!.matrixWorld.toArray(batch.array, i * INSTANCE_MATRIX_FLOATS);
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
      /** The pieces of a wall, each at one of `places`: a draw that picks what a map takes of it by itself. */
      wall(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, places: readonly (readonly [number, number])[]) {
        const draw = new PieceDraw(geometry, material, places.length, { viewCount: () => null }, true);
        const runs = places.map(() => ({ slot: draw.take(1), n: 1 }));
        const spheres = places.map(([x, z]) => new THREE.Sphere(new THREE.Vector3(x, 1, z), 1));
        const put = (i: number, x: number, z: number): void => {
          spheres[i]!.center.set(x, 1, z);
          draw.put(runs[i]!.slot, 1, new Float32Array(new THREE.Matrix4().makeTranslation(x, 1, z).elements), new Float32Array(PIECE_DATA_FLOATS), new Float32Array([x, 1, z, 1]));
        };
        places.forEach(([x, z], i) => put(i, x, z));
        draw.mesh.name = name;
        Object.assign(draw.mesh, { castShadow: true, frustumCulled: false });
        draw.mesh.updateMatrixWorld(true);
        // (As its kind has it: what a pass takes stays the same until the next pass asks.)
        let asked: CasterRegionTest | null | undefined;
        let near: typeof runs = [];
        const casters = new PieceCasters(draw, geometry, (camera, meets) => {
          const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
          if (asked !== meets || meets === null) near = runs.filter((_, i) => frustum.intersectsSphere(spheres[i]!) && (meets === null || meets(spheres[i]!)));
          asked = meets;
          return near;
        });
        setCasterBoundsTest(draw.mesh, (meets) => spheres.some(meets));
        scene.add(draw.mesh);
        return { draw, put, casters };
      },
    },
  };
}
