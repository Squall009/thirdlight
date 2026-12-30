/**
 * The KTX2 encoder's worker thread (built to
 * `dist/backend/ktx2-worker.mjs`): one message `{id, bytes, mode}` in, one
 * `{id, result}` out, in order. Tile thumbnails of images are made here too,
 * so a large image is never decoded on the backend's event loop.
 */
import { parentPort } from 'node:worker_threads';

import { guardCompression } from './ending-threads';
import { makeImageThumbnail } from './image-thumbnail';
import type { ComposeLayer } from './decal-page-compose';
import type { UastcStripeJob, UastcStripePlan } from './ktx2-striped';
import { assembleStripeJobs, composeKtx2, decodeTextureRgba, encodeKtx2, encodeStripeJob, packKtx2, planKtx2, type EncodeEffort, type Ktx2Mode, type PackLayer } from './texture-encode';

guardCompression();

let queue: Promise<void> = Promise.resolve();
// `{id, pack: {sources, layers, lossless}, mode}` packs several images into one KTX2;
// `{id, compose: {sources, layer, size, lossless}, mode}` composes a decal page;
// `{id, plan: {bytes, pixelsMax, stripePixels}, mode}` encodes an image, or plans its stripes past the limit (each
// job's pixels moved back); `{id, stripe: job, mode}` encodes one; `{id, assemble: {plan, ktx2s}, mode}` joins them;
// `{id, thumbnail: {bytes, edge}}` makes an image's thumbnail (a PNG); `{id, decode: {bytes, maxPixels}}` an image's RGBA.
parentPort?.on('message', (m: { id: number; bytes?: Uint8Array; pack?: { sources: Uint8Array[]; layers: PackLayer[]; lossless?: (Uint8Array | null)[]; effort?: EncodeEffort; uastc?: boolean }; compose?: { sources: Uint8Array[]; layer: ComposeLayer; size: number; lossless?: (Uint8Array | null)[]; effort?: EncodeEffort }; thumbnail?: { bytes: Uint8Array; edge?: number }; plan?: { bytes: Uint8Array; pixelsMax: number; stripePixels: number }; stripe?: UastcStripeJob; assemble?: { plan: Pick<UastcStripePlan, 'width' | 'height' | 'topStripes'>; ktx2s: Uint8Array[] }; decode?: { bytes: Uint8Array; maxPixels: number }; mode: Ktx2Mode }) => {
  queue = queue.then(async () => {
    if (m.decode !== undefined) {
      const r = await decodeTextureRgba(m.decode.bytes, m.decode.maxPixels);
      parentPort!.postMessage({ id: m.id, result: r }, r.ok ? [r.data.buffer as ArrayBuffer] : []);
      return;
    }
    if (m.plan !== undefined) {
      const r = await planKtx2(m.plan.bytes, m.mode, m.plan.pixelsMax, m.plan.stripePixels);
      const moved = 'planned' in r ? r.planned.jobs.map((j) => j.rgba.buffer as ArrayBuffer) : r.ok ? [r.ktx2.buffer as ArrayBuffer] : [];
      parentPort!.postMessage({ id: m.id, result: r }, moved);
      return;
    }
    if (m.stripe !== undefined || m.assemble !== undefined) {
      const r = m.stripe !== undefined ? await encodeStripeJob(m.stripe, m.mode) : assembleStripeJobs(m.assemble!.plan, m.assemble!.ktx2s);
      parentPort!.postMessage({ id: m.id, result: r }, r.ok ? [r.ktx2.buffer as ArrayBuffer] : []);
      return;
    }
    if (m.thumbnail !== undefined) {
      const png = await makeImageThumbnail(m.thumbnail.bytes, m.thumbnail.edge);
      parentPort!.postMessage({ id: m.id, result: { thumbnail: png } }, png !== null ? [png.buffer as ArrayBuffer] : []);
      return;
    }
    if (m.compose !== undefined) {
      const r = await composeKtx2(m.compose.sources, m.compose.layer, m.compose.size, m.mode, m.compose.lossless ?? [], m.compose.effort);
      parentPort!.postMessage({ id: m.id, result: r }, r.ok ? [r.ktx2.buffer as ArrayBuffer] : []);
      return;
    }
    const result = m.pack !== undefined ? await packKtx2(m.pack.sources, m.pack.layers, m.mode, m.pack.lossless ?? [], m.pack.effort, m.pack.uastc === true) : await encodeKtx2(m.bytes!, m.mode);
    if (result.ok) parentPort!.postMessage({ id: m.id, result }, [result.ktx2.buffer as ArrayBuffer]);
    else parentPort!.postMessage({ id: m.id, result });
  });
});
