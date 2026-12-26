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
  /** The project's assets that are made from it. */
  readonly assetIds: readonly string[];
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
  /** The project's assets made from any of its files. */
  readonly assetIds: readonly string[];
  /** The name Studio opens it by. */
  readonly opens: string | null;
  /** What it is made by can be changed from here (`StudioOpened`); the others are changed in Studio. */
  readonly hasSettings: boolean;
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

/** One thing that can be set about a sort of asset: a number from `min` to `max`, or, with `choices`, one of them by its place in the list. */
export interface StudioRecipeSetting {
  readonly id: string;
  readonly label: string;
  /** The settings of a group belong together (Shape, Surface). */
  readonly group: string;
  readonly min: number;
  readonly max: number;
  /** What a new asset of the sort has. */
  readonly start: number;
  readonly step: number;
  readonly unit: string;
  /** One of the few that matter most. */
  readonly main: boolean;
  readonly choices: readonly string[];
}

/** One material of a recipe, as far as it is changed from here. */
export interface StudioRecipeMaterial {
  /** The colour it is given (`#rrggbb`); null: its own. */
  readonly colour: string | null;
  readonly [other: string]: unknown;
}

/** What Studio makes an asset by. The fields named here are the ones that are changed from here; the others are Studio's and go back to it as they came. */
export interface StudioRecipe {
  readonly name: string;
  readonly kind: string;
  /** Another number gives another one of the same sort. */
  readonly seed: number;
  readonly settings: Readonly<Record<string, number>>;
  readonly materials: Readonly<Record<string, StudioRecipeMaterial>>;
  readonly [other: string]: unknown;
}

/** An asset of the project with what it is made by, to be changed: Studio's newest word on it, whatever version lies in the project. */
export interface StudioOpened {
  readonly path: string;
  readonly recipe: StudioRecipe;
  /** What it is saved as in Studio: a change makes the next version of that. Null: only this project has its recipe. */
  readonly saved: { readonly name: string; readonly version: number } | null;
  /** What sort of thing it is, in words. */
  readonly label: string;
  /** It is a file of pieces that are placed one by one. */
  readonly pack: boolean;
  readonly settings: readonly StudioRecipeSetting[];
  readonly slots: readonly { readonly id: string; readonly label: string }[];
  /** Whole sets to start from: every setting and every material of the sort. */
  readonly presets: readonly { readonly id: string; readonly label: string; readonly settings: Readonly<Record<string, number>>; readonly materials: Readonly<Record<string, StudioRecipeMaterial>> }[];
}

/** An asset as Studio makes it by a recipe, finished and not in the project yet. */
export interface StudioMade {
  /** Its files, which can be read by their digests. */
  readonly files: readonly (StudioFileSide & { readonly name: string })[];
  /** The triangles of each of its pieces, seen close up; a single thing is one piece without a name. */
  readonly triangles: Readonly<Record<string, number>>;
  /** What Studio's own checks found wrong with it. */
  readonly warnings: readonly string[];
}

/** Whose asset a change is, when other games use what it is saved as: theirs too (`studio`), or this project's alone from now on (`game`). */
export type StudioKeep = 'studio' | 'game';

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
  /** Nothing was written yet: these games use what the asset is saved as, so say whose the change is (`keep`). */
  readonly sharedWith?: readonly string[];
  /** One undo takes it back. False: nothing of the project itself changed (the new files are the same as the old, or no asset is made from them). */
  readonly undo: boolean;
  /** The project's revision after it. */
  readonly revision: number;
}

/** An asset saved in Studio, as it can be added to the project. */
export interface StudioSavedAsset {
  /** What it is saved as, which is what it is asked for by. */
  readonly name: string;
  readonly version: number;
  /** What sort of thing it is, in words, and the family of sorts that belongs to (Lights, Rocks). */
  readonly label: string;
  readonly family: string;
  /** The game it is filed under in Studio (null: none). */
  readonly game: string | null;
  /** When it was saved, in milliseconds since 1970. */
  readonly savedAt: number;
  /** Studio has a picture of it. */
  readonly picture: boolean;
  /** Where its receipt is when it is in the project already (null: it is not). */
  readonly here: string | null;
}

/** What is saved in Studio, the newest first. */
export interface StudioShelf {
  /** The families something is saved in, in Studio's order. */
  readonly families: readonly string[];
  /** What Studio calls the game this project is of. */
  readonly game: string;
  readonly assets: readonly StudioSavedAsset[];
}

/** What became of an asset that was added. */
export interface StudioAddReport {
  /** The place of its receipt, which is what it goes by here. */
  readonly path: string;
  readonly name: string;
  /** The project's assets its files are. */
  readonly assetIds: readonly string[];
  /** The prefab it is placed as, again and again (null: it is placed as a model, or is nothing to place). */
  readonly prefabId: string | null;
  /** The materials that came with it (`use`: a person picks it to build a voxel world with, or as a mark on a surface; null: it is on a model). */
  readonly materials: readonly { readonly materialId: string; readonly name: string; readonly use: 'build' | 'mark' | null }[];
  /** What it brought to build and to strew with. */
  readonly voxelKits: readonly string[];
  readonly dressings: readonly string[];
  /** The object that was placed (null: none). */
  readonly placed: string | null;
  /** What a person should know: what is left to them, and what did not go in. */
  readonly notes: readonly string[];
  /** The project's revision after it. */
  readonly revision: number;
}

/** The longest one request waits for a look to end; one that asks for more is told how far it is. */
export const STUDIO_LOOK_WAIT_MAX_SECONDS = 100;

/** Sent to a project's editors when what `StudioView` says has changed; they ask for it again. */
export const STUDIO_CHANGED_FRAME = 'studio.changed';

/** Whether an asset is one to update: out of date, and not kept as it is by the owner's choice. */
export const isOutOfDate = (a: Pick<StudioAsset, 'state' | 'left'>): boolean => a.state === 'changed' && !a.left;

/** What is saved that fits what somebody looks for: each of its words in the name, the sort, the family or the game of it. */
export function savedMatching(assets: readonly StudioSavedAsset[], search: string): readonly StudioSavedAsset[] {
  const plain = (text: string): string => text.toLowerCase().replace(/[_\s]+/g, ' ');
  const words = plain(search).split(' ').filter((w) => w !== '');
  return assets.filter((a) => {
    const said = plain(`${a.name} ${a.label} ${a.family} ${a.game ?? ''}`);
    return words.every((w) => said.includes(w));
  });
}
