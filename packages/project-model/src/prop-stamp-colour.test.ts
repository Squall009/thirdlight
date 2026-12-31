/**
 * A stamp's far colour is the mean of the texels its material draws: a cut-out material's clear texels and a
 * blended one's faint texels (a leaf card's transparent parts, often black or a bled colour in an exported texture)
 * are never seen, so they do not count; an opaque material counts every texel whatever its alpha.
 */
import { describe, expect, it } from 'vitest';
import { materialMeanAlbedo, materialMeanAlpha, stampColourPicks, type ModelColourSource, type StampMaterialLike, type TexelAlpha } from './prop-stamp-build';

const lin = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const WHITE = [1, 1, 1] as const;
const GREEN = [40, 160, 40] as const;
const MAGENTA = [255, 0, 255] as const;

/** 100 texels: `drawn` of them green at alpha `a`, the rest magenta at alpha `clear`. */
function texture(drawn: number, a: number, clear: number): Uint8Array {
  const out = new Uint8Array(400);
  for (let i = 0; i < 100; i++) out.set(i < drawn ? [...GREEN, a] : [...MAGENTA, clear], i * 4);
  return out;
}
const mask: TexelAlpha = { alphaMode: 'MASK', factor: 1, cutoff: 0.5 };
const near = (got: readonly number[], want: readonly number[]): void => got.forEach((v, k) => expect(v, `channel ${k}`).toBeCloseTo(want[k]!, 9));

describe("a stamp's colour from the texels its material draws", () => {
  it('a cut-out material: the mean of the texels at or over its cutoff, the clear ones left out', () => {
    const t = texture(30, 255, 0);
    near(materialMeanAlbedo({ factor: WHITE, alpha: mask }, t), GREEN.map(lin));
    // A texel exactly at the cutoff is drawn; one just under it is not.
    const edge = texture(30, 128, 127);
    near(materialMeanAlbedo({ factor: WHITE, alpha: { ...mask, cutoff: 128 / 255 } }, edge), GREEN.map(lin));
    // The factor's alpha takes part: at 0.5 the texels of alpha 255 fall to the cutoff and are kept.
    near(materialMeanAlbedo({ factor: [0.5, 1, 1], alpha: { ...mask, factor: 0.5 } }, t), [lin(40) * 0.5, lin(160), lin(40)]);
  });

  it('every texel counted before: the mean of all 100 is not the drawn colour', () => {
    const all = GREEN.map((g, k) => 0.3 * lin(g) + 0.7 * lin(MAGENTA[k]!));
    near(materialMeanAlbedo({ factor: WHITE, alpha: { alphaMode: 'OPAQUE', factor: 1, cutoff: 0.5 } }, texture(30, 255, 0)), all);
    expect(Math.abs(all[0]! - lin(40))).toBeGreaterThan(0.3);
  });

  it('a blended material: each texel weighed by its alpha', () => {
    // 30 green at full alpha, 70 magenta at a fifth: weights 30 and 14.
    const t = texture(30, 255, 51);
    const want = GREEN.map((g, k) => (30 * lin(g) + 14 * lin(MAGENTA[k]!)) / 44);
    near(materialMeanAlbedo({ factor: WHITE, alpha: { alphaMode: 'BLEND', factor: 1, cutoff: 0.5 } }, t), want);
  });

  it('a texture the material draws none of is read whole; no texels give the factor', () => {
    const t = texture(0, 0, 0);
    near(materialMeanAlbedo({ factor: WHITE, alpha: mask }, t), MAGENTA.map(lin));
    near(materialMeanAlbedo({ factor: [0.2, 0.3, 0.4], alpha: mask }, null), [0.2, 0.3, 0.4]);
  });

  it('the cover share and the colour read the same texels: the stamp keeps 30 of 100', () => {
    expect(materialMeanAlpha({ ...mask, image: null }, texture(30, 255, 0))).toBeCloseTo(0.3, 9);
  });

  it("a pick's alpha is the mapped project material's where it sets one, else the file's", () => {
    const leaf: ModelColourSource = { factor: WHITE, alpha: mask, image: null, name: 'leaf', imageIndex: 0 };
    const materials = [
      { materialId: 'opaque', params: { color: '#ffffff', alphaMode: 'opaque' }, textures: {} },
      { materialId: 'plain', params: { color: '#ffffff' }, textures: {} },
      { materialId: 'faded', params: { color: '#ffffff', alphaMode: 'blend', opacity: 0.4 }, textures: {} },
    ];
    const pick = (mapped: string | undefined): TexelAlpha => stampColourPicks([leaf], { ...(mapped !== undefined ? { materials: { leaf: mapped } } : {}), textures: { 0: 'tex' } }, materials)[0]!.alpha;
    expect(pick('opaque')).toEqual({ alphaMode: 'OPAQUE', factor: 1, cutoff: 0.5 });
    expect(pick('plain')).toEqual(mask);
    expect(pick('faded')).toEqual({ alphaMode: 'BLEND', factor: 0.4, cutoff: 0.5 });
    expect(pick(undefined)).toEqual(mask);
  });

  it("a mapped project material without a map inherits the model's extracted or embedded texture and unset colour", () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const extractedLeaf: ModelColourSource = { factor: [0.2, 0.5, 0.2], alpha: mask, image: null, name: 'leaf', imageIndex: 0 };
    const embeddedLeaf: ModelColourSource = { factor: [0.2, 0.5, 0.2], alpha: mask, image: { bytes, mimeType: 'image/png' }, name: 'leaf', imageIndex: null };
    const materials: StampMaterialLike[] = [
      { materialId: 'windOnly', params: {}, textures: {} },
      { materialId: 'tinted', params: { color: '#ff0000' }, textures: {} },
      { materialId: 'mapped', params: { color: '#ffffff' }, textures: { map: 'override-tex' } },
    ];
    const [pExtracted] = stampColourPicks([extractedLeaf], { materials: { leaf: 'windOnly' }, textures: { 0: 'file-tex' } }, materials);
    expect(pExtracted!.texture).toEqual({ kind: 'asset', assetId: 'file-tex' });
    expect(pExtracted!.factor).toEqual([0.2, 0.5, 0.2]);

    const [pEmbedded] = stampColourPicks([embeddedLeaf], { materials: { leaf: 'tinted' } }, materials);
    expect(pEmbedded!.texture).toEqual({ kind: 'embedded', bytes });
    near(pEmbedded!.factor, [1, 0, 0]);

    const [pOverride] = stampColourPicks([extractedLeaf], { materials: { leaf: 'mapped' }, textures: { 0: 'file-tex' } }, materials);
    expect(pOverride!.texture).toEqual({ kind: 'asset', assetId: 'override-tex' });
    near(pOverride!.factor, [1, 1, 1]);
  });
});
