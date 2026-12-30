/**
 * Pictures of effects drawn together: which may be, what the graphics card is told of each, and that a run has its
 * systems in the order the picture draws them in.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { BLOCK, LIST_BLOCKS, ROW_WORDS, RUN_FLAG, RUN_TEXTURES } from './effect-run-nodes';
import { EffectRuns, setEffectBillboard, type EffectBillboard } from './effect-runs';
import { EffectDrawValues } from './effects-share';
import type { N } from './effects-tsl';
import { STAND_INS_KEY } from './first-draws';
import { TransparentRuns } from './transparent-runs';
import { DRAWN_WITHIN_KEY } from './vertex-reach';

const TSL: N = TSLTyped;
const particles = TSL.instancedArray(64, 'vec4');
const order = TSL.instancedArray(64, 'uint');

const image = (): THREE.Texture => new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.UVMapping, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, THREE.LinearFilter, THREE.LinearFilter);

/** A system's draw at `x`, `z` metres away, one metre wide. */
function smoke(x: number, z: number, of: Partial<EffectBillboard> & { readonly first?: number } = {}): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true }));
  const box = new THREE.Box3(new THREE.Vector3(x - 0.5, 0, -z - 0.5), new THREE.Vector3(x + 0.5, 1, -z + 0.5));
  mesh.geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
  mesh.userData[DRAWN_WITHIN_KEY] = box;
  const values = new EffectDrawValues();
  values.first = of.first ?? 0;
  values.firstOfOrder = of.stored?.order?.first ?? 0;
  setEffectBillboard(mesh, { values, stored: { state: { node: particles, first: values.first }, order: null }, capacity: 20, flags: 0, soft: false, texture: null, ...of });
  return mesh;
}

function eye(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 500);
  camera.position.set(0, 0.5, 0);
  camera.updateMatrixWorld();
  return camera;
}

interface Tables {
  readonly rows: THREE.BufferAttribute;
  readonly list: THREE.BufferAttribute;
}

function arranged(runs: EffectRuns, things: readonly THREE.Object3D[]): THREE.Mesh[] {
  const list = [...things];
  new TransparentRuns(runs).arrange(list, [], eye());
  return list as THREE.Mesh[];
}

/** The rows a run draws, a block each, by where their particles begin. */
function blocks(runs: EffectRuns, run: THREE.Mesh): [number, number][] {
  const { rows, list } = runs as unknown as Tables;
  const { start, count } = run.geometry.drawRange;
  const index = run.geometry.index!;
  const out: [number, number][] = [];
  for (let i = start; i < start + count; i += BLOCK * 6) {
    const word = list.array[Math.floor(index.getX(i) / 4 / BLOCK)]!;
    out.push([rows.array[(word & 0xffff) * ROW_WORDS + 20]!, word >>> 16]);
  }
  return out;
}

describe('effects drawn together', () => {
  it('has the systems of a run in the order the picture draws them, a block of particles after another', () => {
    const runs = new EffectRuns();
    const things = [smoke(0, 10, { first: 100 }), smoke(0, 30, { first: 300 }), smoke(0, 20, { first: 200, capacity: 16 })];
    const [run, ...rest] = arranged(runs, things);
    expect(rest).toEqual([]);
    expect(blocks(runs, run!)).toEqual([[300, 0], [300, 1], [200, 0], [100, 0], [100, 1]]);
    expect((run!.userData[STAND_INS_KEY] as () => unknown)()).toEqual([things[1], things[2], things[0]]);
    expect(run!.geometry.boundingSphere!.center).toEqual(things[1]!.geometry.boundingSphere!.center);
  });

  it('draws what stands between two of them between them', () => {
    const runs = new EffectRuns();
    const things = [smoke(0, 10, { first: 100 }), smoke(0, 12, { first: 120 }), smoke(0, 30, { first: 300 }), smoke(0, 32, { first: 320 }), smoke(0, 20)];
    setEffectBillboard(things[4]!, null);
    // (The list has them the nearest first: three puts it in order.)
    const [near, between, far] = arranged(runs, things);
    expect(between).toBe(things[4]);
    expect(blocks(runs, far!).map((b) => b[0])).toEqual([320, 320, 300, 300]);
    expect(blocks(runs, near!).map((b) => b[0])).toEqual([120, 120, 100, 100]);
  });

  it('tells how each is drawn, and sends only what changed', () => {
    const runs = new EffectRuns();
    const t = image();
    const things = [smoke(0, 10, { flags: RUN_FLAG.lit, texture: t, soft: true }), smoke(0, 20, { flags: RUN_FLAG.additive, stored: { state: { node: particles, first: 0 }, order: { node: order, first: 7 } } })];
    arranged(runs, things);
    const { rows, list } = runs as unknown as Tables;
    expect([rows.array[19], rows.array[ROW_WORDS + 19]]).toEqual([RUN_FLAG.additive | RUN_FLAG.ordered, RUN_FLAG.lit | RUN_FLAG.soft | RUN_FLAG.texture]);
    expect(rows.array[21]).toBe(7);
    const sent = [rows.version, list.version];
    arranged(runs, things);
    expect([rows.version, list.version]).toEqual(sent);
    setEffectBillboard(things[1]!, null);
    arranged(runs, [...things, smoke(0, 20)]);
    expect(rows.version).toBeGreaterThan(sent[0]!);
    expect(list.version).toBe(sent[1]);
  });

  it('leaves alone what it has no room for, and what another view would leave out', () => {
    const runs = new EffectRuns();
    const many = Array.from({ length: RUN_TEXTURES + 1 }, (_, i) => smoke(0, 10 + i, { texture: image() }));
    expect(arranged(runs, many).length).toBe(2);
    const large = [smoke(0, 10), smoke(0, 11), smoke(0, 12, { capacity: LIST_BLOCKS * BLOCK })];
    expect(arranged(runs, large)).toContain(large[2]);
    const hidden = [smoke(0, 10), smoke(0, 11)];
    hidden[0]!.layers.set(1);
    expect(arranged(runs, hidden).length).toBe(2);
  });

  it('makes its draws anew when its program has to read more, and has room for more corners than it began with', () => {
    const runs = new EffectRuns();
    const things = [smoke(0, 10), smoke(0, 20)];
    const [plain] = arranged(runs, things);
    expect(arranged(runs, things)).toEqual([plain]);
    const [soft] = arranged(runs, [...things, smoke(0, 30, { soft: true })]);
    expect(soft).not.toBe(plain);
    expect(soft!.material).not.toBe(plain!.material);
    const [big] = arranged(runs, [...things, smoke(0, 30, { capacity: 9000 })]);
    expect(big!.geometry.index!.count).toBeGreaterThanOrEqual(9040 * 6);
    runs.dispose();
  });
});
