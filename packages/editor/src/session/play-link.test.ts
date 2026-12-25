import { describe, expect, it } from 'vitest';

import { PlayLink, type PlayStartResult } from './play-link';

const start = (id: string): PlayStartResult => ({ playSessionId: id, playBase: 'http://127.0.0.1:1', snapshotId: 's', revision: 1, expiresAt: 0 });

describe('the editor\'s play link', () => {
  it('ends the running play on its own stop, never on a late stop of the play before it', () => {
    const stops: string[] = [];
    const link = new PlayLink({ projectId: 'p', previewOrigin: '', get: async () => ({}) as never, send: () => true, started: () => undefined, stopped: (r) => void stops.push(r), snapshotFailed: () => undefined });
    // This tab stopped play A (its page gone, so the backend confirms the stop late) and started play B.
    link.begin(start('play-a'));
    link.end('play-a');
    link.begin(start('play-b'));
    expect(link.receiveStopped('play-a', 'request')).toBe(false);
    expect(stops).toEqual([]);
    expect(link.current?.playSessionId).toBe('play-b');
    // B's own stop ends it; a stop without an id (an older backend frame) still ends what runs.
    expect(link.receiveStopped('play-b', 'preview_timeout')).toBe(true);
    expect(stops).toEqual(['preview_timeout']);
    expect(link.current).toBeNull();
    link.begin(start('play-c'));
    expect(link.receiveStopped('', 'request')).toBe(true);
    expect(stops).toEqual(['preview_timeout', 'request']);
  });

  it('says that the play is ready once it can: a line that was down then hears it when it is back, never for a play that ended', () => {
    let open = false;
    const sent: unknown[] = [];
    const link = new PlayLink({ projectId: 'p', previewOrigin: '', get: async () => ({}) as never, send: (frame) => (open ? (sent.push(frame), true) : false), started: () => undefined, stopped: () => undefined, snapshotFailed: () => undefined });
    link.begin(start('play-a'));
    expect(link.ready('play-a')).toBe(false);
    link.connected();
    expect(sent).toEqual([]);
    open = true;
    link.connected();
    link.connected();
    expect(sent).toEqual([{ type: 'play.preview.ready', playSessionId: 'play-a' }]);
    open = false;
    link.begin(start('play-b'));
    link.ready('play-b');
    link.end('play-b');
    open = true;
    link.connected();
    expect(sent).toHaveLength(1);
  });
});
