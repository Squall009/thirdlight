/**
 * The static models of the loaded scenes as the surface cache holds them: every one is looked at again and again, a
 * part of them a frame, and its tiles are made when it came or changed.
 *
 * Nothing tells of a static object that a script or an edit moved, so all of them are compared with what they were:
 * thousands in a town, of which hardly any changed. One that stands as it stood costs a comparison and makes nothing.
 * What a look through all of them found is told once it is through, so the light sees one scene at a time.
 *
 * Pure (no three.js, no device).
 */
import { decodeDistanceBricks, type DistanceBricks } from '@thirdlight/project-model';

import { modelPieceTiles, type ModelTile } from './surface-cache-scene';
import { invertAffine, type Affine } from './tracer-words';

/** A static model object: its entity, model row and world matrix (column-major 4 × 4, as three's). */
export interface SurfaceHostModel {
  readonly id: string;
  readonly assetId: string;
  readonly version: number;
  readonly piece: string | null;
  readonly world: ArrayLike<number>;
  /** Its entity's light layers (absent: every layer). */
  readonly layers?: number;
}

export interface StaticModelsDeps {
  /** The static model objects now, one after the other (each is read before the next is asked for, so all may be one record). */
  readonly models: () => Iterable<SurfaceHostModel>;
  /** A model row's distance-field file (null: it has none). */
  readonly bricks: (assetId: string, version: number) => Promise<Uint8Array> | null;
}

/** What a look through the models found changed since the one before. */
export interface ModelChanges {
  /** Tiles that are no longer there: their object left, moved or is another model now. */
  readonly went: readonly ModelTile[];
  /** Tiles there were none of, by key. */
  readonly came: ReadonlyMap<string, ModelTile>;
  /** The light layers of the tiles that came, and of those whose object is in others now, by key (undefined: every layer). */
  readonly layers: ReadonlyMap<string, number | undefined>;
}

/** Models looked at in a step whether or not there is time for them. */
const LEAST_LOOKS = 64;
/** One whose tiles or file are made takes as long as this many that stand as they stood. */
const MAKE_COUNTS = 16;

/** A model's distance-field file: being read, read, decoded, or none that can be used. */
interface ModelFile {
  bytes: Uint8Array | null;
  bricks: DistanceBricks | null;
  state: 'reading' | 'read' | 'decoded' | 'none';
}

/** A model as it was when it was last looked at. */
interface KnownModel {
  assetId: string;
  version: number;
  piece: string | null;
  readonly world: Float64Array;
  layers: number | undefined;
  file: ModelFile;
  /** What {@link tiles} were made from (null: none were). */
  madeFrom: DistanceBricks | null;
  /** Their version. */
  placed: number;
  tiles: readonly ModelTile[];
  /** The last look that found it. */
  seen: number;
}

/** A number for a placement (its matrix to the millimetre): a moved static object is a new version of its tiles. */
function placementHash(m: ArrayLike<number>, version: number): number {
  let h = 5381 + version;
  for (let i = 0; i < 16; i += 1) h = (Math.imul(h, 33) + Math.round((m[i] ?? 0) * 1000)) | 0;
  return h >>> 0;
}

/** A matrix (column-major 4 × 4) as the world → local affine map. */
function worldToLocalOfMatrix(m: ArrayLike<number>): Affine {
  return invertAffine([m[0]!, m[4]!, m[8]!, m[12]!, m[1]!, m[5]!, m[9]!, m[13]!, m[2]!, m[6]!, m[10]!, m[14]!]);
}

function sameMatrix(a: Float64Array, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export class StaticModels {
  private readonly known = new Map<string, KnownModel>();
  /** By asset and version. */
  private readonly files = new Map<string, ModelFile>();
  private walk: Iterator<SurfaceHostModel> | null = null;
  private look = 0;
  private went: ModelTile[] = [];
  private came = new Map<string, ModelTile>();
  private layers = new Map<string, number | undefined>();
  /** Files being read. */
  reading = 0;

  /** `arrived`: a file was read, whose models have tiles from the next look on. */
  constructor(
    private readonly deps: StaticModelsDeps,
    private readonly arrived: () => void,
  ) {}

  /** A look through the models is under way. */
  get looking(): boolean {
    return this.walk !== null;
  }

  /** Tiles found by the look under way. */
  get found(): number {
    return this.came.size;
  }

  /** Look at models while there is time (`more`), at a few of them whatever there is: what changed, once all of them were looked at (null: they were not yet). */
  step(more: () => boolean): ModelChanges | null {
    if (this.walk === null) {
      this.walk = this.deps.models()[Symbol.iterator]();
      this.look += 1;
    }
    for (let looks = 0; looks < LEAST_LOOKS || more(); ) {
      const next = this.walk.next();
      if (next.done === true) return this.through();
      looks += this.see(next.value) ? MAKE_COUNTS : 1;
    }
    return null;
  }

  /** The look under way is given up (nothing reads the cache now): the next one begins from the first model. */
  drop(): void {
    this.walk = null;
  }

  private through(): ModelChanges {
    this.walk = null;
    for (const [id, m] of this.known) {
      if (m.seen === this.look) continue;
      this.leave(m);
      this.known.delete(id);
    }
    const { went, came, layers } = this;
    this.went = [];
    this.came = new Map();
    this.layers = new Map();
    return { went, came, layers };
  }

  /** Whether its tiles, or its file, were made. */
  private see(now: SurfaceHostModel): boolean {
    let m = this.known.get(now.id);
    if (m === undefined) {
      m = { assetId: now.assetId, version: now.version, piece: now.piece, world: new Float64Array(16), layers: now.layers, file: this.file(now.assetId, now.version), madeFrom: null, placed: 0, tiles: [], seen: this.look };
      this.known.set(now.id, m);
    } else if (m.assetId !== now.assetId || m.version !== now.version) {
      m.assetId = now.assetId;
      m.version = now.version;
      m.file = this.file(now.assetId, now.version);
    }
    m.seen = this.look;
    const { file } = m;
    const decoded = file.state === 'read';
    if (decoded) decode(file);
    const same = m.madeFrom === file.bricks && m.piece === now.piece;
    if (same && (file.bricks === null || this.stands(m, now))) {
      if (m.layers !== now.layers) {
        m.layers = now.layers;
        for (const t of m.tiles) this.layers.set(t.key, now.layers);
      }
      return decoded;
    }
    m.piece = now.piece;
    m.layers = now.layers;
    this.place(m, now);
    return true;
  }

  /** Whether it stands where its tiles were made. */
  private stands(m: KnownModel, now: SurfaceHostModel): boolean {
    if (sameMatrix(m.world, now.world)) return true;
    m.world.set(now.world);
    return placementHash(now.world, now.version) === m.placed;
  }

  /** Its tiles where it stands now: one for each piece with surfels. */
  private place(m: KnownModel, now: SurfaceHostModel): void {
    this.leave(m);
    const { bricks } = m.file;
    m.madeFrom = bricks;
    m.world.set(now.world);
    m.placed = placementHash(now.world, now.version);
    if (bricks === null) return;
    m.tiles = modelPieceTiles({ key: now.id, worldToLocal: worldToLocalOfMatrix(now.world), bricks, piece: now.piece, version: m.placed }).filter((t) => t.chart !== null);
    for (const t of m.tiles) {
      this.came.set(t.key, t);
      this.layers.set(t.key, now.layers);
    }
  }

  private leave(m: KnownModel): void {
    // One made by this look was told to no one yet.
    for (const t of m.tiles) if (!this.came.delete(t.key)) this.went.push(t);
    m.tiles = [];
  }

  private file(assetId: string, version: number): ModelFile {
    const key = `${assetId}@${version}`;
    const had = this.files.get(key);
    if (had !== undefined) return had;
    const read = this.deps.bricks(assetId, version);
    const file: ModelFile = { bytes: null, bricks: null, state: read === null ? 'none' : 'reading' };
    this.files.set(key, file);
    if (read === null) return file;
    this.reading += 1;
    read.then(
      (bytes) => {
        this.reading -= 1;
        file.bytes = bytes;
        file.state = 'read';
        this.arrived();
      },
      () => {
        this.reading -= 1;
        file.state = 'none';
      },
    );
    return file;
  }
}

/** A file that was read is decoded with the first model that needs it: a zone's hundred may arrive in one frame. */
function decode(file: ModelFile): void {
  file.bricks = decodeDistanceBricks(file.bytes!);
  file.bytes = null;
  file.state = file.bricks === null ? 'none' : 'decoded';
}
