/**
 * Where the copies of a batch that move were drawn last, for the motion vectors (`motion-vectors.ts`).
 *
 * A batch's instance columns hold each copy's matrix as it is now. Motion worked out from them alone says that a copy
 * that moves stands still, and the temporal upscale (`post-taau.ts`) then puts its texture together from where it no
 * longer is: it bends and tears for as long as the copy moves. So the copies that moved since the last drawn frame are
 * listed here, each with the matrix it was drawn at, as rows of one texture, and each carries its row's number beside
 * its matrix (`attribute-instancing.ts`). Where nothing moves, nothing is listed, sent or read.
 *
 * A texture and not a second set of columns: those would take four more of the sixteen vertex attributes a draw may
 * have, and be sent for every copy of a batch of which one moves. And not a storage buffer: a vertex stage may read few
 * of those, and a batch culled on the GPU reads three already.
 *
 * A frame that was prepared but not drawn (held for its programs) counts for nothing: the list goes on, and a copy on
 * it keeps the place it was drawn at.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { readsCopiesOnly } from './place-nodes';
import { freshTexture, uploadTextureRegion, type RegionUploadRenderer } from './region-texture';
import { texelTexture } from './texel-texture-node';

const TSL: N = TSLTyped;

/** A row is a matrix: its four columns, a texel each. */
const ROW_TEXELS = 4;
const ROW_FLOATS = 16;
const TEXEL_BYTES = 4 * Float32Array.BYTES_PER_ELEMENT;
const ROWS_A_LINE = 256;
const LINE_TEXELS = ROWS_A_LINE * ROW_TEXELS;
/** Lines there are at first (64 KB): each time it grows, every batch in which something moves is worked out anew. */
const FIRST_LINES = 4;

const tableOf = (data: Float32Array, width: number, lines: number): THREE.DataTexture => {
  const t = new THREE.DataTexture(data, width, lines, THREE.RGBAFormat, THREE.FloatType);
  t.name = 'last places';
  return freshTexture(t);
};

export class LastPlaces {
  private lines = FIRST_LINES;
  private data = new Float32Array(FIRST_LINES * ROWS_A_LINE * ROW_FLOATS);
  private table = tableOf(this.data, LINE_TEXELS, FIRST_LINES);
  /** Those the list outgrew: a batch that stands since is still drawn with one, and reads nothing there. */
  private readonly outgrown: THREE.DataTexture[] = [];
  private listed = 0;
  /** Copies of the list the GPU has. */
  private sent = 0;
  private shown = false;

  /** Copies on the list. */
  get size(): number {
    return this.listed;
  }

  /** What the vertex stage reads (another one once the list outgrows it). */
  get texture(): THREE.DataTexture {
    return this.table;
  }

  /** The numbers it has room for. */
  get room(): number {
    return this.lines * ROWS_A_LINE;
  }

  /** List a copy by the matrix it was drawn at: the 16 floats of `from` at `at`. Its row's number (from 1). */
  add(from: ArrayLike<number>, at: number): number {
    if (this.listed === this.lines * ROWS_A_LINE) this.grow();
    const to = this.listed * ROW_FLOATS;
    for (let i = 0; i < ROW_FLOATS; i += 1) this.data[to + i] = from[at + i]!;
    this.listed += 1;
    return this.listed;
  }

  private grow(): void {
    this.lines *= 2;
    const data = new Float32Array(this.lines * ROWS_A_LINE * ROW_FLOATS);
    data.set(this.data);
    this.data = data;
    this.outgrown.push(this.table);
    this.table = tableOf(data, LINE_TEXELS, this.lines);
    this.sent = 0;
  }

  /** The frame prepared with the list is on the screen. */
  drawn(): void {
    this.shown = true;
  }

  /** Before a frame is prepared: whether the last one was drawn, which ends its list (what was on it stands until it moves again). */
  next(): boolean {
    if (!this.shown) return false;
    this.shown = false;
    this.listed = 0;
    this.sent = 0;
    return true;
  }

  /** Send what was listed; the bytes it took. */
  upload(renderer: RegionUploadRenderer): number {
    if (this.sent === this.listed) return 0;
    const line = Math.floor(this.sent / ROWS_A_LINE);
    const lines = Math.ceil(this.listed / ROWS_A_LINE) - line;
    this.sent = this.listed;
    return uploadTextureRegion(renderer, this.table, this.data.subarray(line * ROWS_A_LINE * ROW_FLOATS), { x: 0, y: line, z: 0, width: lines > 1 ? LINE_TEXELS : (this.listed - line * ROWS_A_LINE) * ROW_TEXELS, height: lines, depth: 1 }, TEXEL_BYTES);
  }

  dispose(): void {
    for (const t of this.outgrown) t.dispose();
    this.table.dispose();
  }
}

/**
 * `mesh.userData[LAST_PLACES_KEY]`: the {@link LastPlaces} a batch's copies are put on as they move (absent: they are put
 * on none). It is drawn with that list whether any of them does or not, and with the room of it for the numbers they may
 * have: nothing of its draw is another when one starts or stops, but that copy's own number.
 */
export const LAST_PLACES_KEY = '__tlLastPlaces';

/** What a draw binds whose copies are put on no list (never read). */
const NOWHERE = tableOf(new Float32Array(4), 1, 1);
const rows: N = texelTexture(NOWHERE);
/** The numbers the drawn object's copies may have, and on the way the texture its build binds. */
const listed: N = readsCopiesOnly((TSL.uniform(0, 'int') as N).onObjectUpdate(({ object }: { object: THREE.Object3D }) => {
  const places = object.userData[LAST_PLACES_KEY] as LastPlaces | undefined;
  rows.value = places?.texture ?? NOWHERE;
  return places?.room ?? 0;
}));

/** The matrix a copy was drawn at last (vertex stage, in a `Fn`): what its row (`number`, 0: none, it stands) holds, else `now`. */
export function lastMatrixOf(now: N, number: N): N {
  const last = now.toVar();
  const row = TSL.int(number.add(0.5)).toVar();
  TSL.If(row.greaterThan(0).and(row.lessThanEqual(listed)), () => {
    const first = row.sub(1);
    const column = (i: number): N => rows.load(TSL.ivec2(first.mod(ROWS_A_LINE).mul(ROW_TEXELS).add(i), first.div(ROWS_A_LINE)));
    last.assign(TSL.mat4(column(0), column(1), column(2), column(3)));
  });
  return last;
}
