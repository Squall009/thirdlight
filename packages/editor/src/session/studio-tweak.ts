/**
 * An asset from Thirdlight Studio while its settings are changed in the
 * editor. What it looks like by them is asked of Studio as they move: a rough
 * shape at once, the finished asset once they rest. Studio works on the
 * newest settings only, one request of each sort at a time, so a slow answer
 * never puts others in a queue. Nothing in the project or in Studio changes
 * until the settings are applied.
 *
 * One asset is changed at a time. Whoever draws it reads `get` and hears of
 * changes through `subscribe`.
 */
import type { StudioMade, StudioOpened, StudioRecipe } from '@thirdlight/protocol';
import { canonicalJsonKey } from '@thirdlight/shared';

import type { StudioResult } from './studio-link';

/** Settings that did not move for this long are ones to make the finished asset by. */
const REST_MS = 700;

/** Why it is not made: Studio said no to it (`refused`), or something else is in the way (it cannot be asked, say). */
export interface TweakProblem {
  readonly refused: boolean;
  readonly why: string;
}

/** A model that is in no project: its bytes, and a name for them that no other bytes have (a digest, or one made up in that form). */
export interface TweakModel {
  readonly stage: 'rough' | 'finished';
  readonly digest: string;
  readonly bytes: Uint8Array;
}

export interface Tweak {
  /** The asset, by its receipt. */
  readonly path: string;
  /** What Studio says can be set about it (null: it is being asked). */
  readonly opened: StudioOpened | null;
  /** What it is made by now. */
  readonly recipe: StudioRecipe | null;
  /** Its settings are others than the ones it was opened with. */
  readonly changed: boolean;
  /** Taking it would change what lies in the project: it was changed, or was out of date before. */
  readonly differs: boolean;
  /** How it looks by itself, and what the open scene shows of it (null: as it does in the project). */
  readonly alone: TweakModel | null;
  readonly placed: TweakModel | null;
  /** The finished asset by these very settings (null: it is not made yet). */
  readonly made: StudioMade | null;
  /** It is on its way into the project: nothing can be set meanwhile. */
  readonly applying: boolean;
  /** Why it could not be opened, or made by these settings. */
  readonly problem: TweakProblem | null;
}

const problemOf = (e: { readonly code: string; readonly message: string }): TweakProblem => ({ refused: e.code === 'studio_refused', why: e.message });

export interface TweakHost {
  open(path: string): Promise<StudioResult<{ readonly opened: StudioOpened }>>;
  shape(path: string, recipe: StudioRecipe, scenes: readonly string[] | null): Promise<StudioResult<{ readonly shape: Uint8Array | null }>>;
  make(path: string, recipe: StudioRecipe): Promise<StudioResult<{ readonly made: StudioMade }>>;
  /** A file of a finished asset. */
  file(digest: string): Promise<Uint8Array>;
  /** The scenes that are open now. */
  scenes(): readonly string[];
  /** Run something later; it answers how to call that off. */
  later(ms: number, run: () => void): () => void;
}

/** The asset that is open, with how far Studio is with it. */
interface Open {
  readonly path: string;
  /** What lies in the project is older than what Studio has saved. */
  readonly older: boolean;
  recipe: StudioRecipe;
  /** The settings now, and the ones there was an answer for: a rough shape, a finished asset. */
  key: string;
  drawn: string;
  made: string;
  drawing: boolean;
  making: boolean;
  /** Set while the settings may still be moving. */
  callOff: (() => void) | null;
}

export class StudioTweaks {
  private tweak: Tweak | null = null;
  private now: Open | null = null;
  private counted = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly host: TweakHost) {}

  readonly get = (): Tweak | null => this.tweak;

  readonly subscribe = (changed: () => void): (() => void) => {
    this.listeners.add(changed);
    return () => void this.listeners.delete(changed);
  };

  private publish(next: Partial<Tweak> | null): void {
    this.tweak = next === null ? null : { ...this.tweak!, ...next };
    for (const changed of [...this.listeners]) changed();
  }

  /** Open an asset to change it (`older`: Studio has a newer version of it than the project); another one that was open is dropped. */
  async open(path: string, older: boolean): Promise<void> {
    this.close();
    this.tweak = { path, opened: null, recipe: null, changed: false, differs: false, alone: null, placed: null, made: null, applying: false, problem: null };
    this.publish({});
    const mine = this.tweak;
    const r = await this.host.open(path);
    if (this.tweak !== mine) return;
    if (!r.ok) return this.publish({ problem: problemOf(r.error) });
    const { opened } = r;
    this.now = { path, older, recipe: opened.recipe, key: '', drawn: '', made: '', drawing: false, making: false, callOff: null };
    this.publish({ opened });
    this.take(this.now, opened.recipe);
  }

  /** Change what it is made by. */
  readonly set = (change: (recipe: StudioRecipe) => StudioRecipe): void => {
    const { now, tweak } = this;
    if (now !== null && tweak?.applying === false) this.take(now, change(now.recipe));
  };

  /** Ask for the finished asset once more, when it could not be made. */
  readonly again = (): void => {
    const { now } = this;
    if (now === null) return;
    [now.drawn, now.made] = ['', ''];
    this.take(now, now.recipe);
  };

  /** It goes into the project now, or did not after all. */
  applying(on: boolean): void {
    if (this.tweak !== null) this.publish({ applying: on });
  }

  /** Drop it: everything is drawn as it is in the project. */
  readonly close = (): void => {
    this.now?.callOff?.();
    this.now = null;
    if (this.tweak !== null) this.publish(null);
  };

  private take(now: Open, recipe: StudioRecipe): void {
    const { opened } = this.tweak!;
    now.recipe = recipe;
    now.key = canonicalJsonKey(recipe);
    now.callOff?.();
    now.callOff = null;
    const changed = now.key !== canonicalJsonKey(opened!.recipe);
    const differs = changed || now.older;
    // What is shown stays until there is something nearer to it.
    this.publish({ recipe, changed, differs, made: null, problem: null, ...(differs ? {} : { alone: null, placed: null }) });
    if (!differs) return;
    void this.draw(now);
    now.callOff = this.host.later(REST_MS, () => {
      now.callOff = null;
      void this.finish(now);
    });
  }

  /** Whether an answer for `now` still shows something: it is open, changed, and nothing finished is there for its settings. */
  private lacks(now: Open): boolean {
    return this.now === now && this.tweak!.differs && now.made !== now.key;
  }

  /** Rough shapes, one after the other, each by the settings as they are by then. */
  private async draw(now: Open): Promise<void> {
    if (now.drawing) return;
    now.drawing = true;
    const { pack } = this.tweak!.opened!;
    while (this.lacks(now) && now.drawn !== now.key) {
      const { key, recipe } = now;
      now.drawn = key;
      const scenes = this.host.scenes();
      // By itself first: that is one request, and a pack's pieces are one each.
      const alone = await this.host.shape(now.path, recipe, pack ? null : scenes);
      if (alone.ok && this.lacks(now)) this.publish({ alone: this.rough(alone.shape), ...(pack ? {} : { placed: this.rough(alone.shape) }) });
      if (!pack || now.key !== key || !this.lacks(now)) continue;
      const placed = await this.host.shape(now.path, recipe, scenes);
      if (placed.ok && this.lacks(now)) this.publish({ placed: this.rough(placed.shape) });
    }
    now.drawing = false;
  }

  /** A rough shape has no digest anybody knows: it is counted. */
  private rough(bytes: Uint8Array | null): TweakModel | null {
    if (bytes === null) return null;
    this.counted += 1;
    return { stage: 'rough', digest: this.counted.toString(16).padStart(64, '0'), bytes };
  }

  /** The finished asset, by the settings as they rest; ones that moved on while it was made are made after it. */
  private async finish(now: Open): Promise<void> {
    if (now.making) return;
    now.making = true;
    while (this.lacks(now) && now.callOff === null) {
      const { key, recipe } = now;
      const r = await this.finished(now.path, recipe);
      if (this.now !== now) return;
      if (now.key !== key) continue;
      now.made = key;
      this.publish('why' in r ? { problem: r } : { alone: r.model, placed: r.model, made: r.made });
    }
    now.making = false;
  }

  /** The finished asset with its model, or why there is none. */
  private async finished(path: string, recipe: StudioRecipe): Promise<{ readonly made: StudioMade; readonly model: TweakModel } | TweakProblem> {
    const r = await this.host.make(path, recipe);
    if (!r.ok) return problemOf(r.error);
    const file = r.made.files.find((f) => /\.glb$/i.test(f.name));
    if (file === undefined) return { refused: false, why: 'there is no model in what Studio made' };
    try {
      return { made: r.made, model: { stage: 'finished', digest: file.sha256, bytes: await this.host.file(file.sha256) } };
    } catch {
      return { refused: false, why: 'its finished model could not be read' };
    }
  }
}
