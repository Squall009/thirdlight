import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DISTANCE_BRICK_SAMPLES, encodeFarLightTile, farLightCode, farLightFileName, farLightKey, farLightTile, type FarBricks, type FarLightBake, type FarLightManifest, type FarLightSource, type MipNode } from '@thirdlight/voxel';

import { bakeFor, shownPresetOf, FarBakedLight, FarLightUniforms, type ShownLook } from './voxel-far-baked-light';
import type { FarBrickAtlas } from './voxel-far-bricks';
import type { VoxelGridRenderer } from './voxel-grid-store';

const SIDE = 4;
const SUN = [0, 1, 0] as const;
const NOW = { dir: SUN, colour: [1, 1, 1], casts: true };
const DAY: ShownLook = { sceneId: 'main', presetId: 'day' };
const NIGHT: ShownLook = { sceneId: 'main', presetId: 'night' };

/** A node with bricks at places 0 (cells 0,0,0) and 63 (3,3,3); `mark` changes what it is made of. */
function bricksOf(mark = 0): FarBricks {
  const bricks = new Int16Array(SIDE ** 3).fill(-1);
  bricks[0] = 0;
  bricks[63] = 1;
  return { side: SIDE, bricks, samples: new Uint8Array(DISTANCE_BRICK_SAMPLES * 2).fill(mark) } as unknown as FarBricks;
}

function bake(id: string, presetId: string, nodes: readonly MipNode[], sun: FarLightBake['sun'] = [0, 1, 0]): FarLightBake {
  const files = [...new Set(nodes.map((n) => farLightFileName(id, farLightTile(n))))].map((name) => ({ name, nodes: 1, bytes: 1 }));
  return { id, sceneId: 'main', presetId, sun, max: 3, createdAt: '', revision: 1, millis: 1, files };
}

/** A source of bakes of these nodes, their first brick lit and the second dark; `reads`: the files asked for. */
function world(bakes: readonly FarLightBake[], nodes: readonly MipNode[], key = farLightKey(bricksOf())) {
  const reads: string[] = [];
  const light = new Uint8Array(DISTANCE_BRICK_SAMPLES * 2 * 4);
  light.fill(9, 0, DISTANCE_BRICK_SAMPLES * 4);
  const source: FarLightSource = {
    manifest: () => Promise.resolve({ version: 1, worldId: 'w', bakes } as unknown as FarLightManifest),
    file: (name) => {
      reads.push(name);
      const of = nodes.filter((n) => bakes.some((b) => farLightFileName(b.id, farLightTile(n)) === name));
      return Promise.resolve(of.length === 0 ? null : encodeFarLightTile(of[0]!.level, of.map((n) => ({ nx: n.nx, ny: n.ny, nz: n.nz, key, bricks: bricksOf().bricks, light })), (b) => b));
    },
  };
  return { source, reads };
}

/** The light over an atlas that keeps what is written: pages by their node, light regions held. */
function drawn() {
  const pages = new Map<string, Uint8Array>();
  const regions = new Set<THREE.Vector3>();
  let made = 0;
  const atlas = {
    addLight: () => {
      const r = new THREE.Vector3(9 * ++made, 0, 0);
      regions.add(r);
      return r;
    },
    removeLight: (r: THREE.Vector3) => void regions.delete(r),
    writeLightPage: (_r: unknown, at: THREE.Vector3, table: Uint8Array) => void pages.set(`${at.x}`, table),
  } as unknown as FarBrickAtlas;
  const at = new Map<string, THREE.Vector3>();
  const light = new FarBakedLight({ atlas: () => atlas, renderer: () => ({}) as VoxelGridRenderer, page: (k) => at.get(k), colours: () => Promise.resolve(null) }, new FarLightUniforms(), (b) => Promise.resolve(b));
  let now = 0;
  return {
    light,
    regions,
    add: (key: string, n: MipNode, b = bricksOf()) => {
      at.set(key, new THREE.Vector3(at.size, 0, 0));
      light.add(key, n, b);
    },
    page: (key: string) => pages.get(`${at.get(key)!.x}`),
    /** Frames 100 ms apart, the reads between them landing. */
    run: async (look: ShownLook | null, frames = 12, sun: Parameters<FarBakedLight['frame']>[1] = NOW) => {
      let more = false;
      for (let i = 0; i < frames; i++) {
        more = light.frame(look, sun, (now += 100));
        await new Promise((r) => setTimeout(r, 1));
      }
      return more;
    },
  };
}

const L2: MipNode = { level: 2, nx: 5, ny: 1, nz: 3 };

describe('the far field’s baked light on the page', () => {
  it('takes the bake of the look shown whole, with its sun within three degrees', () => {
    const m = { version: 1, worldId: 'w', bakes: [bake('0000000a', '', []), bake('0000000b', 'day', []), bake('0000000c', 'night', [], null)] } as unknown as FarLightManifest;
    expect(bakeFor(m, DAY, SUN)?.id).toBe('0000000b');
    expect(bakeFor(m, { sceneId: 'main', presetId: '' }, SUN)?.id).toBe('0000000a');
    expect(bakeFor(m, { sceneId: null, presetId: 'day' }, SUN)?.id).toBe('0000000b');
    expect(bakeFor(m, NIGHT, null)?.id).toBe('0000000c');
    // On the way between two, another scene, a sun put on, a sun moved.
    expect(bakeFor(m, { sceneId: 'main', presetId: null }, SUN)).toBeNull();
    expect(bakeFor(m, { sceneId: 'cave', presetId: 'day' }, SUN)).toBeNull();
    expect(bakeFor(m, NIGHT, SUN)).toBeNull();
    const by = (deg: number): number[] => [Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180), 0];
    expect(bakeFor(m, DAY, by(2.9))).not.toBeNull();
    expect(bakeFor(m, DAY, by(3.1))).toBeNull();
  });

  it('a preset a script changed only the picture of is still that preset; with other light it is none', () => {
    const view = (patch: object, preset: string | null = 'night') => ({ weights: [['night~1', 1]] as const, overrides: { 'night~1': { preset, patch } } });
    expect(shownPresetOf({ weights: [['day', 1]], overrides: {} })).toBe('day');
    expect(shownPresetOf(view({ post: { grading: { gamma: 1.2 } } }))).toBe('night');
    expect(shownPresetOf(view({ fog: { mode: 'none' } }, null))).toBe('');
    expect(shownPresetOf(view({ sky: { intensity: 2 } }))).toBeNull();
    expect(shownPresetOf({ weights: [['day', 0.5], ['night', 0.5]], overrides: {} })).toBeNull();
  });

  it('a drawn node’s page names its lit bricks’ light, then the light fades in, and all of it is given back', async () => {
    const d = drawn();
    d.add('a', L2);
    d.light.setSource(world([bake('0000000b', 'day', [L2])], [L2]).source);
    expect(await d.run(DAY)).toBe(false);
    const page = d.page('a')!;
    expect([...page.subarray(0, 4)]).toEqual([1, 0, 0, 1]);
    // Its second brick's light is black all through: none stored.
    expect([...page.subarray(63 * 4)]).toEqual([0, 0, 0, 0]);
    expect([d.light.state.strength, d.light.uniforms.max.value, d.regions.size]).toEqual([1, 3, 1]);
    d.light.remove('a');
    expect(d.regions.size).toBe(0);
  });

  it('fine nodes and nodes just split take the light of the node over them; its own first', async () => {
    const d = drawn();
    const fine: MipNode = { level: 0, nx: 5 * 4 + 1, ny: 1 * 4, nz: 3 * 4 };
    const split: MipNode = { level: 3, nx: 7, ny: 1, nz: 3 };
    const over: MipNode = { level: 4, nx: 3, ny: 0, nz: 1 };
    d.add('fine', fine);
    d.add('split', split);
    d.light.setSource(world([bake('0000000b', 'day', [L2, over])], [L2, over]).source);
    await d.run(DAY);
    // The fine node is the second of four along x in its light's: its first brick (place 4 of 16) is in the light's second, which holds none.
    expect([...d.page('fine')!.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    // The split one is the far eighth of its light's: its last brick is the light's last, black.
    expect([...d.page('split')!.subarray(63 * 4)]).toEqual([0, 0, 0, 0]);
    const first: MipNode = { level: 0, nx: 5 * 4, ny: 4, nz: 12 };
    d.add('first', first);
    await d.run(DAY, 3);
    expect([...d.page('first')!.subarray(0, 4)]).toEqual([expect.any(Number), 0, 0, farLightCode(2, 0, 0, 0)]);
  });

  it('a node changed since the bake takes none', async () => {
    const d = drawn();
    d.add('a', L2, bricksOf(7));
    d.light.setSource(world([bake('0000000b', 'day', [L2])], [L2]).source);
    await d.run(DAY);
    expect(d.page('a')!.every((v) => v === 0)).toBe(true);
    expect(d.light.state.stale).toBe(1);
  });

  it('another look fades out, changes bakes and fades in; on the way the far field is lit as without', async () => {
    const d = drawn();
    d.add('a', L2);
    const w = world([bake('0000000b', 'day', [L2]), bake('0000000c', 'night', [L2])], [L2]);
    d.light.setSource(w.source);
    await d.run(DAY);
    expect(d.light.state).toMatchObject({ bake: '0000000b', strength: 1 });
    await d.run({ sceneId: 'main', presetId: null }, 2);
    expect(d.light.state).toMatchObject({ bake: '0000000b', strength: 0.5 });
    await d.run({ sceneId: 'main', presetId: null }, 4);
    expect(d.light.state).toMatchObject({ bake: null, strength: 0 });
    expect(d.regions.size).toBe(0);
    await d.run(NIGHT);
    expect(d.light.state).toMatchObject({ bake: '0000000c', strength: 1 });
    expect(new Set(w.reads).size).toBe(2);
  });

  it('a sun that casts no shadow here is told to the shade; one that does is not', async () => {
    const d = drawn();
    d.light.setSource(world([bake('0000000b', 'day', [])], []).source);
    await d.run(DAY, 2, { dir: SUN, colour: [2, 1, 1], casts: false });
    expect((d.light.uniforms.openSun.value as THREE.Vector3).toArray()).toEqual([2, 1, 1]);
    await d.run(DAY, 1);
    expect((d.light.uniforms.openSun.value as THREE.Vector3).toArray()).toEqual([0, 0, 0]);
  });
});
