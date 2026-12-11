/**
 * Network endpoints at the HTTP boundary, on a real backend:
 *
 * - `setNetEndpoints` over the commands route: refused addresses and
 *   duplicate ids say why, undo and redo restore the whole list;
 * - Play's policy: the play shell's `connect-src` holds exactly the declared
 *   Play addresses (and the page config names them by id); the simulation
 *   worker's script, asked for with the play's content id, carries the same
 *   policy, and without it the plain one;
 * - the export writes the export addresses to `network.json` beside
 *   index.html (an empty map when none are declared: every export has the
 *   file, so the page's read of it never fails; never the Play addresses, never in the manifest); a copy
 *   edited by hand is the one the page reads, and a ws:// address in it is
 *   refused; the shipped scripts name the socket constructor only in the
 *   engine's transport form.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseNetDeployFile } from '@thirdlight/project-model';

import { FakeEditor } from '../../../packages/backend/src/test-editor';
import { api, establish, mkSessionId, startBackend, upgrade } from '../../../packages/backend/src/test-helpers';
import { sendCommand } from '../../support/commands';
import { testTempBase } from '../../../packages/backend/src/testing';

const PID = 'demo-0001';
const REPO_ROOT = new URL('../../..', import.meta.url).pathname.replace(/\/$/, '');
const ENDPOINTS = [
  { id: 'game', url: 'wss://game.example.com/socket', playUrl: 'ws://localhost:9001/game' },
  { id: 'chat', url: 'wss://chat.example.com/socket' },
];

const count = (s: string, needle: string): number => s.split(needle).length - 1;

describe('network endpoints over HTTP', () => {
  it('are set by command, bound Play\'s policy exactly, and ship as an editable deploy file beside the export', async () => {
    const exportRoot = mkdtempSync(join(testTempBase(), 'tl-net-export-'));
    const tb = await startBackend({ exportRoot, engineRoot: REPO_ROOT, timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 300 } });
    try {
      const route = { projectId: PID, command: async (body: Record<string, unknown>) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
      const applied = async (op: string, args: Record<string, unknown>): Promise<boolean> => (await sendCommand(route, op, args, { clientId: 'net-test' }))['ok'] === true;
      const stored = (): unknown => {
        const r = tb.backend._test.service.readCapturedV3(PID);
        if (!r.ok) throw new Error(r.error.code);
        return (r.read.content as { netEndpoints?: unknown }).netEndpoints;
      };

      // --- the command -------------------------------------------------------
      for (const bad of [
        [{ id: 'game', url: 'ws://game.example.com/' }],
        [{ id: 'game', url: 'wss://game.example.com/', playUrl: 'ws://8.8.8.8/' }],
        [{ id: 'game', url: 'wss://game.example.com/?token=x' }],
        [{ id: 'game', url: 'wss://a.example/' }, { id: 'game', url: 'wss://b.example/' }],
      ]) {
        expect(await applied('setNetEndpoints', { endpoints: bad })).toBe(false);
      }
      expect(await applied('setNetEndpoints', { endpoints: 'game' })).toBe(false);
      expect(stored()).toBeUndefined();

      // --- an export with no endpoints ----------------------------------------
      // Its deploy file is there too, an empty map: the page reads it and finds no endpoint (no failed request, no warning).
      const bare = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
      expect(bare.status).toBe(200);
      const bareOut = bare.json as { outputDir: string; files: Record<string, number> };
      expect(Object.keys(bareOut.files)).toContain('network.json');
      const bareRead = parseNetDeployFile(readFileSync(join(exportRoot, bareOut.outputDir, 'network.json'), 'utf8'));
      expect(bareRead).toEqual({ endpoints: {}, problems: [] });
      expect(await applied('setNetEndpoints', { endpoints: ENDPOINTS })).toBe(true);
      // Canonical: in id order, field by field.
      expect(stored()).toEqual([ENDPOINTS[1], ENDPOINTS[0]]);
      expect(await applied('undo', {})).toBe(true);
      expect(stored()).toBeUndefined();
      expect(await applied('redo', {})).toBe(true);
      expect(stored()).toEqual([ENDPOINTS[1], ENDPOINTS[0]]);

      // --- Play's policy -----------------------------------------------------
      // The test backend's play build has stub scripts; a worker script stub joins them.
      writeFileSync(join(tb.root, 'preview', 'sim-worker.js'), '// simulation worker stub (tests)\n');
      const sid = mkSessionId();
      const est = await establish(tb, sid);
      const ws = await upgrade(tb, sid, est.wsToken);
      await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
      const editor = new FakeEditor(ws);
      const play = await api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb.authToken });
      expect(play.status).toBe(200);
      const psid = (play.json as { playSessionId: string }).playSessionId;
      const content = (play.json as { playContent: { contentId: string } }).playContent;
      const shell = await fetch(`${tb.prevUrl}/play/${psid}?content=${content.contentId}`);
      const csp = shell.headers.get('content-security-policy') ?? '';
      const connect = /connect-src ([^;]*)/.exec(csp)![1]!.trim().split(/\s+/);
      expect(connect.sort()).toEqual(["'self'", 'blob:', 'ws://localhost:9001/game', 'wss://chat.example.com/socket'].sort());
      const html = await shell.text();
      expect(html).toContain('window.__thirdlightNet = {"chat":"wss://chat.example.com/socket","game":"ws://localhost:9001/game"};');
      // The simulation worker's script runs under its own response's policy: the play's, when asked for with the play's content id.
      const build = /<script src="(\/play-build\/[0-9a-f]{64}\/)game\.js"><\/script>/.exec(html)![1]!;
      const withPlay = await fetch(`${tb.prevUrl}${build}sim-worker.js?content=${content.contentId}`);
      expect(withPlay.status).toBe(200);
      expect(withPlay.headers.get('content-security-policy')).toContain('connect-src \'self\' blob: wss://chat.example.com/socket ws://localhost:9001/game;');
      const plain = await fetch(`${tb.prevUrl}${build}sim-worker.js`);
      expect(/connect-src ([^;]*)/.exec(plain.headers.get('content-security-policy') ?? '')![1]!.trim()).toBe("'self' blob:");
      editor.close();

      // --- the export's deploy file -------------------------------------------
      const exp = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
      expect(exp.status).toBe(200);
      const out = exp.json as { outputDir: string; files: Record<string, number> };
      expect(Object.keys(out.files)).toContain('network.json');
      const dir = join(exportRoot, out.outputDir);
      const deployed = readFileSync(join(dir, 'network.json'), 'utf8');
      expect(JSON.parse(deployed)).toEqual({ endpoints: { chat: 'wss://chat.example.com/socket', game: 'wss://game.example.com/socket' } });
      // Never the Play address, and no address in the manifest the build is bound to.
      for (const f of ['manifest.json', 'index.html', 'js/main.js', 'js/sim-worker.js']) {
        const text = readFileSync(join(dir, f), 'utf8');
        expect(text).not.toContain('game.example.com');
        expect(text).not.toContain('localhost:9001');
        // The socket constructor only in the engine's transport form, once.
        if (f.endsWith('.js')) {
          expect(count(text, 'WebSocket')).toBe(count(text, 'globalThis.WebSocket'));
          expect(count(text, 'globalThis.WebSocket')).toBe(1);
        }
      }
      // Edited on the server: the edited address is the one the page reads; a ws:// one is refused.
      writeFileSync(join(dir, 'network.json'), JSON.stringify({ endpoints: { game: 'wss://moved.example.com/socket', chat: 'ws://chat.example.com/socket' } }));
      const read = parseNetDeployFile(readFileSync(join(dir, 'network.json'), 'utf8'));
      expect(read.endpoints).toEqual({ game: 'wss://moved.example.com/socket' });
      expect(read.problems).toHaveLength(1);
    } finally {
      await tb.teardown();
      rmSync(exportRoot, { recursive: true, force: true });
    }
  }, 180_000);
});
