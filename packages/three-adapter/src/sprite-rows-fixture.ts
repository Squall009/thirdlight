/** The rows of sprites as a test reads them: a renderer that takes them, and one row as the GPU holds it. */
import type * as THREE from 'three';

import { cpuRenderer, type CpuRenderer } from './region-renderer-fixture';
import type { SpriteRows } from './sprite-rows';

/** One row as the GPU holds it, 6 × 4 numbers, read from the texture the table's node reads (`view`: in that picture's copy). */
export function rowOf(rows: SpriteRows, r: CpuRenderer, row: number, view = 0): number[][] {
  const { texture: t, lines } = rows as unknown as { texture: THREE.DataTexture; lines: number };
  const f = new Float32Array(r.texels(t).slice().buffer);
  const at = ((view * lines + Math.floor(row / 256)) * 1536 + (row % 256) * 6) * 4;
  return [0, 1, 2, 3, 4, 5].map((i) => [...f.slice(at + i * 4, at + i * 4 + 4)]);
}

/** A renderer that sends a texture's own data as it is made, as three does. */
export function rowsRenderer(webgl: boolean): CpuRenderer {
  const r = cpuRenderer(webgl, 16);
  const made = new Set<THREE.Texture>();
  const get = r.backend.get;
  r.initTexture = (t) => {
    if (made.has(t)) return;
    made.add(t);
    const d = (t.image as { data: Float32Array }).data;
    r.texels(t).set(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
  };
  (r.backend as { get: typeof get }).get = (o) => (made.has(o as THREE.Texture) ? get(o) : {});
  return r;
}
