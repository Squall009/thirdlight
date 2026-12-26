/**
 * Why models of a realization are not drawn, for the settle and the editor's
 * Problems. A file that failed fails the start; an object showing a piece its
 * file does not hold (a later version left it out) is only not drawn itself.
 */

export interface ModelFailure {
  readonly code: string;
  readonly message: string;
}

export class ModelFailures {
  /** assetId → its file's first failure. */
  readonly files = new Map<string, ModelFailure>();
  /** entityId → the piece it asks for and does not get. */
  private readonly pieces = new Map<string, ModelFailure & { readonly assetId: string }>();

  fileFailed(assetId: string, { code, message }: ModelFailure): void {
    if (!this.files.has(assetId)) this.files.set(assetId, { code, message });
  }

  /** An object's instance could not be made from its loaded file. */
  notMade(entityId: string, assetId: string, error: ModelFailure): void {
    if (error.code === 'model_piece_missing') this.pieces.set(entityId, { assetId, code: error.code, message: error.message });
    else this.fileFailed(assetId, error);
  }

  /** The object is drawn, or gone. */
  forget(entityId: string): void {
    this.pieces.delete(entityId);
  }

  /** The first failure of each asset, with those found elsewhere (`more`). */
  all(more: ReadonlyMap<string, ModelFailure>): Map<string, ModelFailure> {
    const out = new Map<string, ModelFailure>();
    const add = (assetId: string, { code, message }: ModelFailure): void => void (out.has(assetId) || out.set(assetId, { code, message }));
    for (const [assetId, f] of this.files) add(assetId, f);
    for (const [assetId, f] of more) add(assetId, f);
    for (const f of this.pieces.values()) add(f.assetId, f);
    return out;
  }
}
