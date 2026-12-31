/**
 * Which of a voxel world's near draws each picture of a split screen shows.
 *
 * A world several views look at is loaded and drawn once, with the ground round every player in it. A picture shows
 * the part of it that is its own view's (`@thirdlight/voxel` view-parts.ts), as the only view's picture does, and the
 * far field past it; the ground another player stands on far away is far land to this one. The batches tell the parts
 * by the views' names, and the page which picture is which view's ({@link WorldPicture}). Until parts are told every
 * picture shows all there is.
 */
import type * as THREE from 'three';
import { inViewPart, NEAR_LEVEL_NONE, type NearCoverWire, type ViewPart, type ViewPartWire } from '@thirdlight/voxel';

import { MOST_VIEWS } from './view-cull';
import type { FarCover } from './voxel-far-common';
import { LeavingChunks, levelInWire, type ChunkAt, type FadingDraws } from './voxel-near-fades';

/** A picture that shows the voxel worlds. */
export interface WorldPicture {
  /** Its number: what a camera is told by (view-hidden.ts), 0 for the first. */
  readonly slot: number;
  /** Its view's name as the simulation gives it (null: its host names none, and it shows the first part there is). */
  readonly name: string | null;
  readonly camera: THREE.Camera;
  /** The lines it is drawn with (absent: not known). */
  readonly lines?: number;
}

/** Of the pictures, what says whose part each shows. */
type Seat = Pick<WorldPicture, 'slot' | 'name'>;

/** A page that says nothing of its pictures has one. */
const ALONE: readonly Seat[] = [{ slot: 0, name: null }];

/** No part among those told is this picture's view's: it shows nothing near. */
const NO_PART = -1;
/** No picture has this number. */
const NO_PICTURE = -2;

export class NearParts {
  /** The parts as last told (none: every picture shows everything). */
  private told: readonly ViewPart[] = [];
  private seats: readonly Seat[] = ALONE;
  /** Which part each picture shows, by the picture's number. */
  private readonly shows = new Int8Array(MOST_VIEWS).fill(NO_PICTURE);

  constructor() {
    this.match();
  }

  /** The views' parts from now on; false: nobody shows anything else for it. */
  tell(parts: readonly ViewPart[]): boolean {
    const was = this.told;
    this.told = parts;
    const same = parts.length === was.length && parts.every((p, i) => p.view === was[i]!.view && p.reach === was[i]!.reach && p.at[0] === was[i]!.at[0] && p.at[1] === was[i]!.at[1]);
    if (!same) this.match();
    return !same;
  }

  /** The pictures there are from now on; false: as they were. */
  seat(pictures: readonly Seat[]): boolean {
    const was = this.seats;
    if (pictures.length === was.length && pictures.every((p, i) => p.slot === was[i]!.slot && p.name === was[i]!.name)) return false;
    this.seats = pictures.map(({ slot, name }) => ({ slot, name }));
    this.match();
    return true;
  }

  private match(): void {
    this.shows.fill(NO_PICTURE);
    for (const { slot, name } of this.seats) this.shows[slot] = name === null ? 0 : this.told.findIndex((p) => p.view === name);
  }

  /** Which of the parts told picture `slot` shows (null: none of them). A number no picture has is answered as the first picture's. */
  of(slot: number): number | null {
    if (this.told.length === 0) return 0;
    const at = this.shows[slot] ?? NO_PICTURE;
    const part = at === NO_PICTURE ? this.shows[this.seats[0]?.slot ?? 0]! : at;
    return part === NO_PART ? null : part;
  }

  /** Whether every picture shows a part that is its own view's, where there are several: a view that has only just begun to look has none yet. */
  get complete(): boolean {
    return this.seats.length === 1 || (this.told.length > 0 && this.seats.every(({ slot }) => this.shows[slot] !== NO_PART));
  }

  /** The numbers no picture has (bits). */
  get empty(): number {
    let bits = 0;
    for (let k = 0; k < MOST_VIEWS; k += 1) if (this.shows[k] === NO_PICTURE) bits |= 1 << k;
    return bits;
  }

  /** The pictures (bits by their numbers) that do not show a square of ground: its low corner and its side (cells). */
  leftOut(x: number, z: number, side: number): number {
    if (this.told.length === 0) return 0;
    let bits = 0;
    for (const { slot } of this.seats) {
      const part = this.shows[slot]!;
      if (part === NO_PART || !inViewPart(this.told[part]!, x, z, side)) bits |= 1 << slot;
    }
    return bits;
  }
}

/**
 * A chunk view's near draws in its pictures: the batches tell the views' parts and where each draws, the page its
 * pictures, and every draw is put into those that show it whenever either changes.
 */
export class NearShown {
  readonly parts = new NearParts();
  /** Chunks that are gone and still fade out. */
  private readonly leaving: LeavingChunks;

  constructor(
    /** A chunk's side (cells). */
    private readonly edge: number,
    /** Where the near field hides the far field, a cover for each part. */
    private readonly cover: () => FarCover,
    /** Puts every near draw into the pictures that show it (each by {@link leftOut}). */
    private readonly show: () => void,
    /** Its chunks, which fade in and out. */
    private readonly draws: FadingDraws,
  ) {
    this.leaving = new LeavingChunks(draws);
  }

  /** The pictures that show the world from now on: each draws the part of the near field that is its view's, and the far field where that ends. */
  seat(pictures: readonly WorldPicture[]): void {
    if (!this.parts.seat(pictures)) return;
    this.cover().seated();
    this.show();
  }

  /**
   * A batch's near cover, where its draws are everybody's, or its views' parts of them (after the draws themselves are
   * shown): each is in the pictures of the views it is in the part of. Everybody's chunks begin to fade in, or out.
   */
  tell(cover: NearCoverWire | undefined, parts: readonly ViewPartWire[] | undefined): void {
    const told = parts ?? (cover === undefined ? undefined : []);
    if (told !== undefined) {
      const changed = this.parts.tell(told);
      if (parts !== undefined) this.cover().setParts(parts);
      else this.cover().set(cover!, this.leaving.all(), (at) => this.draws.whole(at));
      if (changed) this.show();
    }
    this.settle();
  }

  /**
   * A level-0 chunk goes, and the near field draws as `cover` says from now on ({@link tell} is told so after): where
   * nothing near takes its place its draw stays until it has faded into the far field. False: it does not fade, and is
   * to be removed.
   */
  leave(at: ChunkAt, cover: NearCoverWire | undefined): boolean {
    const { fading, last } = this.cover();
    if (!fading || last === null || cover === undefined || !this.draws.has(at) || this.draws.whole(at)) return false;
    if (levelInWire(last, ...at) === NEAR_LEVEL_NONE || levelInWire(cover, ...at) !== NEAR_LEVEL_NONE) return false;
    this.leaving.keep(at);
    return true;
  }

  /** A chunk's draw is taken away, or another takes its place. */
  gone(cx: number, cy: number, cz: number): void {
    this.leaving.forget(cx, cy, cz);
  }

  /** Once a frame: chunks that have faded out are taken away. Whether any still fades, in or out. */
  fadeFrame(): boolean {
    const fades = this.cover().fadeFrame();
    this.settle();
    return fades;
  }

  private settle(): void {
    this.leaving.settle((key) => this.cover().leaves(key));
  }

  /** The pictures (bits by their numbers) that do not show a draw of `level` at `cell` (its corner, level-0 cells). */
  leftOut(cell: readonly number[], level: number): number {
    return this.parts.leftOut(cell[0]!, cell[2]!, this.edge * 2 ** level);
  }
}
