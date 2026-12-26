/**
 * What the backend tells its clients about Thirdlight Studio, the owner's
 * asset program on a server of its own: which of a project's assets it made,
 * and which of them it would make differently now. The backend asks Studio;
 * the editor and MCP only ever ask the backend. Not set up, there is nothing
 * to tell (`studio: null`).
 */

/** Where Studio is, for every project of a server. */
export interface StudioSetting {
  readonly url: string | null;
  /** The server's own environment names it: the editor cannot change it. */
  readonly fixed: boolean;
  /** In the answer to setting it: why it does not answer there now (it is set all the same). */
  readonly problem?: string | null;
}

/** A file's bytes by their digest. */
export interface StudioFileSide {
  readonly sha256: string;
  readonly bytes: number;
}

/** One file of a delivery: as it is in the game (null: not there), and as Studio makes it now (null: the same, or not made any more). */
export interface StudioFile {
  readonly name: string;
  /** Its place in the game folder. */
  readonly path: string;
  readonly before: StudioFileSide | null;
  readonly after: StudioFileSide | null;
}

/**
 * How an asset stands against Studio: `waiting` and `comparing` (Studio makes
 * it again to know), `changed` (it is out of date), `same`, `once` (made once:
 * a picture, a sound), `gone` (Studio no longer knows how), `failed`.
 */
export type StudioAssetState = 'waiting' | 'comparing' | 'changed' | 'same' | 'once' | 'gone' | 'failed';

/** One thing Studio delivered into the project, with what it says of it. */
export interface StudioAsset {
  /** The place of its receipt in the game folder, which is what it goes by here. */
  readonly path: string;
  readonly name: string;
  readonly kind: string;
  /** What kind of thing it is in Studio's catalogue (a crate, a conifer), when it says. */
  readonly sort: string | null;
  readonly state: StudioAssetState;
  /** Why it is out of date (or gone), in words. */
  readonly why: readonly string[];
  readonly error: string | null;
  /** The owner chose to keep it as it is, until Studio makes it differently once more. */
  readonly left: boolean;
  /** Its files changed in the game since it was delivered. */
  readonly edited: readonly string[];
  /** Its files that are no longer in the game. */
  readonly missing: readonly string[];
  readonly files: readonly StudioFile[];
  /** The project's assets made of its files. */
  readonly assetIds: readonly string[];
  /** The name Studio opens it by. */
  readonly opens: string | null;
}

export interface StudioView {
  /** Where Studio is, as the backend reaches it. */
  readonly url: string;
  /** `never`: not looked yet; `looking`: finding out; `ready`: as of `lookedAt`; `unavailable`: Studio could not be asked (`message` says why). */
  readonly state: 'never' | 'looking' | 'ready' | 'unavailable';
  readonly message: string | null;
  readonly lookedAt: number | null;
  /** How many assets Studio still has to make again to know. */
  readonly toCompare: number;
  /** The receipts an update runs for now. */
  readonly updating: readonly string[];
  readonly items: readonly StudioAsset[];
}

/** What an update needs a yes for: what would stop working, or somebody's own changes it would replace. */
export interface StudioConcern {
  readonly path: string;
  readonly lines: readonly string[];
}

/** What became of an update. */
export interface StudioUpdateReport {
  /** The receipts whose assets are up to date now, with the project's assets that changed. */
  readonly updated: readonly { readonly path: string; readonly assetIds: readonly string[]; readonly notes: readonly string[] }[];
  /** The ones left as they were, and why. */
  readonly refused: readonly { readonly path: string; readonly why: string }[];
  /** Nothing was written yet: these need a yes first (`anyway`). */
  readonly confirm: readonly StudioConcern[];
  /** The project's revision after it. */
  readonly revision: number;
}

/** The longest one request waits for a look to end; one that asks for more is told how far it is. */
export const STUDIO_LOOK_WAIT_MAX_SECONDS = 100;

/** Sent to a project's editors when what `StudioView` says has changed; they ask for it again. */
export const STUDIO_CHANGED_FRAME = 'studio.changed';

/** Whether an asset is one to update: out of date, and not kept as it is by the owner's choice. */
export const isOutOfDate = (a: Pick<StudioAsset, 'state' | 'left'>): boolean => a.state === 'changed' && !a.left;
