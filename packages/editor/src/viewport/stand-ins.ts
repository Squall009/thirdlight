/**
 * Model files the Scene view draws in the place of an asset's own: a newer
 * one that is looked at before it is taken, or one whose settings are being
 * moved. Only what is drawn changes. Every object stays what it is, and Play,
 * the pickers and the project go on with the asset's own file. A stand-in
 * goes by itself once its asset has another file than the one it stood for.
 */
import type { SceneAdapterModelAsset } from '@thirdlight/three-adapter';

/** A model file's bytes, named by their digest. */
export interface ModelFileBytes {
  readonly digest: string;
  readonly bytes: Uint8Array;
}

/** Counted from here, so a stand-in is never taken for a version of the asset. */
const FIRST_NUMBER = 1_000_000_000;

interface StandIn {
  readonly file: ModelFileBytes;
  readonly number: number;
  /** The asset's own file when it was put in. */
  readonly stoodFor: string;
  /** The asset's own row as last read, and the row it is drawn by. */
  own: SceneAdapterModelAsset;
  row: SceneAdapterModelAsset;
}

/** The asset's own settings with another file: what its import read from the old file is left out. */
function rowWith(own: SceneAdapterModelAsset, file: ModelFileBytes, number: number): SceneAdapterModelAsset {
  const { textures: _textures, bounds: _bounds, bricks: _bricks, ...settings } = own;
  return { ...settings, version: number, sourceDigest: file.digest };
}

export class StandIns {
  private readonly held = new Map<string, StandIn>();
  private counted = 0;

  /** Draw an asset (`own`: its row) from `file`; null: from its own again. */
  set(own: SceneAdapterModelAsset, file: ModelFileBytes | null): void {
    if (file === null) return void this.held.delete(own.assetId);
    this.counted += 1;
    const number = FIRST_NUMBER + this.counted;
    this.held.set(own.assetId, { file, number, stoodFor: own.sourceDigest, own, row: rowWith(own, file, number) });
  }

  /** The row an asset is drawn by. */
  rowOf(own: SceneAdapterModelAsset): SceneAdapterModelAsset {
    const s = this.held.get(own.assetId);
    if (s === undefined) return own;
    if (s.stoodFor !== own.sourceDigest) {
      this.held.delete(own.assetId);
      return own;
    }
    // Its settings (materials, levels of detail) may be edited meanwhile.
    if (s.own !== own) [s.own, s.row] = [own, rowWith(own, s.file, s.number)];
    return s.row;
  }

  /** The bytes of a stand-in's row (null: the row is an asset's own). */
  bytesOf(assetId: string, version: number): Uint8Array | null {
    const s = this.held.get(assetId);
    return s !== undefined && s.number === version ? s.file.bytes : null;
  }
}
