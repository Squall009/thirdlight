/**
 * Fog's density window's slots on made gas parts, its uploads written to a recorder in place of the GPU: a window
 * that meets more gases over its life than a byte names, a few at a time, frees the slots of gases it no longer
 * holds and draws each new one as itself (no overflow); only more gases held at once than a byte names draw the
 * rest as the last slot.
 */
import type * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { GAS_RUN_BYTES, GAS_WINDOW_SLOTS, GAS_WINDOW_TEXEL_BYTES, type GasPart } from '@thirdlight/voxel';
import { FogDensityWindow, type FogWindowRenderer } from './fog-density-window';

/** Uploads written into one array a texture, as the GPU would hold them. */
function recorder(): { renderer: FogWindowRenderer; textures: Map<object, Uint8Array> } {
  const textures = new Map<object, Uint8Array>();
  const renderer = {
    initTexture: () => undefined,
    backend: {
      get: (t: object) => ({ texture: t }),
      copyTextureToTexture: () => undefined,
      device: {
        queue: {
          writeTexture(dst: { texture: THREE.Data3DTexture; origin: { x: number; y: number; z: number } }, data: Uint8Array, layout: { bytesPerRow: number; rowsPerImage: number }, size: { width: number; height: number; depthOrArrayLayers: number }): void {
            const { width: W, height: H, depth: D } = dst.texture.image as { width: number; height: number; depth: number };
            let m = textures.get(dst.texture);
            if (m === undefined) textures.set(dst.texture, (m = new Uint8Array(W * H * D * GAS_WINDOW_TEXEL_BYTES)));
            for (let z = 0; z < size.depthOrArrayLayers; z++) for (let y = 0; y < size.height; y++) {
              const from = (z * layout.rowsPerImage + y) * layout.bytesPerRow;
              const to = (dst.origin.x + W * (dst.origin.y + y + H * (dst.origin.z + z))) * GAS_WINDOW_TEXEL_BYTES;
              m.set(data.subarray(from, from + size.width * GAS_WINDOW_TEXEL_BYTES), to);
            }
          },
        },
      },
    },
  } as unknown as FogWindowRenderer;
  return { renderer, textures };
}

/** A chunk's gas part: its corner cell holding `material` at density 9. */
function onePart(material: number): GasPart {
  const runs = new Uint8Array(GAS_RUN_BYTES);
  runs.set([0, 0, 0, 1, material & 255, material >> 8, 9, 0]);
  return { runCount: 1, runs, densities: Uint8Array.of(9) };
}

const EDGE = 2;
/** 32 texels of 0.5 m a side: the chunks of 2 cells inside it, 16 a side. */
const SHAPE = { windowCellM: 0.5, windowCells: [32, 32, 32] as const };

describe("fog's density window's slots", () => {
  it('frees the slots of gases it no longer holds: 300 gases met one after another each drawn as itself', () => {
    const parts = new Map<string, GasPart>();
    const w = new FogDensityWindow(SHAPE, { chunkEdge: EDGE, part: (cx, cy, cz) => parts.get(`${cx},${cy},${cz}`) ?? null });
    const rec = recorder();
    const eye = [16, 16, 16];
    // The chunk the gases come and go in, and a gas held all along beside it.
    const at = [8, 8, 8] as const;
    parts.set('9,8,8', onePart(4000));
    w.touch(9, 8, 8);
    const texel = (): [number, number] => {
      const m = rec.textures.get(w.texture!)!;
      const t = [at[0] * EDGE, at[1] * EDGE, at[2] * EDGE].map((v, a) => ((v % w.size[a]!) + w.size[a]!) % w.size[a]!);
      const i = (t[0]! + w.size[0] * (t[1]! + w.size[1] * t[2]!)) * GAS_WINDOW_TEXEL_BYTES;
      return [m[i]!, w.slotMaterials[m[i + 1]!]!];
    };
    try {
      for (let g = 0; g < 300; g++) {
        parts.set(`${at[0]},${at[1]},${at[2]}`, onePart(100 + g));
        w.touch(...at);
        w.frame(rec.renderer, eye, [0, 0, 0]);
        const box = w.windowBox();
        expect(at.every((c, a) => c * EDGE >= box.lo[a]! && c * EDGE < box.hi[a]!), 'the chunk is in the window').toBe(true);
        expect(texel(), `gas ${g}`).toEqual([Math.round((9 * 255) / 15), 100 + g]);
      }
      expect(w.stats.slotOverflow).toBe(0);
      expect(w.stats.slotsFreed).toBeGreaterThan(0);
      expect([...w.slotMaterials].includes(4000), 'the gas held all along keeps its slot').toBe(true);
    } finally {
      w.dispose();
    }
  });

  it('draws gases past a byte held at once as the last slot, and counts them', () => {
    const parts = new Map<string, GasPart>();
    const w = new FogDensityWindow(SHAPE, { chunkEdge: EDGE, part: (cx, cy, cz) => parts.get(`${cx},${cy},${cz}`) ?? null });
    const rec = recorder();
    try {
      let g = 0;
      for (let x = 2; x < 14 && g <= GAS_WINDOW_SLOTS; x++) for (let z = 2; z < 14 && g <= GAS_WINDOW_SLOTS; z++) for (let y = 6; y < 10 && g <= GAS_WINDOW_SLOTS; y++) {
        parts.set(`${x},${y},${z}`, onePart(100 + g++));
        w.touch(x, y, z);
      }
      w.frame(rec.renderer, [16, 16, 16], [0, 0, 0]);
      expect(w.stats.slotOverflow).toBe(1);
      expect(w.stats.slotsFreed).toBe(0);
    } finally {
      w.dispose();
    }
  });
});
