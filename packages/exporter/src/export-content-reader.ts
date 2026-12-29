/**
 * How an exported game reads its own files: by the manifest's or catalog's
 * relative path under the export's folder, never a URL, an absolute path or
 * a step out of the export, with no credentials. A read the network lost is
 * asked again for half a minute. The page, the simulation worker and the
 * view worker read with the same rules; what comes back is checked by its
 * reader against the row that names it.
 */
import { DESKTOP_ONLINE_PATH, DESKTOP_WINDOW_PATH, desktopWindowQuery, reach, readAgain, type DesktopOnlineState, type DesktopWindowState } from '@thirdlight/shared';

const RELATIVE_PATH = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.@-]+)*$/;

/** All a page asks for, at its own address. */
const beside = (base: string, path: string, how: RequestInit = {}): ReturnType<typeof reach> => reach(path, () => fetch(new URL(path, base), { credentials: 'omit', ...how }));

/** A reader of the files under `base` (the export's folder: the page's own address). */
export function exportContentReader(base: string): (path: string) => Promise<ArrayBuffer> {
  return (path) => {
    if (!RELATIVE_PATH.test(path) || path.split('/').some((part) => part === '..' || part === '.')) {
      return Promise.reject(new Error(`not a relative artifact path: ${path.slice(0, 80)}`));
    }
    return readAgain(async () => (await beside(base, path)).bytes);
  };
}

/** Tells the desktop program the page runs in whether its window is to be the whole screen (null: only asks); it answers how it is. */
export function desktopWindow(base: string): (full: boolean | null) => Promise<DesktopWindowState> {
  return async (full) => {
    const { bytes } = await beside(base, `${DESKTOP_WINDOW_PATH}?${desktopWindowQuery(full)}`, { cache: 'no-store' });
    return JSON.parse(new TextDecoder().decode(bytes)) as DesktopWindowState;
  };
}

/** Asks the desktop program the page runs in about playing with others; it answers at the page's own address (`base`), in no other place. */
export function desktopOnline(base: string): (query: string) => Promise<DesktopOnlineState> {
  return async (query) => {
    const { bytes } = await beside(base, `${DESKTOP_ONLINE_PATH}?${query}`, { cache: 'no-store' });
    return JSON.parse(new TextDecoder().decode(bytes)) as DesktopOnlineState;
  };
}
