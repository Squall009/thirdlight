/**
 * The kit pieces' end: the piece material (a surface's tinted copy) dithers its pieces out across the ground over
 * the last band of the world's pieces' end and keeps none past it. The term is the shared `endBandGone` (the same
 * steps on numbers and on nodes), compared with the shared dither's threshold; here its CPU twin is counted in kept
 * pixels over a block of the screen, and the real tinted material is built to WGSL (no GPU).
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { DEFAULT_QUALITY_LEVELS, DRAW_FADE_BAND_SHARE, resolveVoxelWorld } from '@thirdlight/project-model';
import { CPU_SCALAR_OPS, endBandGone } from '@thirdlight/shared';

import { ditherThresholdAt } from './dither-fade';
import { digestOf } from './material-graph';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { NO_PIECES_END_M, VoxelPieceTint } from './voxel-piece-tint';

/** Pixels of a 64 × 64 block of the screen the dither keeps where a piece stands `across` metres from the eye. */
function keptAt(across: number, endM: number, share: number): number {
  const gone = endBandGone(CPU_SCALAR_OPS, across, endM, share);
  let kept = 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (ditherThresholdAt(x + 0.5, y + 0.5) >= gone) kept++;
  return kept;
}

const ALL = 64 * 64;

describe("the kit pieces' end (CPU twin, kept pixels)", () => {
  // Low's resolved end: the detail ring, 45.25 m, its last tenth thinning.
  const draw = resolveVoxelWorld({ world: 'w' }, DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'low')!).draw;
  const end = draw.piecesEndM;
  const share = draw.fadeBandShare;
  const start = end * (1 - share);

  it('reads the resolved block: the pieces end at the detail ring, over the shared band share', () => {
    expect(end).toBe(draw.detailM);
    expect(end).toBeCloseTo(45.25, 2);
    expect(share).toBe(DRAW_FADE_BAND_SHARE);
  });

  it('keeps every pixel inside the band, none at its end or past it, and thins between', () => {
    expect(keptAt(0, end, share)).toBe(ALL);
    expect(keptAt(start - 0.01, end, share)).toBe(ALL);
    expect(keptAt(start, end, share)).toBe(ALL);
    expect(keptAt(end, end, share)).toBe(0);
    expect(keptAt(end + 20, end, share)).toBe(0);
    const half = keptAt(start + (end - start) / 2, end, share);
    expect(half / ALL).toBeGreaterThan(0.45);
    expect(half / ALL).toBeLessThan(0.55);
    // Across the band, fewer pixels kept at every step out (never more).
    let last = ALL;
    for (let i = 0; i <= 20; i++) {
      const k = keptAt(start + ((end - start) * i) / 20, end, share);
      expect(k).toBeLessThanOrEqual(last);
      last = k;
    }
    expect(last).toBe(0);
  });

  it('with no end known nothing thins inside any ring', () => {
    expect(keptAt(10_000, NO_PIECES_END_M, 0)).toBe(ALL);
  });
});

describe('the piece material', () => {
  const tintOf = (): VoxelPieceTint => new VoxelPieceTint(() => TSL.vec3(1));
  const built = (m: THREE.Material): string => {
    const scene = litScene();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m);
    scene.add(mesh);
    return wgslOf(wgslRenderer(), scene, mesh);
  };

  it('draws the dither by distance in its fragment program, the end a uniform (one program for any end)', () => {
    const tint = tintOf();
    const m = tint.of(new MeshStandardNodeMaterial());
    const a = built(m);
    const frag = a.slice(a.indexOf('@fragment'));
    expect(frag).toMatch(/52\.9829189/);
    expect(frag.match(/discard;/g)).toHaveLength(1);
    tint.setEnd(45.25, 0.1);
    expect(tint.end).toEqual({ endM: 45.25, share: 0.1 });
    const b = built(m);
    expect(digestOf(b)).toBe(digestOf(a));
  });

  it("keeps the material's own mask, and draws shadows with that mask, never the eye's distance", () => {
    const own = new MeshStandardNodeMaterial();
    const ownMask = TSL.uniform(1).greaterThan(0.5);
    (own as unknown as { maskNode: unknown }).maskNode = ownMask;
    const t = tintOf().of(own) as unknown as { maskNode: unknown; maskShadowNode: unknown };
    expect(t.maskShadowNode).toBe(ownMask);
    expect(t.maskNode).not.toBe(ownMask);
    const frag = built(t as unknown as THREE.Material);
    expect(frag.slice(frag.indexOf('@fragment'))).toMatch(/object\.nodeUniform\d+ > 0\.5 \) && /);
    // A material with no mask of its own casts whole: its shadow mask keeps every pixel.
    const bare = tintOf().of(new MeshStandardNodeMaterial()) as unknown as { maskNode: unknown; maskShadowNode: { value?: unknown } };
    expect(bare.maskShadowNode).not.toBe(bare.maskNode);
    expect(bare.maskShadowNode.value).toBe(true);
  });

  it('a material that is not a node material draws as it is', () => {
    const plain = new THREE.MeshBasicMaterial();
    expect(tintOf().of(plain)).toBe(plain);
  });
});
