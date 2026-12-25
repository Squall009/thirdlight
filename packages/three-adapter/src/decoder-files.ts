/**
 * The files of three's decoders (Basis, Draco), asked for again while the
 * network gives no answer. three's loaders ask for them once, at their first
 * use, and keep what came of it: after one lost request every texture or mesh
 * that needs them would fail until the page is loaded again.
 */
import { noAnswer, readAgain, UnreachableError } from '@thirdlight/shared';

/** A loader's answer about its files while it stands (one that failed is forgotten). */
const ready = new WeakMap<object, Promise<void>>();

/** `e` as thrown by three's file loader: the HTTP answer it got, if one came. */
const statusOf = (e: unknown): number | undefined => (e as { response?: { status?: number } } | null)?.response?.status;

/**
 * Settles once `loader` has its decoder's files. `ask` starts its reads (or gives those under way), `forget` drops its
 * failed answer so that `ask` starts them anew. A file that is not there is not waited for; what fails here is asked
 * for again by the next caller.
 */
export function decoderFiles(loader: object, ask: () => Promise<unknown>, forget: () => void): Promise<void> {
  const known = ready.get(loader);
  if (known !== undefined) return known;
  const files = readAgain(async () => {
    try {
      await ask();
    } catch (e) {
      forget();
      throw noAnswer(statusOf(e)) ? new UnreachableError(`no answer for a decoder's files (${e instanceof Error ? e.message : String(e)})`) : e;
    }
  });
  ready.set(loader, files);
  files.catch(() => ready.delete(loader));
  return files;
}
