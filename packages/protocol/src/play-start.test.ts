/**
 * The play-start options (scene, mode, variables, save) and the
 * `debugCommand` and `setQuality` game controls — strict wire validation.
 */
import { describe, expect, it } from 'vitest';

import { parseGameControlRequest, parsePlayStartRequest, validateBridgeEditorToPreview } from './index';

describe('play start options', () => {
  it('accepts a scene, a mode, variables and a save slot; absent options keep the old request', () => {
    expect(parsePlayStartRequest({ options: { demo: false } })).toEqual({ ok: true, request: { demo: false } });
    const r = parsePlayStartRequest({ options: { demo: false, sceneId: 'scene-arena', mode: 'battle', variables: { gold: 100, party: ['a'] } } });
    expect(parsePlayStartRequest({ options: { saveSlot: '2' } })).toEqual({ ok: true, request: { demo: true, start: { saveSlot: '2' } } });
    expect(r).toEqual({ ok: true, request: { demo: false, start: { sceneId: 'scene-arena', mode: 'battle', variables: { gold: 100, party: ['a'] } } } });
    // Project save slots 1-99 and a project save document.
    expect(parsePlayStartRequest({ options: { saveSlot: '42' } }).ok).toBe(true);
    const doc = { format: 'thirdlight.save', version: 2, doc: { big: 'x'.repeat(100_000) } };
    const p = parsePlayStartRequest({ options: { save: doc } });
    expect(p.ok && p.request.start?.save).toEqual(doc);
    // A play-test's threading mode.
    expect(parsePlayStartRequest({ options: { threads: 'single' } })).toEqual({ ok: true, request: { demo: true, start: { threads: 'single' } } });
    expect(parsePlayStartRequest({ options: { threads: 'worker', variables: { a: 1 } } })).toEqual({ ok: true, request: { demo: true, start: { variables: { a: 1 }, threads: 'worker' } } });
    // The network link conditions (rebuilt field by field).
    const link = { delayMs: 80, jitterMs: 40.5, bandwidthBytesPerSecond: 65536, disconnectAfterS: 30, seed: 9 };
    expect(parsePlayStartRequest({ options: { link } })).toEqual({ ok: true, request: { demo: true, start: { link } } });
    for (const bad of [[1], { delayMs: -1 }, { jitterMs: 10_001 }, { bandwidthBytesPerSecond: 100 }, { bandwidthBytesPerSecond: 2048.5 }, { disconnectAfterS: 1e9 }, { seed: -2 }, { loss: 0.1 }]) {
      const r = parsePlayStartRequest({ options: { link: bad } });
      expect(r.ok, JSON.stringify(bad)).toBe(false);
      if (!r.ok) expect(r.error.path ?? '').toMatch(/^\/options\/link/);
    }
  });

  it('takes a place the character starts at, with a scene or without; not with a save, which decides that itself', () => {
    const start = { sceneId: 'scene-arena', place: { position: [10.5, 2, -4], yaw: 90 } };
    expect(parsePlayStartRequest({ options: start })).toEqual({ ok: true, request: { demo: true, start } });
    expect(parsePlayStartRequest({ options: { place: { position: [0, 0, 0] } } })).toEqual({ ok: true, request: { demo: true, start: { place: { position: [0, 0, 0] } } } });
    const bads: [unknown, string][] = [
      [[1, 2, 3], '/options/place'],
      [{ position: [1, 2, 3], scale: 2 }, '/options/place'],
      [{ position: [1, 2] }, '/options/place/position'],
      [{ position: [1, 2, '3'] }, '/options/place/position'],
      [{ position: [1, Number.NaN, 3] }, '/options/place/position'],
      [{ position: [1, 2, 3e6] }, '/options/place/position'],
      [{ position: [1, 2, 3], yaw: 400 }, '/options/place/yaw'],
    ];
    for (const [place, path] of bads) expect(parsePlayStartRequest({ options: { place } }), JSON.stringify(place)).toMatchObject({ ok: false, error: { path } });
    expect(parsePlayStartRequest({ options: { place: { position: [0, 0, 0] }, saveSlot: '2' } })).toMatchObject({ ok: false, error: { path: '/options/place' } });
  });

  it('takes where each endpoint connects (live, a recording, a mock script in the game folder), rebuilt field by field', () => {
    const net = { game: { source: 'recording', file: 'runs/login.json', connection: 2 }, chat: { source: 'mock', script: 'net/mock.mjs' }, auth: { source: 'live' } };
    expect(parsePlayStartRequest({ options: { net } })).toEqual({ ok: true, request: { demo: true, start: { net } } });
    const bads: unknown[] = [[], { Game: { source: 'live' } }, { game: { source: 'socket' } }, { game: { source: 'live', file: 'a.json' } }, { game: { source: 'recording', file: '../a.json' } }, { game: { source: 'recording', file: '/etc/a.json' } }, { game: { source: 'recording', file: 'a.txt' } }, { game: { source: 'recording', file: 'a.json', connection: 0 } }, { game: { source: 'mock', script: 'a/./b.mjs' } }, { game: { source: 'mock', script: 'b.ts' } }];
    for (const bad of bads) {
      const r = parsePlayStartRequest({ options: { net: bad } });
      expect(r.ok, JSON.stringify(bad)).toBe(false);
      if (!r.ok) expect(r.error.path ?? '').toMatch(/^\/options\/net/);
    }
  });

  it('refuses bad values and conflicting options', () => {
    for (const options of [
      { sceneId: 'Bad Scene' },
      { mode: '' },
      { variables: [1] },
      { variables: { 'no spaces': 1 } },
      { variables: { big: 'x'.repeat(5000) } },
      { variables: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, i])) },
      // Only a project save document (the flow save is gone).
      { save: { version: 1, levelId: 'x', run: {} } },
      { saveSlot: '100' },
      { saveSlot: '0' },
      // A project save document needs a version and a doc, and stays within 1 MiB.
      { save: { format: 'thirdlight.save', doc: {} } },
      { save: { format: 'thirdlight.save', version: 1 } },
      { save: { format: 'thirdlight.save', version: 1, doc: 'z'.repeat(1_048_600) } },
      { save: { format: 'thirdlight.save', version: 1, doc: {} }, saveSlot: '1' },
      { sceneId: 'scene-a', saveSlot: 'auto' },
      { unknown: 1 },
      { threads: 'both' },
      { threads: 2 },
    ]) {
      expect(parsePlayStartRequest({ options }).ok, JSON.stringify(options).slice(0, 80)).toBe(false);
    }
  });
});

describe('the debugCommand game control', () => {
  it('carries a name and arguments, and only it does', () => {
    expect(parseGameControlRequest({ command: 'debugCommand', name: 'giveItem', args: { item: 'key', count: 2, loud: true } })).toEqual({
      ok: true,
      request: { command: 'debugCommand', name: 'giveItem', args: { item: 'key', count: 2, loud: true } },
    });
    expect(parseGameControlRequest({ command: 'debugCommand', name: 'heal' })).toEqual({ ok: true, request: { command: 'debugCommand', name: 'heal', args: {} } });
    for (const body of [
      { command: 'debugCommand' },
      { command: 'debugCommand', name: '1x' },
      { command: 'debugCommand', name: 'x', args: { a: {} } },
      { command: 'debugCommand', name: 'x', args: { a: 'y'.repeat(300) } },
      { command: 'start', name: 'x' },
    ]) {
      expect(parseGameControlRequest(body).ok, JSON.stringify(body)).toBe(false);
    }
  });

  it('the bridge passes a debug command (and a snapshot start block) to the preview', () => {
    const psid = `play-${'a'.repeat(32)}`;
    const relayId = `relay-${'b'.repeat(32)}`;
    expect(validateBridgeEditorToPreview({ v: 2, type: 'tl.game.control', playSessionId: psid, relayId, command: 'debugCommand', name: 'nudge', args: { dx: 1 } }).ok).toBe(true);
    expect(validateBridgeEditorToPreview({ v: 2, type: 'tl.game.control', playSessionId: psid, relayId, command: 'debugCommand', name: 'nudge', args: { dx: [1] } }).ok).toBe(false);
    expect(validateBridgeEditorToPreview({ v: 2, type: 'tl.game.control', playSessionId: psid, relayId, command: 'start', name: 'nudge' }).ok).toBe(false);
  });
});

describe('the setQuality game control', () => {
  it('carries a quality level id, and only it does; the bridge passes it to the preview', () => {
    expect(parseGameControlRequest({ command: 'setQuality', level: 'low' })).toEqual({ ok: true, request: { command: 'setQuality', level: 'low' } });
    for (const body of [{ command: 'setQuality' }, { command: 'setQuality', level: 'Low!' }, { command: 'setQuality', level: 3 }, { command: 'mute', level: 'low' }]) {
      expect(parseGameControlRequest(body).ok, JSON.stringify(body)).toBe(false);
    }
    const psid = `play-${'a'.repeat(32)}`;
    const relayId = `relay-${'b'.repeat(32)}`;
    expect(validateBridgeEditorToPreview({ v: 2, type: 'tl.game.control', playSessionId: psid, relayId, command: 'setQuality', level: 'ultra' }).ok).toBe(true);
    expect(validateBridgeEditorToPreview({ v: 2, type: 'tl.game.control', playSessionId: psid, relayId, command: 'setQuality', level: 'Ultra' }).ok).toBe(false);
    expect(validateBridgeEditorToPreview({ v: 2, type: 'tl.game.control', playSessionId: psid, relayId, command: 'mute', level: 'low' }).ok).toBe(false);
  });
});
