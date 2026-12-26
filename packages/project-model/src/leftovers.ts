/**
 * What a project keeps on disk that nothing in it uses any more, as the
 * backend counts it and the editor shows it before anything is deleted.
 */

export interface LeftoverCount {
  readonly files: number;
  readonly bytes: number;
}

/** A picture an earlier update of a model left in the game folder. */
export interface LeftoverPicture {
  readonly assetId: string;
  readonly name: string;
  readonly path: string;
  readonly bytes: number;
}

export interface Leftovers {
  /** Since when the project deletes the copies among them by itself at every open (null: nobody agreed to that yet). */
  readonly agreedAt: string | null;
  /** Copies from earlier edits: painted and scattered data, roads, scripts. */
  readonly stored: LeftoverCount;
  /** What was made of file contents, and in ways, that are used no more. */
  readonly converted: LeftoverCount;
  /** Assets, so an ordinary delete takes them out and undo puts them back. */
  readonly pictures: LeftoverCount & { readonly items: readonly LeftoverPicture[] };
}

export interface RemovedLeftovers {
  readonly stored: LeftoverCount;
  readonly converted: LeftoverCount;
}
