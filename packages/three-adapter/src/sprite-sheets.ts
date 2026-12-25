/**
 * The sprite sheets a view draws from: each one's pictures (`sprite-pictures.ts`), its quad, and a material for every
 * page once the page's images are here.
 *
 * A sheet is made when the first sprite shows it. It stays {@link SHEET_KEEP_MS} after the last one has gone: what a
 * game throws comes back, and its images are read once. A sheet that was edited, or one of whose images was imported
 * again, is another one from the next sprite on that takes it; the old one goes with its last sprite.
 *
 * An image that is missing leaves no hole: the page is drawn as plain rectangles, a map as if the sheet had none.
 */
import * as THREE from 'three/webgpu';
import { spriteSheetTextures, type SpriteSheet } from '@thirdlight/project-model';
import type { ResourceManager } from '@thirdlight/runtime';

import { disposeSharingGeometry } from './dispose';
import { samplerCopy } from './sampler-texture';
import type { PageTextures, SpriteMaterials } from './sprite-material';
import { SheetPictures, type PictureBounds } from './sprite-pictures';
import { textureHolds, type TextureHolds } from './texture-holds';

/** Where a view's sprites come from. */
export interface SpritesOption {
  /** A sheet of the project as it is now: asked whenever a sprite takes it, so an edited one is drawn from then on. */
  sheet(sheetId: string): SpriteSheet | undefined;
  /** A texture asset's image, whole. */
  loadTexture(assetId: string): Promise<THREE.Texture | null>;
  /** What an image is held by among the view's resources (absent: its asset's id). A host whose files change names the version too. */
  textureKey?(assetId: string): string;
  /** A problem for the game's author (an image or a frame that is missing), once each. */
  onProblem?(code: string, message: string): void;
}

/** How long a sheet no sprite shows is kept. */
export const SHEET_KEEP_MS = 10_000;

/** A page's images, in the order a material takes them. */
type Slot = keyof PageTextures;
/** Colours as an artist sees them; the rest are plain numbers. */
const COLOURS: ReadonlySet<Slot> = new Set<Slot>(['color', 'emissive', 'palette']);

/** The quad every picture is drawn on: corners 0-1 each way, put in their place by the sprite's row. */
const CORNERS = {
  position: new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3),
  normal: new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3),
  index: new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1),
} as const;

/** The quad with the space a sheet's pictures take round the pivot at any turn, which is not where its corners are. */
function quadOf({ reach, side, bottom, top }: PictureBounds): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.name = 'sprite quad';
  g.setAttribute('position', CORNERS.position);
  g.setAttribute('normal', CORNERS.normal);
  g.setIndex(CORNERS.index);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), reach);
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-side, bottom, -side), new THREE.Vector3(side, top, side));
  return g;
}

/** One sheet as it is drawn. */
export class SheetDraw {
  readonly geometry: THREE.BufferGeometry;
  /** Each page's material (null: its images are on their way). */
  readonly pages: (THREE.Material | null)[];
  /** Sprites that show it. */
  uses = 0;
  /** Let go: what still arrives for it is not used. */
  gone = false;
  /** What its materials draw with, its own. */
  readonly textures: THREE.Texture[] = [];

  constructor(
    readonly pictures: SheetPictures,
    /** What it was made from besides the record: its images' keys. */
    readonly key: string,
    readonly holder: string,
  ) {
    this.geometry = quadOf(pictures.bounds);
    this.pages = pictures.sheet.pages.map(() => null);
  }

  get id(): string {
    return this.pictures.sheet.sheetId;
  }
}

export interface SpriteSheetsHost {
  readonly option: SpritesOption;
  readonly resources: ResourceManager;
  readonly materials: SpriteMaterials;
  /** A page's images arrived: the sprites that wait for it are drawn. */
  arrived(sheet: SheetDraw): void;
  /** Keep an image at full size where images stream by the size of the surfaces they lie on: a picture's texels are all of it. */
  whole?(image: THREE.Texture): void;
  now(): number;
}

export class SpriteSheets {
  private readonly holds: TextureHolds;
  private readonly sheets = new Map<string, SheetDraw>();
  /** Sheets no sprite shows, and since when. */
  private readonly idle = new Map<SheetDraw, number>();
  /** What each image is held by, back to its asset. */
  private readonly assetOf = new Map<string, string>();
  private readonly told = new Set<string>();
  private serial = 0;
  /** Pages whose images are on their way. */
  loading = 0;

  constructor(private readonly host: SpriteSheetsHost) {
    this.holds = textureHolds(host.resources, (key) => host.option.loadTexture(this.assetOf.get(key) ?? key));
  }

  /** Sheets held (diagnostics, tests). */
  get size(): number {
    return this.sheets.size;
  }

  private keyOf(assetId: string): string {
    const key = this.host.option.textureKey?.(assetId) ?? assetId;
    this.assetOf.set(key, assetId);
    return key;
  }

  /** The sheet for one more sprite (null: the project has none of that id). */
  take(sheetId: string): SheetDraw | null {
    const record = this.host.option.sheet(sheetId);
    if (record === undefined) return null;
    const key = spriteSheetTextures(record).map((id) => this.keyOf(id)).join('|');
    let sheet = this.sheets.get(sheetId);
    if (sheet === undefined || sheet.pictures.sheet !== record || sheet.key !== key) {
      const before = sheet;
      this.serial += 1;
      sheet = new SheetDraw(new SheetPictures(record), key, `sheet${this.serial}`);
      this.sheets.set(sheetId, sheet);
      record.pages.forEach((_, i) => this.load(sheet!, i));
      // Its images are held by the new one now.
      if (before !== undefined && before.uses === 0) this.letGo(before);
    }
    sheet.uses += 1;
    this.idle.delete(sheet);
    return sheet;
  }

  /** One more user of a sheet somebody has. */
  share(sheet: SheetDraw): SheetDraw {
    sheet.uses += 1;
    return sheet;
  }

  /** A sprite shows `sheet` no more. */
  give(sheet: SheetDraw): void {
    sheet.uses -= 1;
    if (sheet.uses > 0) return;
    if (this.sheets.get(sheet.id) === sheet) this.idle.set(sheet, this.host.now());
    else this.letGo(sheet);
  }

  /** Once a frame: what nobody showed for long goes. */
  settle(): void {
    if (this.idle.size === 0) return;
    const now = this.host.now();
    for (const [sheet, since] of this.idle) if (now - since >= SHEET_KEEP_MS) this.letGo(sheet);
  }

  private load(sheet: SheetDraw, i: number): void {
    const { palette, pages } = sheet.pictures.sheet;
    const { color, normal, packed, emissive } = pages[i]!;
    const images = new Map<Slot, THREE.Texture | null>();
    const waits: Promise<void>[] = [];
    for (const [slot, id] of Object.entries({ color, normal, packed, emissive, palette }) as [Slot, string | undefined][]) {
      if (id === undefined) continue;
      const key = this.keyOf(id);
      const here = this.holds.now(key, sheet.holder);
      if (here !== undefined) images.set(slot, here);
      else waits.push(this.holds.get(key, sheet.holder).then((t) => void images.set(slot, t)));
      if (here === undefined) images.set(slot, null);
    }
    const make = (): void => {
      if (sheet.gone) return;
      for (const [slot, t] of images) if (t === null) this.tell(`${sheet.key}|${i}|${slot}`, 'sprite_image_missing', `Sprite sheet "${sheet.pictures.sheet.name}": the ${slot} image of page ${i + 1} is not available.`);
      sheet.pages[i] = this.host.materials.make(this.pageOf(sheet, images), sheet.pictures.bounds.reach);
    };
    if (waits.length === 0) {
      make();
      return;
    }
    this.loading += 1;
    void Promise.all(waits).then(() => {
      this.loading -= 1;
      make();
      this.host.arrived(sheet);
    });
  }

  /** The images as a page's material reads them: copies of the sheet's own (the images are shared with whoever else draws them). */
  private pageOf(sheet: SheetDraw, images: ReadonlyMap<Slot, THREE.Texture | null>): PageTextures {
    for (const t of images.values()) if (t !== null) this.host.whole?.(t);
    const own = <T extends THREE.Texture>(t: T): T => {
      sheet.textures.push(t);
      return t;
    };
    const page = images.get('color') ?? null;
    const indexed = page !== null && (images.get('palette') ?? null) !== null;
    if (page === null) return { color: own(plainPage()) };
    const out: Partial<Record<Slot, THREE.Texture>> = {};
    for (const [slot, t] of images) {
      if (t === null || (slot === 'palette' && !indexed)) continue;
      // A page of a sheet with a palette holds no colours: its red names one.
      const colour = COLOURS.has(slot) && !(slot === 'color' && indexed);
      const copy = own(samplerCopy(t, { colorSpace: colour ? 'srgb' : 'linear', wrap: 'clamp', filter: 'nearest' }));
      // Read by whole texels: no smaller ones are asked for.
      copy.generateMipmaps = false;
      out[slot] = copy;
    }
    return out as PageTextures;
  }

  /** A problem for the author, once. */
  tell(key: string, code: string, message: string): void {
    if (this.told.has(key)) return;
    this.told.add(key);
    this.host.option.onProblem?.(code, message);
  }

  private letGo(sheet: SheetDraw): void {
    sheet.gone = true;
    this.idle.delete(sheet);
    if (this.sheets.get(sheet.id) === sheet) this.sheets.delete(sheet.id);
    for (const m of sheet.pages) m?.dispose();
    disposeSharingGeometry(sheet.geometry, []);
    for (const t of sheet.textures) t.dispose();
    this.holds.releaseHolder(sheet.holder);
  }

  dispose(): void {
    for (const sheet of [...this.sheets.values(), ...this.idle.keys()]) if (!sheet.gone) this.letGo(sheet);
  }
}

/** A page whose image is missing: one white texel, which every frame of it is read from. */
function plainPage(): THREE.Texture {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
