/**
 * The ground cover tints a page hands its voxel surfaces, made where the page makes its cover table: Play's game page
 * and the editor's Scene view call this one function with their own reads (a build's verified bytes, the backend's
 * asset routes), so both draw the same tints from the same project.
 *
 * The colours are what each cover species' model draws (project-model `voxelCoverTints`, its texture read at its UVs);
 * a texture is read as the voxel materials' means read theirs: only the file's tail (its head part, when cut into mip
 * parts), transcoded to RGBA by the page's decoder, its largest level kept. An embedded image that is not a KTX2 is
 * not decoded: its material's factor stands for it.
 */
import { voxelCoverTints, type CoverModelRead, type CoverTexels, type MaterialDef, type VoxelCoverTable } from '@thirdlight/project-model';

import { decodeKtx2Rgba } from './ktx2';
import type { StreamSource } from './texture-streaming';
import type { CoverTint } from './voxel-cover-tint';
import { tailRgba } from './voxel-material-means';
import { openFile, wholeFileSource, type DecodedLevels } from './voxel-slot-files';

/** What a page reads for its cover tints. */
export interface CoverTintHost {
  /** A model asset's current file with its row's material mapping and extracted textures (null: not one of the project's). */
  model(assetId: string): Promise<CoverModelRead | null>;
  /** A texture asset's file (null: none). */
  texture(assetId: string): Promise<StreamSource | null>;
  /** The project's material records as stored. */
  readonly materials: readonly MaterialDef[];
  /** The RGBA transcoder (absent: the page's, `decodeKtx2Rgba`). */
  readonly decodeRgba?: (ktx2: Uint8Array) => Promise<DecodedLevels>;
}

/** A KTX2 source's tail's largest level as RGBA (null: not a KTX2, or not decoded): fine enough to read a plant's part of an atlas at its UVs. */
async function texelsOf(src: StreamSource | null, decode: (ktx2: Uint8Array) => Promise<DecodedLevels>): Promise<CoverTexels | null> {
  if (src === null) return null;
  const f = await openFile(src).catch(() => null);
  if (f === null) return null;
  const d = await tailRgba(f, decode).catch(() => null);
  if (d === null) return null;
  try {
    const l = d.mipmaps[0];
    return l === undefined || l.data.byteLength < l.width * l.height * 4 ? null : { data: new Uint8Array(l.data.buffer, l.data.byteOffset, l.width * l.height * 4).slice(), width: l.width, height: l.height };
  } finally {
    d.dispose();
  }
}

/** Every covered voxel material's ground tint, by voxel material id (empty: no dressing grows cover that reads). */
export function coverTintsOf(table: VoxelCoverTable | null, host: CoverTintHost): Promise<ReadonlyMap<number, CoverTint>> {
  if (table === null || table.materials.length === 0) return Promise.resolve(new Map());
  const decode = host.decodeRgba ?? (decodeKtx2Rgba as unknown as (b: Uint8Array) => Promise<DecodedLevels>);
  return voxelCoverTints(table, {
    model: (assetId) => host.model(assetId),
    texels: async (t) => texelsOf(t.kind === 'asset' ? await host.texture(t.assetId).catch(() => null) : wholeFileSource(t.bytes), decode),
    materials: host.materials,
  });
}

/**
 * The tints a page's draws read each frame: none until the reads settle (no tint: the ground as it was), then the map
 * (a new map once; the surfaces write their block when it is a new one). A table read again (a dressing edited) reads
 * again; an older read that settles late is dropped.
 */
export class CoverTintsHeld {
  private held: ReadonlyMap<number, CoverTint> | undefined = undefined;
  private asked = 0;
  /** Reads finished (for a page's diagnostics and tests). */
  settled = 0;

  /** Reads the tints of `table` (null: none). */
  load(table: VoxelCoverTable | null, host: CoverTintHost): Promise<void> {
    const n = ++this.asked;
    return coverTintsOf(table, host).then(
      (t) => {
        if (n !== this.asked) return;
        this.held = t;
        this.settled++;
      },
      () => {
        if (n === this.asked) this.held = new Map();
      },
    );
  }

  /** The tints now (undefined: not read yet). */
  readonly now = (): ReadonlyMap<number, CoverTint> | undefined => this.held;
}

/** The page query that leaves the ground untinted (`?coverTint=off`): the ground as it was before its cover's colour, a "before" to picture. A bench switch, never stored. */
export const COVER_TINT_URL_PARAM = 'coverTint';

/** Whether a page's query turns the cover tints off. */
export function coverTintOffFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(COVER_TINT_URL_PARAM) === 'off';
}
