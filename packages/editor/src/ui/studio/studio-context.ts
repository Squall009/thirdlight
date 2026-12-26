/**
 * What every panel may know and do about the assets from Thirdlight Studio
 * (`useStudio` makes it): null while no Studio is set up, and then no panel
 * shows anything of it.
 */
import { createContext, useContext, useSyncExternalStore, type RefObject } from 'react';

import type { StudioAsset, StudioView } from '@thirdlight/protocol';

import type { StudioTweaks, Tweak } from '../../session/studio-tweak';
import type { ModelFiles } from '../../viewport/model-files';
import type { TileThumbnails } from '../../viewport/thumbnails';
import type { ShelfModel } from './useStudioShelf';

export interface StudioModel {
  readonly view: StudioView;
  /** What Studio says of one of the project's assets (undefined: it is not from there). */
  readonly of: (assetId: string) => StudioAsset | undefined;
  /** Look for what is out of date now; `again`: these could not be made and are tried once more. */
  readonly look: (again?: readonly string[]) => void;
  /** Bring assets up to date; asks first when something would stop working. */
  readonly update: (assets: readonly StudioAsset[]) => void;
  /** Keep an asset as it is, or not any more. */
  readonly leave: (asset: StudioAsset, leave: boolean) => void;
  /** Whether the Scene view draws an asset as Studio makes it now, and that switch. */
  readonly inScene: (asset: StudioAsset) => boolean;
  readonly showInScene: (asset: StudioAsset, on: boolean) => void;
  /** The ones the Scene view draws that way. */
  readonly shown: readonly StudioAsset[];
  /** The asset whose settings are being changed: `useTweak` reads it, `settings` opens one, `apply` takes it into the project. */
  readonly tweaks: StudioTweaks;
  readonly settings: (asset: StudioAsset) => void;
  readonly apply: () => void;
  /** What is saved in Studio, and adding it to the project. */
  readonly shelf: ShelfModel;
  /** Where Studio is. */
  readonly openSetting: () => void;
  /** Small pictures of new files (a tile's picture of a file that is not in the project). */
  readonly pictures: TileThumbnails;
  readonly readFile: (digest: string) => Promise<Uint8Array>;
  readonly files: RefObject<ModelFiles | null>;
}

export const StudioContext = createContext<StudioModel | null>(null);

export const useStudioModel = (): StudioModel | null => useContext(StudioContext);

const NEVER = (): (() => void) => () => undefined;
const NOTHING = (): null => null;

/** The asset whose settings are being changed, as they are now (null: none). Only what shows them reads it: it changes with every move of a slider. */
export const useTweak = (studio: StudioModel | null): Tweak | null => useSyncExternalStore(studio?.tweaks.subscribe ?? NEVER, studio?.tweaks.get ?? NOTHING);
