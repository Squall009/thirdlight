/**
 * The far colour of every look word (material | wetness << 12) as the
 * surface's `farColour` gives it, drawn on the GPU into a small target and
 * read back: the palette the far bricks' baked samples take their colour
 * from (`@thirdlight/voxel` far-bricks-shade.ts).
 *
 * Why on the GPU: a far colour is the material's table colour times its
 * wall set's mean as the table holds it; drawing the same `farColour` the
 * far meshes use keeps the two far modes' colours one function. The
 * surface counts its table uploads (a record's look, new arrays), so the
 * palette is drawn again only when one of those happened.
 *
 * Until the first draw is read back, a coarse brick bakes from a
 * provisional palette made on the CPU: each word's colour as the light
 * volume bounces its look (the tint times the texture means the CPU has
 * read, or the volume's rule where none is read yet), darkened by its
 * wetness as `farColour` darkens it, no glow. A cold world's far nodes all
 * arrive before that read-back; baked from nothing they drew black until
 * the recolour reached them. The first drawn palette replaces it as any
 * palette change does.
 *
 * The first draw writes each texel's own word, read back once, so where a
 * word lands (a renderer's row order) is measured, never assumed.
 *
 * Beside the colours, the far glows by material (voxel-far-glow.ts), taken
 * from their source at each draw: a coarse brick bakes both, and a word
 * whose glow changed is baked again as one whose colour did.
 */
import * as THREE from 'three';
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { FAR_GLOW_MATERIALS, FAR_PALETTE_WORDS, hasAnyFarGlow, MATERIAL_BITS, WETNESS_MAX, type FarGlowPalette, type FarPalette } from '@thirdlight/voxel';
import type { N } from './effects-tsl';
import type { FarBake } from './voxel-far-bricks';
import { FarGlowTable } from './voxel-far-glow';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import { volumeLookBounce, type VolumeBounceMeans } from './voxel-light-volume-colours';
import type { VoxelMaterialLook, VoxelSurface } from './voxel-surface';
import { WET_DARKEN } from './voxel-surface-wetness';

const TSL: N = TSLTyped;
const { float, floor, mod, screenCoordinate, vec4 } = TSL;

/** Texels a side of the palette's target: one a word. */
const SIDE = Math.sqrt(FAR_PALETTE_WORDS);

/** What the palette draws and reads back with (three's WebGPU renderer, either backend). */
export interface FarPaletteRenderer extends OwnTargetRenderer {
  readRenderTargetPixelsAsync(target: THREE.RenderTarget, x: number, y: number, w: number, h: number): Promise<ArrayBufferView>;
}

/** Where a provisional palette reads the looks on the CPU: the surface's looks and the texture means read so far. */
export interface FarLooks {
  look(material: number): VoxelMaterialLook;
  means(): VolumeBounceMeans | null;
}

/** Without a source of looks every material is the white look the volume bounces as its default grey. */
const WHITE: VoxelMaterialLook = { colour: 0xffffff, pattern: 0 };

/**
 * A palette made on the CPU (bytes as the drawn one's): by word, its material's colour as the light volume bounces
 * the look seen from the side (the tint times its wall mean; without one, the tint, or the default grey for a white
 * tint) times `farColour`'s wetness darkening of the word's upper bits, the alpha full.
 */
export function farProvisionalPalette(looks: FarLooks | undefined): FarPalette {
  const out = new Uint8Array(FAR_PALETTE_WORDS * 4);
  const means = looks?.means() ?? null;
  const top = 2 ** MATERIAL_BITS;
  const highs = FAR_PALETTE_WORDS / top;
  const q = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let m = 0; m < top; m++) {
    const c = volumeLookBounce(looks?.look(m) ?? WHITE, means?.get(m) ?? null, 0);
    for (let h = 0; h < highs; h++) {
      // The drawn palette reads the whole upper part as the wetness (a word's construction bit too), as here.
      const dark = 1 - (h / WETNESS_MAX) * WET_DARKEN;
      const i = (m + h * top) * 4;
      out[i] = q(c[0] * dark);
      out[i + 1] = q(c[1] * dark);
      out[i + 2] = q(c[2] * dark);
      out[i + 3] = 255;
    }
  }
  return out;
}

export class FarBrickPalette {
  private readonly quad = new QuadMesh(null as never);
  private readonly target = new THREE.RenderTarget(SIDE, SIDE, { depthBuffer: false, type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  private readonly words: NodeMaterial;
  private readonly colours: NodeMaterial;
  /** Read-back texel → its word (measured by the first draw). */
  private order: Uint32Array | null = null;
  /** The palette now (null until first drawn): RGBA bytes by word. */
  palette: FarPalette | null = null;
  private currentBake: FarBake | null = null;
  /** The CPU's palette while none is drawn, and the table uploads it was made at. */
  private provisional: { at: number; bake: FarBake } | null = null;
  /** Provisional palettes made. */
  provisionals = 0;
  /** The far glows by material as of the last draw (none glowing before it, or without a source). */
  glow: FarGlowPalette = new Float32Array(FAR_GLOW_MATERIALS * 3);
  /** The surface's table uploads the palette was drawn at (−1: never). */
  drawnAt = -1;
  /** A draw asked for by {@link invalidate} and not begun yet. */
  private asked = false;
  /** Draws made. */
  draws = 0;
  /** A draw and its read-back under way. */
  busy = false;
  /** The glows on the GPU as of the last draw, by material (fine bricks and far meshes read them). */
  readonly glowTable = new FarGlowTable();

  constructor(
    private readonly surface: VoxelSurface,
    /** Where the far glows come from (absent: nothing glows far off). */
    private readonly glows?: () => FarGlowPalette,
    /** Where the provisional palette reads the looks (absent: every material the default grey). */
    private readonly looks?: FarLooks,
  ) {
    this.target.texture.colorSpace = THREE.NoColorSpace;
    const word = floor(screenCoordinate.x).add(floor(screenCoordinate.y).mul(SIDE));
    this.words = new NodeMaterial();
    this.words.outputNode = vec4(mod(word, 256).div(255), floor(word.div(256)).div(255), float(0), float(1));
    this.colours = new NodeMaterial();
    const top = 2 ** MATERIAL_BITS;
    // A palette colour has no view (the coarse bricks bake it): the face-on one, which takes no cover tint.
    this.colours.outputNode = vec4(surface.farColour(mod(word, top), floor(word.div(top)), float(1)), float(1));
    for (const m of [this.words, this.colours]) {
      m.toneMapped = false;
      m.depthTest = m.depthWrite = false;
    }
  }

  /** The surface counter backing palette staleness (falls back to `tableUploads` for minimal mocks). */
  private get paletteVersion(): number {
    return this.surface.farColourUploads ?? this.surface.tableUploads;
  }

  /** Whether the surface's looks changed since the palette was drawn (or {@link invalidate} asked for a draw). */
  get stale(): boolean {
    return this.asked || this.drawnAt !== this.paletteVersion;
  }

  /**
   * What a coarse brick bakes from now: the drawn palette, or before the first draw the provisional one (made again
   * when the looks or the means changed; no glow).
   */
  get bake(): FarBake {
    if (this.palette !== null) {
      if (this.currentBake === null || this.currentBake.palette !== this.palette || this.currentBake.glow !== this.glow) {
        this.currentBake = { palette: this.palette, glow: this.glow, glowing: hasAnyFarGlow(this.glow) };
      }
      return this.currentBake;
    }
    const at = this.paletteVersion;
    if (this.provisional === null || this.provisional.at !== at) {
      this.provisional = { at, bake: { palette: farProvisionalPalette(this.looks), glow: new Float32Array(FAR_GLOW_MATERIALS * 3), glowing: false } };
      this.provisionals++;
    }
    return this.provisional.bake;
  }

  /** Asks for a draw although the table did not change (what the glows read changed: the texture means). */
  invalidate(): void {
    this.asked = true;
    this.provisional = null;
  }

  /** Draws the palette again and reads it back, the glows taken again; the words whose colour or glow changed (every word the first time). */
  async update(renderer: FarPaletteRenderer): Promise<Uint8Array> {
    const at = this.paletteVersion;
    this.asked = false;
    if (this.order === null) {
      const raw = await this.draw(renderer, this.words);
      const order = new Uint32Array(FAR_PALETTE_WORDS);
      for (let t = 0; t < FAR_PALETTE_WORDS; t++) order[t] = raw[t * 4]! + 256 * raw[t * 4 + 1]!;
      this.order = order;
    }
    const raw = await this.draw(renderer, this.colours);
    const next = new Uint8Array(FAR_PALETTE_WORDS * 4);
    // A colour is moved as one word: this runs over the whole table each time a material's look arrives.
    const colours = new Uint32Array(raw.buffer, raw.byteOffset, FAR_PALETTE_WORDS);
    const placed = new Uint32Array(next.buffer);
    for (let t = 0; t < FAR_PALETTE_WORDS; t++) placed[this.order[t]!] = colours[t]!;
    const glow = this.glows?.() ?? this.glow;
    const glowChanged = new Uint8Array(FAR_GLOW_MATERIALS);
    for (let m = 0; m < FAR_GLOW_MATERIALS; m++) {
      const i = m * 3;
      if (glow[i] !== this.glow[i] || glow[i + 1] !== this.glow[i + 1] || glow[i + 2] !== this.glow[i + 2]) glowChanged[m] = 1;
    }
    const changed = new Uint8Array(FAR_PALETTE_WORDS);
    const old = this.palette;
    for (let w = 0; w < FAR_PALETTE_WORDS; w++) {
      const i = w * 4;
      if (old === null || old[i] !== next[i] || old[i + 1] !== next[i + 1] || old[i + 2] !== next[i + 2] || glowChanged[w & (FAR_GLOW_MATERIALS - 1)] === 1) changed[w] = 1;
    }
    const glowing = hasAnyFarGlow(glow);
    this.palette = next;
    this.provisional = null;
    this.glow = glow;
    this.currentBake = { palette: next, glow, glowing };
    this.glowTable.set(glow);
    this.drawnAt = at;
    return changed;
  }

  /** One draw of `material` over the target, read back as SIDE² RGBA texels (rows unpadded). */
  private async draw(renderer: FarPaletteRenderer, material: NodeMaterial): Promise<Uint8Array> {
    this.quad.material = material;
    drawIntoOwnTarget(renderer, this.target, () => this.quad.render(renderer as never));
    this.draws++;
    const got = await renderer.readRenderTargetPixelsAsync(this.target, 0, 0, SIDE, SIDE);
    const raw = new Uint8Array(got.buffer, got.byteOffset, got.byteLength);
    // WebGPU pads each row to 256 bytes (a row here is 1,024: none, but measured rather than assumed).
    const row = SIDE * 4;
    const stride = (raw.length - row) / (SIDE - 1);
    if (stride === row) return raw.slice(0, SIDE * row);
    const out = new Uint8Array(SIDE * row);
    for (let y = 0; y < SIDE; y++) out.set(raw.subarray(y * stride, y * stride + row), y * row);
    return out;
  }

  dispose(): void {
    this.glowTable.dispose();
    this.target.dispose();
    this.words.dispose();
    this.colours.dispose();
  }
}
