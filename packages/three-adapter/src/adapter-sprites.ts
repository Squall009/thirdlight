/**
 * The sprites of the loaded scenes, kept as they are drawn: each one's row (`sprite-rows.ts`) says every frame what its
 * object shows, how it looks and where it was drawn last.
 *
 * - The simulation says what a sprite shows (`WrittenVisuals.pictures`), and this view which side of it: from where the
 *   figure faces and how the view looks over the ground. Where nothing is simulated a sprite shows the first picture of
 *   what it would play.
 * - The pictures of a split screen draw the same sprites, each the side its own view has of them ({@link Side}). One
 *   that lies on another page than the first picture's side has a draw there, for that picture alone. A sprite's
 *   shadow, and what a ray meets of it, are of what the first picture shows.
 * - A row is written when something of it changed. A sprite that stands still, seen by a camera that does not turn,
 *   costs a comparison; a camera that turns asks for the sides again, and writes the rows of those that show another.
 * - What was drawn last counts from drawn frames: one that was prepared and held back changes nothing.
 * - A sprite is drawn once its page's images are here, and shows what it showed before until then. The first picture
 *   waits for the images the start scenes show.
 * - Its shadow is drawn turned to each light (`sprite-light.ts`), and the maps it is drawn in are kept while nothing in
 *   them changes: another picture, or the picture running another way, is told to them. A sprite of an object that never
 *   moves casts into the map of what never moves, as long as it shows one picture; one that changes casts as what moves
 *   does, until it has been quiet for a while.
 */
import * as THREE from 'three';
import { SPRITE_DEFAULTS, type SpriteComponent, type SpriteLookOverride } from '@thirdlight/project-model';
import type { ResourceManager, SpritePicture } from '@thirdlight/runtime';

import { BATCH_KEY } from './batching';
import { applyEntityRenderFlags } from './entity-render-flags';
import { pinBuilds } from './node-builds';
import type { RegionUploadRenderer } from './region-texture';
import { FRESH_FRAMES, SpriteMaterials } from './sprite-material';
import { angleInPicture, firstPicture, groundRight, rayHitsPicture, type PicturePlace, type ShownFrame } from './sprite-pictures';
import { MOVING_CASTER_KEY, STATIC_CASTER_KEY } from './shadow-casters';
import { SUBJECT_DRAW_KEY } from './see-through';
import { looksUpAside } from './shadow-view-footprint';
import { drawForView, FACING, SPRITE_ROW_KEY, SpriteRows, type SpriteLookValues } from './sprite-rows';
import { SpriteSheets, type SheetDraw, type SpritesOption } from './sprite-sheets';
import { maxScaleOf } from './view-cull';
import { viewNumberOf } from './view-hidden';

/** What the simulation says of its sprites, by object. */
export interface SpritesWritten {
  readonly sprites?: ReadonlyMap<string, SpriteLookOverride>;
  readonly pictures?: ReadonlyMap<string, SpritePicture>;
}

/** A view a frame draws. */
export interface SpriteView {
  readonly camera: THREE.Camera;
  readonly frustum: THREE.Frustum;
}

/** One of the views of a split screen's further pictures, from frame to frame. */
interface FurtherView {
  readonly number: number;
  /** Its right on the ground, as last drawn. */
  readonly right: [number, number];
  frustum: THREE.Frustum;
  /** It turned: every sprite is asked again for the side it has of it. */
  turned: boolean;
}

export interface SpriteDrawDiagnostics {
  readonly sprites: number;
  /** Sprites that wait for their images. */
  readonly waiting: number;
  readonly sheets: number;
  /** Kinds of page drawn: each has a program of its own. */
  readonly kinds: number;
  /** Bytes of rows sent for the last frame. */
  readonly rowBytes: number;
}

export interface AdapterSpritesHost {
  readonly option: SpritesOption;
  readonly resources: ResourceManager;
  /** The node an object's drawables hang on. */
  nodeFor(entityId: string): THREE.Object3D | undefined;
  /** A sprite's page, sheet or visibility changed: it is grouped again. */
  regroup(mesh: THREE.Object3D): void;
  /** Keep an image at full size where images stream (absent: none does). */
  whole?(image: THREE.Texture): void;
  /** Images arrived, or a sprite came into the scene with them: a view that draws on demand draws again. */
  changed(): void;
  /** What casting sprite `mesh` throws its shadow with changed, all of it within `around`: the maps that hold it are drawn again. */
  shadowChanged(mesh: THREE.Mesh, around: THREE.Sphere): void;
  now(): number;
}

/** What a mesh is made with before its first picture is here (it is in no scene until then). */
const BARE = { geometry: new THREE.BufferGeometry(), material: new THREE.MeshBasicMaterial() } as const;
/** A flash that changes by this much at once is a blink, seen as it is in the frame it comes. */
const BLINK = 0.25;
/** The ways a picture runs for a light, along the ground (x, z): the view's right, to the nearest eighth of a turn. */
const RUNS = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)] as const);
/** It follows the view once that has turned this far from it, three sixteenths of a turn (a cosine), so one that swings to and fro redraws no map. */
const RUNS_UNTIL = Math.cos((3 * Math.PI) / 8);
/** How long a sprite of an object that never moves shows one picture before its shadow is kept (ms), twice as long each time it did not last, up to the most. */
const REST_MS = 2000;
const REST_MOST_MS = 60_000;
/** The parts of a matrix a sprite stands by: its X and Y axes and its place. */
const PLACE = [0, 1, 2, 4, 5, 6, 12, 13, 14] as const;

function samePlace(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (const i of PLACE) if (a[i] !== b[i]) return false;
  return true;
}

const rgb = (hex: string): number => parseInt(hex.slice(1), 16);

function lookOf(c: SpriteComponent, over: SpriteLookOverride | undefined): SpriteLookValues {
  const v = { ...SPRITE_DEFAULTS, ...c, ...over };
  return { tint: rgb(v.tint), flash: rgb(v.flash), flashAmount: v.flashAmount, cutoff: v.cutoff, lightWrap: v.lightWrap, paletteRow: v.paletteRow, inFocus: v.inFocus, facing: FACING[v.facing] };
}

/** What a further picture shows of a sprite. */
interface Side {
  /** From which side, by its place in `SPRITE_DIRECTIONS` (-1: from none yet). */
  side: number;
  shown: ShownFrame | null;
  /** The page that is on, and whether it is another than the sprite's own draw has. */
  page: THREE.Material | null;
  apart: boolean;
  /** The page of the side the view has of it has no images yet: it shows another meanwhile. */
  waits: boolean;
  /** The draw there for this picture alone (null: no side of it needed one yet). */
  draw: THREE.Mesh | null;
}

const samePicture = (a: ShownFrame | null, b: ShownFrame | null): boolean => a !== null && b !== null && a.frame === b.frame && a.mirrored === b.mirrored;

/** One sprite as it is drawn. */
interface Drawn {
  readonly id: string;
  readonly mesh: THREE.Mesh;
  readonly component: SpriteComponent;
  /** All its object's components. */
  readonly components: unknown;
  readonly row: number;
  /** The sheet its picture names, and that sheet as drawn (null: the project has none of that name). */
  sheetId: string;
  sheet: SheetDraw | null;
  /** The sheet its mesh draws from: the one before while the images of `sheet` are on their way (null: it draws nothing). */
  worn: SheetDraw | null;
  /** What it shows where nothing is simulated. */
  first: SpritePicture;
  /** What it was last asked to show, and from which side, by its place in `SPRITE_DIRECTIONS` (-1: from none yet). */
  picture: SpritePicture | null;
  side: number;
  /** That picture's page has no images yet: the mesh shows the one before. */
  waits: boolean;
  /** The picture on its mesh. */
  shown: ShownFrame | null;
  /** What the further pictures show of it, by their numbers. */
  readonly sides: (Side | undefined)[];
  /** The look last written, and the values of the script it came from (null: none was written yet). */
  look: SpriteLookValues | null;
  over: SpriteLookOverride | undefined;
  /** Its matrix in the last frame drawn (null: it was not in that frame). */
  last: number[] | null;
  /** The way its picture runs for a light, by its place in {@link RUNS} (-1: none yet). */
  runs: number;
  /** Its object never moves. */
  readonly still: boolean;
  /** How long it must show one picture before its shadow is kept again (ms). */
  rest: number;
}

export class AdapterSprites {
  private readonly rows = new SpriteRows();
  private readonly materials = new SpriteMaterials(this.rows);
  private readonly sheets: SpriteSheets;
  private readonly drawnOnes = new Map<string, Drawn>();
  /** Sprites whose last place is another once the frame prepared is drawn: they moved, or were not in the frame before. */
  private readonly placed: Drawn[] = [];
  /** Sprites of objects that never move which cast as what moves does now, and when their shadow last changed. */
  private readonly restless = new Map<Drawn, number>();
  /** The view's right on the ground, and its right and up, as last drawn. */
  private readonly right: [number, number] = [Number.NaN, 0];
  private readonly nextRight: [number, number] = [1, 0];
  /** The further pictures of the frame prepared. */
  private further: readonly FurtherView[] = [];
  private readonly boardRight: [number, number] = [1, 0];
  private readonly viewMatrix = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  /** The frame a picture in view last changed in. */
  private changedIn = Number.NEGATIVE_INFINITY;
  /** A sprite came into the scene in the frame prepared now. */
  private joined = false;
  private rowBytes = 0;
  /** The most a sprite has reached from where it stands (m). */
  private reach = 0;
  private readonly offAside: () => void;
  /** A walk back to a kind of sprite that was away builds no program again. */
  private readonly unpin = pinBuilds((o) => this.materials.made.has((o as THREE.Mesh | null)?.material as THREE.Material));

  constructor(private readonly host: AdapterSpritesHost) {
    this.offAside = looksUpAside(this);
    this.sheets = new SpriteSheets({
      option: host.option,
      resources: host.resources,
      materials: this.materials,
      arrived: (sheet) => {
        // Asked for again: the next frame finds the page here.
        for (const s of this.drawnOnes.values()) if (s.sheet === sheet && (s.waits || s.sides.some((v) => v?.waits === true))) s.picture = null;
        host.changed();
      },
      ...(host.whole !== undefined ? { whole: (image: THREE.Texture) => host.whole!(image) } : {}),
      now: () => host.now(),
    });
  }

  /** A pixel's shadow is looked up where it lies on a card turned to the light (sprite-light.ts): as far off as turning the picture about its foot takes it. */
  get shadowLookupM(): number {
    return this.drawnOnes.size === 0 ? 0 : 2 * this.reach;
  }

  /** An object's sprite comes into the view (`still`: the object never moves). */
  realize(entityId: string, component: SpriteComponent, components: unknown, still = false): void {
    const row = this.rows.take();
    const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(BARE.geometry, BARE.material);
    mesh.name = 'sprite';
    mesh.userData[SPRITE_ROW_KEY] = row;
    mesh.userData[BATCH_KEY] = true;
    if (still) mesh.userData[STATIC_CASTER_KEY] = true;
    applyEntityRenderFlags(mesh, components);
    const s: Drawn = { id: entityId, mesh, component, components, row, sheetId: component.sheet, sheet: null, worn: null, first: firstPicture(component, []), picture: null, side: -1, waits: false, shown: null, sides: [], look: null, over: undefined, last: null, runs: -1, still, rest: REST_MS };
    mesh.raycast = (ray, hits) => this.hit(s, ray, hits);
    this.drawnOnes.set(entityId, s);
    this.open(s, component.sheet);
  }

  /** An object's sprite leaves (its mesh leaves with the object's node). */
  release(entityId: string): void {
    const s = this.drawnOnes.get(entityId);
    if (s === undefined) return;
    this.drawnOnes.delete(entityId);
    this.restless.delete(s);
    this.rows.give(s.row);
    if (s.sheet !== null) this.sheets.give(s.sheet);
    if (s.worn !== null) this.sheets.give(s.worn);
  }

  /** The mesh an object's sprite is drawn with (null: it has none, or nothing of it can be drawn yet). */
  meshOf(entityId: string): THREE.Mesh | null {
    const s = this.drawnOnes.get(entityId);
    return s === undefined || s.mesh.parent === null ? null : s.mesh;
  }

  /** The first picture waits for the images of the sprites it shows. */
  get holdsStart(): boolean {
    return this.sheets.loading > 0;
  }

  /** A picture in the view is still new: the frames so far are not yet what a still view would settle on. */
  animating(): boolean {
    const age = this.rows.now - this.changedIn;
    return age >= 0 && age < FRESH_FRAMES;
  }

  /**
   * What every sprite shows in the frame prepared now (its objects placed, its cameras posed), in each of its `views`,
   * the first picture's first. `hidden`: objects that are not drawn now, their children included.
   */
  frame(renderer: RegionUploadRenderer, views: readonly SpriteView[], hidden: ReadonlySet<string>, written: SpritesWritten | undefined): void {
    this.sheets.settle();
    this.placed.length = 0;
    this.rowBytes = 0;
    if (this.drawnOnes.size === 0) return;
    const { camera, frustum } = views[0]!;
    this.viewMatrix.copy(camera.matrixWorld);
    const turned = this.turn(camera, this.right);
    this.follow(views);
    const some = hidden.size > 0;
    for (const s of this.drawnOnes.values()) {
      if (some && hidden.has(s.id)) {
        s.last = null;
        continue;
      }
      // One that is not in the scene yet stands where its object does.
      if (s.mesh.parent === null) s.mesh.matrixWorld.copy(this.host.nodeFor(s.id)?.matrixWorld ?? s.mesh.matrix);
      const picture = written?.pictures?.get(s.id) ?? s.first;
      if (picture.sheet !== s.sheetId) this.open(s, picture.sheet);
      const over = written?.sprites?.get(s.id);
      if (s.look === null || over !== s.over) this.look(s, over);
      // One that was not in the last frame is new to this one: nothing on the screen is its own.
      const back = s.last === null;
      const stays = !back && samePlace(s.mesh.matrixWorld.elements, s.last!);
      if (!stays) {
        this.placed.push(s);
        this.reach = Math.max(this.reach, this.around(s).radius);
      }
      if (!stays && !back) {
        this.rows.moved(s.row, s.last!);
        this.reshaped(s, false);
      }
      const asks = !stays || picture !== s.picture;
      const [shown, page] = [s.shown, s.mesh.material];
      if (asks || turned) this.pick(s, picture, back, frustum);
      const other = asks || s.shown !== shown || s.mesh.material !== page;
      for (const v of this.further) if (other || v.turned || s.sides[v.number] === undefined) this.pickFor(s, v, back);
    }
    if (this.restless.size > 0) this.settle();
    this.rowBytes = this.rows.upload(renderer);
    if (!this.joined) return;
    this.joined = false;
    this.host.changed();
  }

  /** The picture `camera` sees is drawn next. */
  enter(camera: THREE.Camera): void {
    this.rows.enter(viewNumberOf(camera));
  }

  /** How `camera` looks over the ground now, kept in `right`; whether that is another way than before. */
  private turn(camera: THREE.Camera, right: [number, number]): boolean {
    const [x, z] = groundRight(camera.matrixWorld.elements, this.nextRight);
    if (x === right[0] && z === right[1]) return false;
    [right[0], right[1]] = [x, z];
    return true;
  }

  /** The further pictures of this frame. One that is not among them any more takes along what it had of its own. */
  private follow(views: readonly SpriteView[]): void {
    const before = this.further;
    if (views.length === 1 && before.length === 0) return;
    this.further = views.slice(1).map(({ camera, frustum }) => {
      const number = viewNumberOf(camera);
      const v = before.find((w) => w.number === number) ?? { number, right: [Number.NaN, 0], frustum, turned: true };
      this.rows.hold(number + 1);
      return Object.assign(v, { frustum, turned: this.turn(camera, v.right) });
    });
    for (const { number } of before) if (!this.further.some((v) => v.number === number)) for (const s of this.drawnOnes.values()) this.leave(s, number);
  }

  /** The frame prepared is on the screen. */
  drawn(): void {
    for (const s of this.placed) s.last = s.mesh.matrixWorld.toArray(s.last ?? []);
    this.placed.length = 0;
    this.rows.drawn();
  }

  /** The pictures of `s` are the sheet `sheetId`'s from now on. */
  private open(s: Drawn, sheetId: string): void {
    const before = s.sheet;
    s.sheetId = sheetId;
    s.sheet = this.sheets.take(sheetId);
    if (before !== null) this.sheets.give(before);
    this.reach = Math.max(this.reach, this.around(s).radius);
    if (sheetId === s.component.sheet) s.first = firstPicture(s.component, s.sheet?.pictures.sheet.animations ?? []);
    s.picture = null;
    if (s.sheet === null) this.sheets.tell(`sheet|${sheetId}`, 'sprite_sheet_missing', `A sprite shows the sprite sheet "${sheetId}", which this project does not have.`);
  }

  private look(s: Drawn, over: SpriteLookOverride | undefined): void {
    const now = lookOf(s.component, over);
    const was = s.look;
    s.over = over;
    s.look = now;
    this.rows.look(s.row, now);
    if (was !== null && was.cutoff !== now.cutoff) this.reshaped(s);
    // Other colours at once are another picture. A tint that fades is not: new in every frame, it would never settle.
    if (was !== null && (was.paletteRow !== now.paletteRow || Math.abs(now.flashAmount - was.flashAmount) >= BLINK)) this.rows.renew(s.row);
  }

  /** The angle of the way `s` faces to its picture, for a view whose right on the ground this is. */
  private angleOf(s: Drawn, { direction }: SpritePicture, right: readonly [number, number]): number {
    const e = s.mesh.matrixWorld.elements;
    const [x, z] = typeof direction === 'number' ? [Math.sin(direction), Math.cos(direction)] : [e[8]!, e[10]!];
    // A board does not turn: the side it shows is the one it is painted with.
    return angleInPicture(x, z, s.look!.facing === FACING.fixed ? groundRight(e, this.boardRight) : right);
  }

  /** The way `s`'s picture runs for a light follows the view, in steps; whether it took one. */
  private aim(s: Drawn): boolean {
    const [x, z] = this.right;
    const along = ([rx, rz]: readonly [number, number]): number => rx * x + rz * z;
    if (s.runs >= 0 && along(RUNS[s.runs]!) >= RUNS_UNTIL) return false;
    s.runs = RUNS.reduce((best, way, i) => (along(way) > along(RUNS[best]!) ? i : best), 0);
    this.rows.cast(s.row, (s.runs * Math.PI) / 4);
    // A board's picture does not turn, for a light or for a view.
    return s.look!.facing !== FACING.fixed;
  }

  /** The space `s`'s pictures take where it stands: those of the sheet it wears and of the one it comes to. */
  private around({ mesh, sheet }: Drawn): THREE.Sphere {
    this.sphere.center.setFromMatrixPosition(mesh.matrixWorld);
    this.sphere.radius = Math.max(mesh.geometry.boundingSphere?.radius ?? 0, sheet?.pictures.bounds.reach ?? 0) * maxScaleOf(mesh.matrixWorld.elements);
    return this.sphere;
  }

  /**
   * The shadow of `s` is another one from now on. One whose shadow is kept casts as what moves does from here (`tell`:
   * the maps have not heard of it otherwise; the scene tells them itself of an object that moved).
   */
  private reshaped(s: Drawn, tell = true): void {
    const { mesh } = s;
    if (!mesh.castShadow || mesh.parent === null) return;
    if (tell) this.host.shadowChanged(mesh, this.around(s));
    if (!s.still) return;
    if (!this.restless.has(s)) {
      mesh.userData[MOVING_CASTER_KEY] = true;
      this.host.regroup(mesh);
    }
    this.restless.set(s, this.host.now());
  }

  /** Those whose shadow has stayed the same for long enough are kept from now on. */
  private settle(): void {
    const now = this.host.now();
    for (const [s, since] of this.restless) {
      if (now - since < s.rest) continue;
      this.restless.delete(s);
      s.rest = Math.min(2 * s.rest, REST_MOST_MS);
      delete s.mesh.userData[MOVING_CASTER_KEY];
      this.host.shadowChanged(s.mesh, this.around(s));
      this.host.regroup(s.mesh);
    }
  }

  /** What the first picture sees of `picture` (`back`: it was not in the last frame). */
  private pick(s: Drawn, picture: SpritePicture, back: boolean, frustum: THREE.Frustum): void {
    const pictures = s.sheet?.pictures;
    if (pictures === undefined) {
      s.picture = picture;
      return this.bare(s);
    }
    if (picture !== s.picture && picture.frame !== null && !pictures.has(picture)) {
      const { name, sheetId } = pictures.sheet;
      this.sheets.tell(`frame|${sheetId}|${picture.frame}`, 'sprite_frame_missing', `Sprite sheet "${name}" has no frame "${picture.frame}": its first picture is shown.`);
    }
    // Only the way it runs is another: its shadow is told once, and kept as before.
    if (this.aim(s) && s.shown !== null && s.mesh.castShadow && s.mesh.parent !== null) this.host.shadowChanged(s.mesh, this.around(s));
    const side = pictures.side(picture, this.angleOf(s, picture, this.right), s.side);
    if (!back && side === s.side && picture === s.picture) return;
    s.side = side;
    s.picture = picture;
    const now = pictures.show(picture, side);
    if (now === null) return this.bare(s);
    const page = s.sheet!.pages[now.frame.page] ?? null;
    s.waits = page === null;
    if (page === null) return;
    const was = s.shown;
    s.shown = now;
    const same = was !== null && was.frame === now.frame && was.mirrored === now.mirrored;
    if (back || !same) {
      this.rows.picture(s.row, now);
      if (frustum.intersectsSphere(this.around(s))) this.changedIn = this.rows.now;
    }
    if (was !== null && !same) this.reshaped(s);
    this.dress(s, page);
  }

  /** What further picture `v` sees of `s`, once the first one's is settled (`back`: it was not in the last frame). */
  private pickFor(s: Drawn, v: FurtherView, back: boolean): void {
    const seen = (s.sides[v.number] ??= { side: -1, shown: null, page: null, apart: false, waits: false, draw: null });
    const page = s.shown === null ? null : (s.mesh.material as THREE.Material);
    let [now, on] = [s.shown, page];
    seen.waits = false;
    // While the first picture still shows what was before, so does this one.
    if (page !== null && !s.waits) {
      const pictures = s.sheet!.pictures;
      seen.side = pictures.side(s.picture!, this.angleOf(s, s.picture!, v.right), seen.side);
      const own = pictures.show(s.picture!, seen.side);
      const at = own === null ? null : (s.sheet!.pages[own.frame.page] ?? null);
      seen.waits = at === null;
      if (at !== null) [now, on] = [own, at];
    }
    // (What it showed stays while images are on their way, as long as its sheet is worn: not the first one's side for that while.)
    if ((s.waits || seen.waits) && seen.shown !== null && s.worn!.pages.includes(seen.page)) [now, on] = [seen.shown, seen.page];
    const apart = on !== page;
    if (now === null ? seen.shown !== null : back || apart !== seen.apart || !samePicture(seen.shown, now)) {
      this.rows.picture(s.row, now, v.number, apart);
      if (now !== null && v.frustum.intersectsSphere(this.around(s))) this.changedIn = this.rows.now;
    }
    Object.assign(seen, { shown: now, page: on, apart });
    if (apart) this.drawFor(s, v.number, seen, on!);
    // A draw of a sheet that is worn no more: its page may go.
    else if (seen.draw !== null && seen.draw.geometry !== s.worn?.geometry) this.undraw(seen);
  }

  /** `s` as further picture `view` shows it, from the page its own draw does not have. */
  private drawFor(s: Drawn, view: number, seen: Side, page: THREE.Material): void {
    const { geometry } = s.mesh;
    if (seen.draw !== null) {
      if (seen.draw.material === page && seen.draw.geometry === geometry) return;
      Object.assign(seen.draw, { material: page, geometry });
      return this.host.regroup(seen.draw);
    }
    const draw = (seen.draw = new THREE.Mesh(geometry, page));
    draw.name = 'sprite';
    draw.userData[SPRITE_ROW_KEY] = drawForView(s.row, view);
    draw.userData[BATCH_KEY] = true;
    // (What see-through is for is marked on the draws its object has when that begins.)
    if (s.mesh.userData[SUBJECT_DRAW_KEY] === true) draw.userData[SUBJECT_DRAW_KEY] = true;
    applyEntityRenderFlags(draw, s.components);
    draw.castShadow = false;
    draw.raycast = () => undefined;
    draw.matrixWorld.copy(s.mesh.matrixWorld);
    this.host.nodeFor(s.id)?.add(draw);
    this.joined = true;
  }

  private undraw(seen: Side): void {
    seen.draw?.removeFromParent();
    seen.draw = null;
  }

  /** Further picture `view` is not drawn any more. */
  private leave(s: Drawn, view: number): void {
    const seen = s.sides[view];
    if (seen === undefined) return;
    this.undraw(seen);
    this.rows.picture(s.row, null, view);
    s.sides[view] = undefined;
  }

  /** Draw `s` with the material of the page its picture is on. */
  private dress(s: Drawn, page: THREE.Material): void {
    const { mesh } = s;
    if (mesh.parent !== null && mesh.visible && mesh.material === page) return;
    if (s.worn !== s.sheet) {
      if (s.worn !== null) this.sheets.give(s.worn);
      s.worn = this.sheets.share(s.sheet!);
      mesh.geometry = s.worn.geometry;
    }
    mesh.material = page;
    mesh.visible = true;
    if (mesh.parent !== null) return this.host.regroup(mesh);
    this.host.nodeFor(s.id)?.add(mesh);
    this.joined = true;
  }

  /** `s` has nothing to show. */
  private bare(s: Drawn): void {
    const { mesh } = s;
    s.waits = false;
    s.shown = null;
    if (s.worn !== null) this.sheets.give(s.worn);
    s.worn = null;
    if (mesh.parent === null || !mesh.visible) return;
    this.reshaped(s);
    mesh.visible = false;
    this.host.regroup(mesh);
  }

  /** Where `s`'s picture stands as the view last drew it: what the vertex stage makes of its row. */
  private placeOf(s: Drawn): PicturePlace {
    const e = s.mesh.matrixWorld.elements;
    const v = this.viewMatrix.elements;
    const pivot = [e[12]!, e[13]!, e[14]!];
    const { facing } = s.look!;
    if (facing === FACING.fixed) return { pivot, right: [e[0]!, e[1]!, e[2]!], up: [e[4]!, e[5]!, e[6]!] };
    const [w, h] = [Math.hypot(e[0]!, e[1]!, e[2]!), Math.hypot(e[4]!, e[5]!, e[6]!)];
    if (facing === FACING.camera) return { pivot, right: [v[0]! * w, v[1]! * w, v[2]! * w], up: [v[4]! * h, v[5]! * h, v[6]! * h] };
    return { pivot, right: [this.right[0] * w, 0, this.right[1] * w], up: [0, h, 0] };
  }

  /** A ray against the picture (its frame, the clear part too), not against the quad three knows. */
  private hit(s: Drawn, ray: THREE.Raycaster, hits: THREE.Intersection[]): void {
    if (s.shown === null || s.look === null || !s.mesh.visible) return;
    const { origin, direction } = ray.ray;
    const place = this.placeOf(s);
    const distance = rayHitsPicture(origin.toArray(), direction.toArray(), place, s.shown);
    if (distance === null || distance < ray.near || distance > ray.far) return;
    const out = new THREE.Vector3(...place.right).cross(new THREE.Vector3(...place.up)).transformDirection(s.mesh.matrixWorld.clone().invert());
    hits.push({ distance, point: ray.ray.at(distance, new THREE.Vector3()), object: s.mesh, faceIndex: 0, face: { a: 0, b: 1, c: 2, normal: out, materialIndex: 0 } });
  }

  diagnostics(): SpriteDrawDiagnostics {
    let waiting = 0;
    for (const s of this.drawnOnes.values()) if (s.waits) waiting += 1;
    return { sprites: this.drawnOnes.size, waiting, sheets: this.sheets.size, kinds: this.materials.size, rowBytes: this.rowBytes };
  }

  dispose(): void {
    this.unpin();
    this.offAside();
    this.drawnOnes.clear();
    this.sheets.dispose();
    this.rows.dispose();
  }
}
