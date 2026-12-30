import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import type { TakeTextureRenderer } from './region-texture';
import { boundVersion, textureRecord } from './texture-disposals';
import { exchangeable, exchangeGpuTexture } from './texture-exchange';
import { groupExchangeOf, installUniformPages } from './uniform-pages';

interface Gpu { width: number; height: number; depthOrArrayLayers: number; mipLevelCount: number; views: object[]; gone: boolean; createView(d: object): object; destroy(): void }

const gpuTexture = (width: number, layers: number, mipLevelCount: number): Gpu => ({
  width, height: width, depthOrArrayLayers: layers, mipLevelCount, views: [], gone: false,
  createView(d) {
    const view = { of: this, ...d };
    this.views.push(view);
    return view;
  },
  destroy() {
    this.gone = true;
  },
});

/** A renderer that holds `t` as `gpu`, and the groups it made. */
function holding(t: THREE.Texture, gpu: Gpu, shared = true) {
  const records = new Map<object, Record<string, unknown>>([[t, { texture: gpu }]]);
  const sent = new Map<object, { initialized: boolean; version: number }>([[t, { initialized: true, version: t.version }]]);
  const get = (of: object): Record<string, unknown> => records.get(of) ?? (records.set(of, {}), records.get(of)!);
  const made: { entries: { resource: unknown }[] }[] = [];
  const device = {
    limits: {},
    queue: { submit: () => undefined, writeBuffer: () => undefined },
    createBuffer: () => ({ destroy: () => undefined }),
    createBindGroup: (d: { entries: Iterable<{ resource: unknown }> }) => (made.push({ entries: [...d.entries].map((e) => ({ ...e })) }), made.at(-1)!),
    createBindGroupLayout: () => ({}),
  };
  const passes = ['GPURenderPassEncoder', 'GPURenderBundleEncoder', 'GPUComputePassEncoder'];
  for (const p of passes) (globalThis as Record<string, unknown>)[p] = class { setBindGroup(): void {} };
  const backend = {
    isWebGPUBackend: true, device, has: (o: object) => records.has(o), get, createUniformBuffer: () => undefined, updateBinding: () => undefined,
    bindingUtils: { _createLayoutEntries: () => [{ binding: 0 }] },
  };
  const renderer = { backend, _textures: { has: (o: object) => sent.has(o), get: (o: object) => sent.get(o)! } } as unknown as TakeTextureRenderer;
  if (shared) {
    installUniformPages(renderer);
    const entries = backend.bindingUtils._createLayoutEntries.call(backend.bindingUtils, ...([{ name: 'object', bindings: [{}] }] as unknown as []));
    const layout = (device.createBindGroupLayout as (d: object) => object)({ entries });
    Object.assign(device, { groupOf: (view: object) => (device.createBindGroup as (d: object) => object)({ layout, entries: [{ binding: 0, resource: view }] }) });
  }
  for (const p of passes) delete (globalThis as Record<string, unknown>)[p];
  return { renderer, records, sent, made, groupOf: (view: object) => (device as unknown as { groupOf(v: object): object }).groupOf(view) };
}

describe('another GPU texture for one that is drawn', () => {
  it.each([[1, '2d', 'view-64-64-7-0'], [3, '2d-array', 'view-64-64-3-7-0']] as const)('of %i layers is in every group that binds it, and nothing else is told', (layers, dimension, name) => {
    const data = [{ data: new Uint8Array(0), width: 32, height: 32 }] as unknown as THREE.CompressedTextureMipmap[];
    const t: THREE.Texture = layers > 1 ? new THREE.CompressedArrayTexture(data, 32, 32, layers, THREE.RGBA_BPTC_Format) : new THREE.CompressedTexture(data, 32, 32, THREE.RGBA_BPTC_Format);
    t.needsUpdate = true;
    const next = t.clone();
    const [was, now] = [gpuTexture(32, layers, 6), gpuTexture(64, layers, 7)];
    const h = holding(t, was);
    const view = was.createView({});
    h.records.get(t)!['view-32-32-6-0'] = view;
    h.records.set(next, { texture: now, format: 'bc7' });
    const group = h.groupOf(view);
    const record = textureRecord(t);
    const disposals = record.count;
    const asked = boundVersion(t, record);
    const { version } = t;
    expect(exchangeable(h.renderer, t)).toBe(true);
    expect(exchangeGpuTexture(h.renderer, t, next)).toBe(true);
    // The one group is made again with a view of all of the new texture, which three finds for its next.
    expect(now.views).toEqual([{ of: now, dimension, mipLevelCount: 7, baseMipLevel: 0 }]);
    expect(h.made.map((g) => g.entries[0]!.resource)).toEqual([view, now.views[0]]);
    expect(h.records.get(t)).toMatchObject({ texture: now, format: 'bc7', 'view-32-32-6-0': undefined, [name]: now.views[0] });
    expect(h.groupOf(now.views[0]!)).toBe(group);
    expect([was.gone, now.gone]).toEqual([true, false]);
    expect(h.records.get(next)!['texture']).toBeUndefined();
    // Another version, which three has sent and no draw asks for.
    expect(t.version).toBeGreaterThan(version);
    expect(h.sent.get(t)!.version).toBe(t.version);
    expect([boundVersion(t, record), record.count]).toEqual([asked, disposals]);
    t.needsUpdate = true;
    expect(boundVersion(t, record)).toBe(asked + 1);
  });

  it('is not for a renderer whose draws have a group each, nor for a texture it never sent', () => {
    const t = new THREE.Texture();
    const h = holding(t, gpuTexture(4, 1, 1), false);
    expect(groupExchangeOf(h.renderer)).toBeNull();
    expect([exchangeable(h.renderer, t), exchangeGpuTexture(h.renderer, t, new THREE.Texture())]).toEqual([false, false]);
    expect(exchangeable(holding(t, gpuTexture(4, 1, 1)).renderer, new THREE.Texture())).toBe(false);
  });
});
