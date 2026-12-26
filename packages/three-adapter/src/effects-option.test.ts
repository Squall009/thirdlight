/**
 * The effects option a game page builds from its build: an effect's texture or model is found as every other reader
 * of the page finds an asset (the manifest's rows known at open, then the build's catalog), and one that cannot be
 * found, read or decoded is named once in Problems instead of drawing a silent white particle.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { effectMeshOf, effectsOptionFrom, type EffectAssetRowLike } from './effects-player';
import type { GlbLoaderPort } from './visual';

const row = (assetId: string, kind: string, version: number): EffectAssetRowLike => ({ assetId, kind, version, sourceDigest: 'd'.repeat(64), sourceByteLength: 4 });

describe('effect textures and models are found in the catalog', () => {
  it("loads a texture only the build's catalog lists, reading the version it names; one in neither is named once in Problems", async () => {
    const reads: string[] = [];
    const decoded: number[][] = [];
    const problems: string[] = [];
    // A v5 build: the start's manifest rows hold the smoke texture, the catalog's shard the flipbook (version 3).
    const catalog = new Map([['fire-flipbook', row('fire-flipbook', 'texture', 3)], ['a-model', row('a-model', 'model', 1)]]);
    const option = effectsOptionFrom({
      defs: [],
      wind: null,
      assets: [row('smoke', 'texture', 1)],
      findRow: async (id) => catalog.get(id),
      bytes: (id, version) => (reads.push(`${id}@${version}`), new Uint8Array([version, 2, 3, 4]).buffer),
      decode: async (b) => (decoded.push([...new Uint8Array(b)]), new THREE.Texture()),
      onProblem: (code, message) => problems.push(`${code}: ${message}`),
    });
    expect(await option.loadTexture('fire-flipbook')).toBeInstanceOf(THREE.Texture);
    expect(await option.loadTexture('smoke')).toBeInstanceOf(THREE.Texture);
    expect(reads).toEqual(['fire-flipbook@3', 'smoke@1']);
    expect(decoded[0]).toEqual([3, 2, 3, 4]);
    expect(problems).toEqual([]);
    // Not in the build (nor a texture: a model's id) draws untextured, named once however often it is asked for.
    expect(await option.loadTexture('gone')).toBeNull();
    expect(await option.loadTexture('gone')).toBeNull();
    expect(await option.loadTexture('a-model')).toBeNull();
    expect(problems).toEqual([
      'effect_asset_missing: effect texture gone: not a texture of this build; its particles draw untextured (white)',
      'effect_asset_missing: effect texture a-model: not a texture of this build; its particles draw untextured (white)',
    ]);
  });

  it('names a texture whose bytes cannot be read or decoded', async () => {
    const problems: string[] = [];
    const option = effectsOptionFrom({
      defs: [],
      wind: null,
      assets: [row('unread', 'texture', 1), row('broken', 'texture', 1)],
      bytes: (id) => (id === 'unread' ? undefined : new ArrayBuffer(4)),
      decode: async () => {
        throw new Error('not an image');
      },
      onProblem: (code, message) => problems.push(`${code}: ${message}`),
    });
    expect(await option.loadTexture('unread')).toBeNull();
    expect(await option.loadTexture('broken')).toBeNull();
    expect(problems.map((p) => p.split(';')[0])).toEqual(['effect_asset_missing: effect texture unread: its bytes could not be read', 'effect_asset_missing: effect texture broken: it could not be decoded']);
  });

  it("draws a model with its vertex colours when the asset says they tint it, and without them when they are its shaders' data", async () => {
    const material = new THREE.MeshStandardMaterial();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
    const loader = { load: async () => ({ createInstance: () => new THREE.Group().add(new THREE.Mesh(geometry, material)) }) } as unknown as GlbLoaderPort;
    const option = effectsOptionFrom({ defs: [], wind: null, assets: [{ ...row('bird', 'model', 1), vertexColors: 'tint' }, row('leaf', 'model', 1)], bytes: () => new ArrayBuffer(4), loader });
    expect(await option.loadModel!('bird')).not.toBeNull();
    expect(material.vertexColors).toBe(true);
    expect(await option.loadModel!('leaf')).not.toBeNull();
    expect(material.vertexColors).toBe(false);
  });
});

describe('the surface a mesh shape is born on', () => {
  it("is the model's as it is drawn up close: not its farther levels, not its collision mesh", () => {
    const box = (name: string): THREE.Mesh => Object.assign(new THREE.Mesh(new THREE.BoxGeometry()), { name });
    const near = effectMeshOf(new THREE.Group().add(box('rock_LOD0')))!;
    const all = effectMeshOf(new THREE.Group().add(box('rock_LOD0'), box('rock_LOD1'), box('rock_COL')))!;
    expect(all.indices!.length).toBe(near.indices!.length);
    expect(near.indices!.length).toBe(36);
    expect(effectMeshOf(new THREE.Group().add(box('rock_COL')))).toBeNull();
  });
});
