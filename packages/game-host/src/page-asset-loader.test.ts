/**
 * End-to-end check of `pageAssetLoader` with audio assets: loading a label
 * containing a `decode-on-load` sound decodes it before `ctx.assets.load`
 * resolves (so immediate playback starts with no lateness), does not
 * double-hold raw bytes, frees the decoded buffer when the handle releases,
 * and cleans up on decode failure.
 */
import { createResourceManager } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import type { VerifiedAssetReader } from './asset-reader';
import { createGameAudioOwner, type AudioCommandLike } from './audio';
import type { GamePageManifest } from './game-content';
import { pageAssetLoader } from './game-page';
import { createHostAssets } from './host-assets';
import type { CatalogRow, RuntimeCatalog } from './runtime-content';

type Any = any;

function fakeContext(decodeImpl?: () => Promise<Any>) {
  const decodes: number[] = [];
  const ctx: Any = {
    state: 'running',
    currentTime: 0,
    resume: async () => undefined,
    suspend: async () => undefined,
    close: async () => undefined,
    decodeAudioData: async (b: ArrayBuffer) => {
      if (decodeImpl !== undefined) return decodeImpl();
      decodes.push(b.byteLength);
      return { duration: 1, sampleRate: 48000, length: 48000, numberOfChannels: 2 };
    },
    createBufferSource: () => {
      const s: Any = { buffer: null, onended: null, loop: false, started: false, playbackRate: { value: 1 }, connect() {}, start() { s.started = true; }, stop() { s.onended?.(); } };
      return s;
    },
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    destination: { connect() {} },
  };
  return { ctx, decodes };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
};

function setup(decodeImpl?: () => Promise<Any>) {
  const resources = createResourceManager();
  const f = fakeContext(decodeImpl);
  const rows: CatalogRow[] = [
    { assetId: 'boom', version: 1, kind: 'audio', path: 'assets/boom.ogg', size: 128, sha256: '00', loadType: 'decode-on-load', preload: false } as unknown as CatalogRow,
  ];
  const byId = new Map(rows.map((r) => [r.assetId, r]));
  const manifest = {
    buildId: 'test',
    assets: rows,
    loadable: [{ id: 'boom', labels: ['sfx'] }],
  } as unknown as GamePageManifest;
  const catalog: RuntimeCatalog = {
    version: 4,
    known: () => rows,
    lookup: async (id: string) => byId.get(id),
    loadable: async () => [{ id: 'boom', labels: ['sfx'] }],
    shared: () => [],
    sceneEntries: () => Promise.resolve([]),
  } as unknown as RuntimeCatalog;
  const preloaded: string[] = [];
  const reader = {
    preload: async (list: readonly CatalogRow[]) => {
      for (const r of list) preloaded.push(r.assetId);
    },
    release: () => undefined,
  } as unknown as VerifiedAssetReader;
  const audio = createGameAudioOwner({
    contextFactory: () => f.ctx,
    resources,
    source: async (assetId) => {
      const row = byId.get(assetId);
      if (row === undefined || row.kind !== 'audio') return undefined;
      return {
        loadType: 'decode-on-load',
        preload: false,
        read: async () => new Uint8Array(128),
      };
    },
  });
  const loadAssets = pageAssetLoader({ manifest, catalog, reader, resources, audio, adapter: () => null });
  const assets = createHostAssets({ readArtifact: () => Promise.reject(new Error('unused')), resources, audio, loadAssets }, () => true);
  return { resources, f, preloaded, audio, assets };
}

const play = (handle: number, assetId: string): AudioCommandLike => ({ op: 'play', stepIndex: 0, handle, assetId, bus: 'sfx', volume: 1, loop: false, pitch: 1, fadeIn: 0 });

describe('pageAssetLoader with audio', () => {
  it('decodes labelled decode-on-load audio before resolving, skips raw bytes hold, and frees on handle release', async () => {
    const s = setup();
    await s.audio.unlock();
    const answers: Any[] = [];
    s.assets.serviceHandles([{ op: 'load', handle: 1, key: 'sfx' }], (a) => void answers.push(a));
    await flush();
    s.assets.frameDone();
    expect(answers).toEqual([{ handle: 1, ok: true, assets: ['boom'] }]);
    expect(s.preloaded).toEqual([]);
    expect(s.f.decodes).toEqual([128]);
    expect(s.resources.observe().resident.audio?.count).toBe(1);
    expect(s.resources.observe().resident.bytes).toBeUndefined();
    expect(s.resources.observe().resident['audio-bytes']).toBeUndefined();
    // Playing immediately starts with no lateness.
    s.audio.command!(play(1, 'boom'));
    const obs = s.audio.observeAudio!()!;
    expect(obs.voices).toMatchObject([{ handle: 1, state: 'playing' }]);
    expect(obs.voices[0]!.lateMs).toBeUndefined();
    expect(obs.late.started).toBe(0);
    s.audio.command!({ op: 'stop', stepIndex: 1, handle: 1, fade: 0 });
    await flush();
    s.assets.serviceHandles([{ op: 'release', handle: 1 }], (a) => void answers.push(a));
    s.assets.frameDone();
    expect(s.resources.observe().resident.audio).toBeUndefined();
  });

  it('rejects the handle and holds nothing when audio decoding fails', async () => {
    const s = setup(async () => {
      throw new Error('bad ogg');
    });
    await s.audio.unlock();
    const answers: Any[] = [];
    s.assets.serviceHandles([{ op: 'load', handle: 1, key: 'sfx' }], (a) => void answers.push(a));
    await flush();
    s.assets.frameDone();
    expect(answers).toEqual([{ handle: 1, ok: false, message: 'bad ogg' }]);
    expect(s.resources.observe().resident).toEqual({});
  });
});
