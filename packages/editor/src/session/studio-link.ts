/**
 * What the editor knows of Thirdlight Studio, the asset program on a server
 * of its own: which of the project's assets came from there, which of them
 * are out of date, and where Studio is. The backend asks Studio and says when
 * its answer changed; the panels read it from here. `get` answers null while
 * no Studio is set up, and then none of it shows.
 */
import type { StudioAddReport, StudioKeep, StudioMade, StudioOpened, StudioRecipe, StudioSavedAsset, StudioSetting, StudioShelf, StudioUpdateReport, StudioView } from '@thirdlight/protocol';

export interface StudioLinkHost {
  readonly projectId: string;
  /** An authenticated request of the backend (throws what `describe` puts into words). */
  request<T>(path: string, init: { method: string; headers?: Record<string, string>; body?: string }): Promise<T>;
  /** A file of the backend's, or one it makes by what is asked of it. */
  bytes(path: string, asks?: object): Promise<Uint8Array>;
  describe(error: unknown): { code: string; message: string };
}

export type StudioResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export class StudioLink {
  private view: StudioView | null = null;
  private readonly listeners = new Set<() => void>();
  private reading: Promise<void> | null = null;
  private readAgain = false;

  constructor(private readonly host: StudioLinkHost) {}

  /** What there is to say of the project's assets (null: no Studio is set up, or nothing was read yet). */
  readonly get = (): StudioView | null => this.view;

  readonly subscribe = (changed: () => void): (() => void) => {
    this.listeners.add(changed);
    return () => void this.listeners.delete(changed);
  };

  private take(view: StudioView | null): void {
    if (JSON.stringify(view) === JSON.stringify(this.view)) return;
    this.view = view;
    for (const changed of this.listeners) changed();
  }

  private ask<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.host.request<T>(path, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
  }

  private async answer<T>(asked: Promise<T>): Promise<StudioResult<T>> {
    try {
      return { ok: true, ...(await asked) };
    } catch (e) {
      return { ok: false, error: this.host.describe(e) };
    }
  }

  private get project(): string {
    return `/projects/${this.host.projectId}/studio`;
  }

  /** Read what the backend knows now; asked for while it is being read, it is read once more. */
  read(): Promise<void> {
    if (this.reading !== null) {
      this.readAgain = true;
      return this.reading;
    }
    const run = async (): Promise<void> => {
      do {
        this.readAgain = false;
        const r = await this.answer(this.ask<{ studio: StudioView | null }>('GET', this.project));
        // A backend that is away for a moment says nothing new about the assets.
        if (r.ok) this.take(r.studio);
      } while (this.readAgain);
      this.reading = null;
    };
    this.reading = run();
    return this.reading;
  }

  /** Look for what is out of date now; `again`: assets whose making failed, tried once more. What is found arrives as it is found. */
  async look(again?: readonly string[]): Promise<StudioResult<unknown>> {
    const r = await this.answer(this.ask<{ studio: StudioView | null }>('POST', `${this.project}/look`, again === undefined ? {} : { again }));
    if (r.ok) this.take(r.studio);
    return r;
  }

  /** Keep these as they are (their marks go until Studio makes them differently once more), or not any more. */
  async leave(paths: readonly string[], leave: boolean): Promise<StudioResult<unknown>> {
    const r = await this.answer(this.ask<{ studio: StudioView | null }>('POST', `${this.project}/leave`, { paths, leave }));
    if (r.ok) this.take(r.studio);
    return r;
  }

  /** Bring these up to date; `anyway`: the ones a person said yes to, knowing what would stop working. */
  update(paths: readonly string[], anyway: readonly string[]): Promise<StudioResult<{ readonly update: StudioUpdateReport }>> {
    return this.answer(this.ask<{ update: StudioUpdateReport }>('POST', `${this.project}/update`, { paths, anyway }));
  }

  /** An asset with what it is made by and what can be set about it. */
  open(path: string): Promise<StudioResult<{ readonly opened: StudioOpened }>> {
    return this.answer(this.ask<{ opened: StudioOpened }>('POST', `${this.project}/open`, { path }));
  }

  /** Its rough shape by a changed recipe, at once: what these scenes show of it (null: nothing), or (null) all of it by itself. */
  shape(path: string, recipe: StudioRecipe, scenes: readonly string[] | null): Promise<StudioResult<{ readonly shape: Uint8Array | null }>> {
    const asked = this.host.bytes(`${this.project}/shape`, { path, recipe, ...(scenes !== null ? { scenes } : {}) });
    return this.answer(asked.then((bytes) => ({ shape: bytes.length === 0 ? null : bytes })));
  }

  /** The finished asset by a changed recipe, which takes Studio seconds; its files are read with `file`. */
  make(path: string, recipe: StudioRecipe): Promise<StudioResult<{ readonly made: StudioMade }>> {
    return this.answer(this.ask<{ made: StudioMade }>('POST', `${this.project}/make`, { path, recipe }));
  }

  /** Take an asset by a changed recipe into the project (`version`: the saved one that was changed, null: none is saved). */
  change(path: string, recipe: StudioRecipe, version: number | null, said: { readonly keep?: StudioKeep; readonly anyway?: boolean }): Promise<StudioResult<{ readonly update: StudioUpdateReport }>> {
    return this.answer(this.ask<{ update: StudioUpdateReport }>('POST', `${this.project}/change`, { path, recipe, version, ...said }));
  }

  /** A file of Studio's that is not in the project: a new one of an asset that is out of date, or one of a finished asset. */
  file(digest: string): Promise<Uint8Array> {
    return this.host.bytes(`${this.project}/files/${digest}`);
  }

  /** What is saved in Studio, and what of it is in the project. */
  saved(): Promise<StudioResult<{ readonly shelf: StudioShelf }>> {
    return this.answer(this.ask<{ shelf: StudioShelf }>('GET', `${this.project}/saved`));
  }

  /** The small picture of a saved one (of each version its own). */
  picture({ name, version }: Pick<StudioSavedAsset, 'name' | 'version'>): Promise<Uint8Array> {
    return this.host.bytes(`${this.project}/pictures/${encodeURIComponent(name)}?v=${version}`);
  }

  /** Bring a saved one into the project, which takes Studio seconds: into a folder of its own in `folder`, and to `place` in a scene (null: nowhere yet). */
  add(name: string, folder: string, place: { readonly sceneId: string; readonly position: readonly number[] } | null): Promise<StudioResult<{ readonly added: StudioAddReport }>> {
    return this.answer(this.ask<{ added: StudioAddReport }>('POST', `${this.project}/add`, { name, folder, ...(place !== null ? { place } : {}) }));
  }

  /** Where Studio is, for every project of this server (the owner's to know and set). */
  setting(): Promise<StudioResult<{ readonly studio: StudioSetting }>> {
    return this.answer(this.ask<{ studio: StudioSetting }>('GET', '/studio'));
  }

  /** Set where Studio is (null: none); answers why it cannot be reached there, in which case nothing changed. */
  async set(url: string | null): Promise<StudioResult<{ readonly studio: StudioSetting }>> {
    const r = await this.answer(this.ask<{ studio: StudioSetting }>('PUT', '/studio', { url }));
    if (r.ok) await (url === null ? this.read() : this.look());
    return r;
  }
}
