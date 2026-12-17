import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PROFILE_CAPTURE_FILE_PATTERN, profileCaptureFileNameAt } from '@thirdlight/shared';
import { captureSavePath, CAPTURES_DIR, CAPTURES_KEPT, capturesToPrune, installCaptureSaves, type CaptureDownload } from './captures';
import { GAME_HOST, GAME_SCHEME } from './policy';

const BLOB = `blob:${GAME_SCHEME}://${GAME_HOST}/5b1c7e2a-0000-4000-8000-000000000000`;
const NAME = profileCaptureFileNameAt('2026-12-17T20:01:02.345Z');
const roots: string[] = [];
const tempDir = (): string => {
  const base = process.env['TMPDIR'] ?? join(process.cwd(), '.tmp');
  mkdirSync(base, { recursive: true });
  const d = mkdtempSync(join(base, 'tl-captures-'));
  roots.push(d);
  return d;
};
afterEach(() => {
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A download as Electron hands it: what the handler set, and its `done` listener to fire. */
function download(url: string, fileName: string): CaptureDownload & { saved: string | null; finish(state: 'completed' | 'cancelled' | 'interrupted'): void } {
  let done: ((e: unknown, s: 'completed' | 'cancelled' | 'interrupted') => void) | null = null;
  return {
    saved: null,
    getURL: () => url,
    getFilename: () => fileName,
    setSavePath(p) {
      this.saved = p;
    },
    once(_ev, l) {
      done = l;
      return this;
    },
    finish(state) {
      done?.({}, state);
    },
  };
}

function session(): { listeners: Array<(e: unknown, item: CaptureDownload) => void>; on(ev: 'will-download', l: (e: unknown, item: CaptureDownload) => void): unknown } {
  const listeners: Array<(e: unknown, item: CaptureDownload) => void> = [];
  return { listeners, on: (_ev, l) => listeners.push(l) };
}

describe('captures: the shell saves the page\'s capture downloads and nothing else', () => {
  it('maps a capture of the game\'s own origin into <user data>/captures and refuses other origins and names', () => {
    expect(PROFILE_CAPTURE_FILE_PATTERN.test(NAME)).toBe(true);
    expect(captureSavePath(BLOB, NAME, '/u/Thirdlight/g')).toBe(join('/u/Thirdlight/g', CAPTURES_DIR, NAME));
    const refused: Array<[string, string]> = [
      ['blob:tlgame://other/1', NAME],
      ['blob:https://example.com/1', NAME],
      ['https://example.com/thirdlight-profile.json', NAME],
      [`${GAME_SCHEME}://${GAME_HOST}/save.json`, NAME],
      ['data:application/json,{}', NAME],
      [BLOB, 'save.json'],
      [BLOB, `../${NAME}`],
      [BLOB, `sub/${NAME}`],
      [BLOB, `${NAME}.exe`],
      [BLOB, NAME.replace('.json', '.js')],
      [BLOB, ''],
    ];
    expect(refused.filter(([u, n]) => captureSavePath(u, n, '/u') === null)).toHaveLength(refused.length);
  });

  it('installs nothing without the flag; with it saves a capture under its name, leaves another download alone and keeps the newest 30', () => {
    const none = session();
    expect(installCaptureSaves(none, null, '/nowhere', () => undefined)).toBe(false);
    expect(none.listeners).toHaveLength(0);

    const userData = tempDir();
    const dir = join(userData, CAPTURES_DIR);
    const ses = session();
    const lines: string[] = [];
    expect(installCaptureSaves(ses, 60, userData, (l) => lines.push(l))).toBe(true);
    expect(ses.listeners).toHaveLength(1);
    const listener = ses.listeners[0]!;

    // Another download: no save path set, so Electron's own handling (a dialog) stays.
    const other = download(BLOB, 'notes.txt');
    listener({}, other);
    expect(other.saved).toBeNull();
    const foreign = download('blob:tlgame://evil/1', NAME);
    listener({}, foreign);
    expect(foreign.saved).toBeNull();

    // 34 captures arrive, a second apart; Electron writes each where the handler said.
    const names: string[] = [];
    for (let i = 0; i < 34; i++) {
      const name = profileCaptureFileNameAt(new Date(Date.UTC(2026, 11, 17, 20, 0, i)).toISOString());
      names.push(name);
      const item = download(BLOB, name);
      listener({}, item);
      expect(item.saved).toBe(join(dir, name));
      writeFileSync(item.saved!, '{}');
      item.finish('completed');
    }
    writeFileSync(join(dir, 'readme.txt'), 'kept');
    const cut = download(BLOB, profileCaptureFileNameAt('2026-12-17T21:00:00.000Z'));
    listener({}, cut);
    cut.finish('interrupted');
    const left = readdirSync(dir).sort();
    expect(left).toEqual([...names.slice(34 - CAPTURES_KEPT), 'readme.txt'].sort());
    expect(lines.filter((l) => l.startsWith('capture deleted'))).toHaveLength(4);
    expect(capturesToPrune(['x.json', ...names.slice(0, 3)], 2)).toEqual([names[0]]);
  });
});
