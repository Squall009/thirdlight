import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import type { QualityLevelConfig } from '@thirdlight/project-model';
import type { ChunkDrawWire } from '@thirdlight/voxel';
import { attachVoxelWorldDecals, VoxelWorldDecals } from './voxel-world-decals';
import type { VolumePacing } from './voxel-light-volume-pacing';
import { VoxelWorldLights } from './voxel-world-lights';
import type { VoxelWalkGpu } from './voxel-walk-gpu';
import { VOLUME_INDEX_ROWS } from './voxel-light-volume-layout';
import { isProbeHeld } from './probe-lighting';

/** A device whose every call answers an empty object: what is asked here is which lights stand in the scene. */
/** `uploads`: each row of texels written, however many one write holds. */
function device(uploads: { texture: unknown; y: number }[]): object {
  const queue = { writeTexture: (dst: { texture: { of: unknown }; origin: { y: number } }, _data: unknown, _layout: unknown, size: { height: number }) => { for (let i = 0; i < size.height; i++) uploads.push({ texture: dst.texture.of, y: dst.origin.y + i }); }, writeBuffer: () => undefined, submit: () => undefined };
  const made: object = new Proxy({}, { get: (_t, k) => k === 'queue' ? queue : (k === 'then' ? undefined : k === 'features' ? new Set() : k === 'limits' ? {} : k === 'getCompilationInfo' ? () => Promise.resolve({ messages: [] }) : k === 'createComputePipelineAsync' ? () => Promise.resolve(made) : () => made) });
  return made;
}

function page(quality: 'low' | 'medium') {
  const scene = new THREE.Scene();
  const link = new VoxelWorldDecals(null);
  attachVoxelWorldDecals(scene, link);
  const drawn = new Set<string>();
  /** The worlds that draw a chunk in full detail round the eye. */
  const round = new Set<string>();
  const warmed: unknown[] = [];
  const level: QualityLevelConfig = { id: quality, lighting: quality };
  const uploads: { texture: unknown; y: number }[] = [];
  const gpu = { initTexture: () => undefined, backend: { isWebGPUBackend: true, device: device(uploads), get: (of: unknown) => ({ texture: { of } }) } };
  let store: 'off' | 'volume' = 'off';
  const lights = new VoxelWorldLights({
    opts: { lighting: true, scene: () => scene as never, renderer: () => gpu as never, residency: { level: () => level } as never, warm: (d) => void warmed.push(d) },
    drawn: (n) => (n === undefined ? drawn.size > 0 : drawn.has(n)),
    eye: () => [700, 2, 40],
    drawsRound: (n) => round.has(n),
    walks: new Map<string, VoxelWalkGpu>(),
    skies: () => [],
    look: () => ({ colour: 0x808080 }) as never,
    ground: () => null,
    store: (t) => (store = t.tierOn && t.webgpu ? 'volume' : 'off'),
    volumeMade: () => undefined,
    further: () => [],
    nearBaked: () => null, enter: () => undefined,
  });
  lights.link();
  const volumes = (): THREE.Object3D[] => scene.children.filter((o) => o.name === 'voxel light volume');
  return { scene, link, drawn, round, warmed, uploads, lights, volumes, store: () => store };
}

describe('the lights a voxel world brings to its scene', () => {
  it('join when an object names the world, before any of it is drawn, and are warmed once', () => {
    const p = page('medium');
    const ambient = new THREE.AmbientLight();
    p.scene.add(ambient);
    p.link.beforePrograms!();
    expect(p.volumes()).toHaveLength(0);
    p.link.set('ground', { voxelWorld: { world: 'a' } });
    p.link.beforePrograms!();
    p.link.beforePrograms!();
    expect(p.volumes()).toHaveLength(1);
    expect(isProbeHeld(ambient)).toBe(true);
    expect(p.warmed).toHaveLength(1);
    // An ambient light of the scene realized after it is held before it is drawn.
    const later = new THREE.AmbientLight();
    p.scene.add(later);
    p.link.beforePrograms!();
    expect(isProbeHeld(later)).toBe(true);
    expect(p.lights.volumeWorld).toBe('a');
    expect(p.lights.drawsVolumeWorld()).toBe(false);
    p.lights.dispose();
    expect(p.volumes()).toHaveLength(0);
    expect(isProbeHeld(ambient)).toBe(false);
    expect(p.link.beforePrograms).toBeNull();
  });

  it('hold an ambient light that comes once a world is drawn, before a program is built for it', () => {
    const p = page('medium');
    p.link.set('ground', { voxelWorld: { world: 'a' } });
    p.link.beforePrograms!();
    p.drawn.add('a');
    p.lights.open('a', 32, p.scene as never);
    // The world's own frame, before any picture: the volume knows no eye yet.
    p.lights.frame();
    const later = new THREE.AmbientLight();
    p.scene.add(later);
    p.link.beforePrograms!();
    expect(isProbeHeld(later)).toBe(true);
    p.lights.dispose();
    expect(isProbeHeld(later)).toBe(false);
  });

  it('stay the same light, reading the next volume, when one world closes and another opens', () => {
    const p = page('medium');
    p.link.set('ground', { voxelWorld: { world: 'a' } });
    p.link.beforePrograms!();
    p.drawn.add('a');
    p.lights.open('a', 32, p.scene as never);
    const light = p.volumes()[0]!;
    const { pool, index } = light as unknown as { pool: { value: unknown }; index: { value: unknown } };
    const { originNodes } = light as unknown as { originNodes: { value: THREE.Vector3 }[] };
    const [first, firstIndex] = [pool.value, index.value];
    originNodes[0]!.value.set(1, 2, 3);
    p.uploads.length = 0;
    p.lights.close('a');
    p.drawn.delete('a');
    // Between worlds its windows stand where nothing reads: what the dropped volume wrote is no world's light.
    expect(p.volumes()).toEqual([light]);
    expect(originNodes[0]!.value.x).toBeGreaterThan(1e8);
    p.link.set('ground', null);
    p.link.set('ground2', { voxelWorld: { world: 'b' } });
    p.link.beforePrograms!();
    p.drawn.add('b');
    p.lights.open('b', 32, p.scene as never);
    expect(p.volumes()).toEqual([light]);
    // The same textures, never exchanged under a program already drawn (three would refresh its first draw alone), and
    // every row of the index cleared before the new world is lit.
    expect([pool.value, index.value]).toEqual([first, firstIndex]);
    expect(new Set(p.uploads.filter((u) => u.texture === firstIndex).map((u) => u.y)).size).toBe(VOLUME_INDEX_ROWS);
    expect(p.lights.volumeWorld).toBe('b');
    expect(p.warmed).toHaveLength(1);
    p.lights.dispose();
  });

  it('are made again when the graphics device they were kept on is lost, in the same light, for the world still named', () => {
    const p = page('medium');
    p.link.set('ground', { voxelWorld: { world: 'a' } });
    p.link.beforePrograms!();
    const light = p.volumes()[0]!;
    const volume = p.lights.volume;
    p.lights.lost();
    expect(p.lights.volume).toBeNull();
    p.uploads.length = 0;
    // The first frame on the next device, before its programs are built.
    p.link.beforePrograms!();
    expect(p.lights.volume).not.toBeNull();
    expect(p.lights.volume).not.toBe(volume);
    expect(p.lights.volumeWorld).toBe('a');
    expect(p.volumes()).toEqual([light]);
    const index = (light as unknown as { index: { value: unknown } }).index.value;
    expect(new Set(p.uploads.filter((u) => u.texture === index).map((u) => u.y)).size).toBe(VOLUME_INDEX_ROWS);
    p.lights.dispose();
  });

  it('light the world that opens when another was named first', () => {
    const p = page('medium');
    p.link.set('ground', { voxelWorld: { world: 'a' } });
    p.link.beforePrograms!();
    const volume = p.lights.volume;
    p.lights.open('b', 32, p.scene as never);
    expect(p.lights.volume).toBe(volume);
    expect(p.lights.volumeWorld).toBe('b');
    p.lights.dispose();
  });

  it('light the world drawn round the eye, where another stays open behind it', () => {
    const p = page('medium');
    p.link.set('ground', { voxelWorld: { world: 'a' } });
    p.link.beforePrograms!();
    p.drawn.add('a').add('b');
    const [light] = p.volumes();
    const first = p.lights.volume;
    /** World `b` shows one chunk, 32 cells (16 m) wide. */
    const shows = (chunk: Partial<ChunkDrawWire>, place?: object): string | null => {
      p.lights.comes({ world: 'b', edge: 32, chunks: [{ kind: 'draw', cx: 43, cy: 0, cz: 2, ...chunk }], ...(place !== undefined ? { place: place as never } : {}) });
      return p.lights.volumeWorld;
    };
    // Its own world is there as well.
    p.round.add('a');
    expect(shows({})).toBe('a');
    p.round.clear();
    // Far from the eye; far nodes; a chunk that goes; a structure's grid.
    expect([shows({ cx: 40 }), shows({ cz: 5 }), shows({ level: 1 }), shows({ kind: 'remove' }), shows({}, {})]).toEqual(['a', 'a', 'a', 'a', 'a']);
    expect(p.lights.volume).toBe(first);
    const costs = (): unknown => p.lights.volume!.diagnostics()['msPerBrick'];
    const learnt = (first as unknown as { pacing: VolumePacing }).pacing;
    learnt.read(100, 1.1);
    learnt.read(200, 2.1);
    expect(shows({})).toBe('b');
    expect(p.lights.volume).not.toBe(first);
    // What an update costs is the card's: it is known from the first one on.
    expect(costs()).toBeCloseTo(0.01, 6);
    expect(p.volumes()).toEqual([light]);
    // The world left behind closes: nothing of it is lit any more.
    const second = p.lights.volume;
    p.lights.close('a');
    expect(p.lights.volume).toBe(second);
    p.lights.dispose();
  });

  it('leave with the volume when the level draws none', () => {
    const p = page('low');
    p.link.set('ground', { voxelWorld: { world: 'a' } });
    p.link.beforePrograms!();
    expect(p.store()).toBe('off');
    expect(p.volumes()).toHaveLength(0);
    p.lights.dispose();
    const q = page('medium');
    q.link.set('ground', { voxelWorld: { world: 'a' } });
    q.link.beforePrograms!();
    q.lights.unseat();
    expect(q.volumes()).toHaveLength(0);
    q.lights.dispose();
  });
});
