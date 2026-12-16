/**
 * A play's recording for tools over the REAL transports: a real backend
 * process, a real WS standing in for the owner editor, the real stdio MCP
 * tools. `tl_game_control` recordStart / recordStop go to the play's editor
 * as any control does; on the stop the editor files the recording's text
 * (PUT …/play/:id/recording, what the editor does with the page's text) and
 * answers with the file, which the MCP answer carries. The file is in the
 * game folder in the recording format (its frames under a header of the run's start arguments): a play's `recording` network source
 * serves it (the backend's test servers), and `GET …/play-recording` reads it
 * as a playtest input script (the actions and the pointer by run step, what
 * a script cannot send counted).
 *
 * No game runs here (the page's recorder is tested through the game host in
 * tests/integration/net/play-recording.test.ts).
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { recordingText, type ActionFrame } from '@thirdlight/runtime';
import { SYSTEM_UNKNOWN } from '@thirdlight/shared';
import { validateGameControlResult } from '@thirdlight/protocol';

import { NetSourceHost } from '../../../packages/backend/src/net-sources';
import { AUTH_TOKEN, AUTHORING_ORIGIN, V3_PROJECT, cleanupBundles, createMcp, establish, http, makeRoot, openWs, spawnBackend, stopBackend, type BackendProcess, type DisposableRoot, type McpHarness, type WsInbox } from './harness';

let root: DisposableRoot;
let bp: BackendProcess;
let mcp: McpHarness;
let ws: WsInbox;
let playSessionId = '';
let snapshotId = '';
let buildId = '';

const RUN = 100;
/** A recorded run: walk held for 30 steps, a click, a name submitted, the server's open and two messages, two sends. */
function recorded(): ActionFrame[] {
  const at = (stepIndex: number, f: Partial<ActionFrame> = {}): ActionFrame => ({ stepIndex, ...f }) as ActionFrame;
  const frames: ActionFrame[] = [];
  for (let s = RUN; s < RUN + 60; s += 1) {
    const walk = s >= RUN + 5 && s < RUN + 35 ? { move: { v: 1, y: 1, p: s === RUN + 5 ? 'pressed' : 'held' } } : undefined;
    frames.push(at(s, { ...(walk !== undefined ? { actions: walk as never } : {}), ...(s === RUN + 40 ? { pointer: { x: 0.5, y: 0.25, buttons: 1, pressed: 1 } } : {}) }));
  }
  frames[2] = at(RUN + 2, { net: [{ c: 1, k: 'open', t: 1000 }] });
  frames[10] = at(RUN + 10, { actions: { move: { v: 1, y: 1, p: 'held' } } as never, net: [{ c: 1, k: 'message', t: 1100, d: Uint8Array.of(2, 7) }], netSent: [{ c: 1, n: 2, d: Uint8Array.of(1, 7) }] });
  frames[45] = at(RUN + 45, { ui: [{ kind: 'submit', doc: 'form', widget: 'name', name: 'name', value: 'ada' }] as never, net: [{ c: 1, k: 'message', t: 1400, d: Uint8Array.of(3, 1) }], netSent: [{ c: 1, n: 3, s: true }] });
  return frames;
}

function controlResult(command: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ok: true, playSessionId, snapshotId, buildId, runId: `${snapshotId}#0`, command, state: 'running', acceptedAtStep: RUN, inputMode: 'physical', ...extra };
}

beforeAll(async () => {
  root = makeRoot('recording');
  bp = await spawnBackend(root, [{ token: AUTH_TOKEN, scope: `authoring:${V3_PROJECT}` }]);
  mcp = await createMcp(bp.origin, V3_PROJECT, AUTH_TOKEN, 'play-recording-mcp');
  const session = await establish(bp.origin, V3_PROJECT, AUTH_TOKEN);
  ws = await openWs(bp.origin, session);
  const started = await mcp.call('tl_play_start', {});
  expect(started.isError, JSON.stringify(started.body)).toBe(false);
  playSessionId = String(started.body.playSessionId);
  snapshotId = String(started.body.snapshotId);
  buildId = String((started.body.playContent as { buildId: string }).buildId);
  await ws.waitFor((e) => e.type === 'play.started' && e.playSessionId === playSessionId);
  ws.send({ type: 'play.preview.ready', playSessionId });
  await new Promise((r) => setTimeout(r, 50));
}, 90_000);

afterAll(async () => {
  cleanupBundles();
  ws?.close();
  await mcp?.close();
  if (bp) await stopBackend(bp);
  if (root) rmSync(root.root, { recursive: true, force: true });
}, 60_000);

const fileUrl = (id: string): string => `${bp.origin}/api/v1/projects/${V3_PROJECT}/play/${id}/recording`;

describe('tl_game_control recordStart / recordStop: the recording filed in the game folder, replayable by a playtest', () => {
  it('recordStart reaches the play as a control command', async () => {
    const call = mcp.call('tl_game_control', { playSessionId, command: 'recordStart' });
    const request = await ws.waitFor((e) => e.type === 'game.control.request' && e.command === 'recordStart');
    ws.send({ type: 'game.control.ack', relayId: request.relayId, ok: true, result: controlResult('recordStart') });
    const res = await call;
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    expect(res.body.command).toBe('recordStart');
  });

  it('recordStop: the editor files the text, the answer names the file; the file is the recording, on disk', async () => {
    // As the editor writes it: the frames with the run's start arguments in the header (Play's families: other).
    const text = recordingText(recorded(), { system: SYSTEM_UNKNOWN });
    const call = mcp.call('tl_game_control', { playSessionId, command: 'recordStop' });
    const request = await ws.waitFor((e) => e.type === 'game.control.request' && e.command === 'recordStop');
    // What the editor does with the page's text before it answers.
    const filed = await http(fileUrl(playSessionId), { method: 'PUT', rawBody: new TextEncoder().encode(text), headers: { 'content-type': 'application/json' }, token: AUTH_TOKEN, origin: AUTHORING_ORIGIN });
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    const body = filed.body as { file: string; bytes: number; frames: number };
    expect(body).toMatchObject({ file: `.thirdlight/recordings/${playSessionId}-1.json`, frames: 60 });
    const result = controlResult('recordStop', { recording: { frames: 60, fromStep: RUN, toStep: RUN + 59, file: body.file, bytes: body.bytes } });
    expect(validateGameControlResult(result).ok).toBe(true);
    ws.send({ type: 'game.control.ack', relayId: request.relayId, ok: true, result });
    const res = await call;
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    expect(res.body.recording).toMatchObject({ file: body.file, frames: 60 });
    const onDisk = join(root.v3Dir, body.file);
    expect(existsSync(onDisk)).toBe(true);
    expect(readFileSync(onDisk, 'utf8')).toBe(text);
    // A second stop's file is the next one of the play.
    const again = await http(fileUrl(playSessionId), { method: 'PUT', rawBody: new TextEncoder().encode(text), headers: { 'content-type': 'application/json' }, token: AUTH_TOKEN, origin: AUTHORING_ORIGIN });
    expect((again.body as { file: string }).file).toBe(`.thirdlight/recordings/${playSessionId}-2.json`);
  });

  it('refuses what is not a recording, an unknown play and a missing token', async () => {
    const put = (id: string, text: string, token?: string) => http(fileUrl(id), { method: 'PUT', rawBody: new TextEncoder().encode(text), headers: { 'content-type': 'application/json' }, ...(token !== undefined ? { token } : {}), origin: AUTHORING_ORIGIN });
    const notJson = await put(playSessionId, 'not json', AUTH_TOKEN);
    expect(notJson.status).toBe(400);
    const descending = await put(playSessionId, JSON.stringify([{ stepIndex: 5 }, { stepIndex: 4 }]), AUTH_TOKEN);
    expect(descending.status).toBe(400);
    expect(JSON.stringify(descending.body)).toContain('ascends');
    expect((await put(`play-${'0'.repeat(32)}`, '[]', AUTH_TOKEN)).status).toBe(404);
    expect((await put(playSessionId, '[]')).status).toBe(401);
  });

  it('the file plays the server as a recording source, and reads as a playtest input script', async () => {
    const file = `.thirdlight/recordings/${playSessionId}-1.json`;
    // The server's side: the play's network source serves the recorded connection (open, then two messages).
    const sources = new NetSourceHost(() => undefined);
    const served = await sources.start('play-x', root.v3Dir, { game: { source: 'recording', file } }, ['game']);
    expect(served.ok, JSON.stringify(served)).toBe(true);
    sources.dispose();

    // The input: the walk as one held run after its press, the click, the neutral rest as gaps; the submit counted.
    const script = await http(`${bp.origin}/api/v1/projects/${V3_PROJECT}/play-recording?file=${encodeURIComponent(file)}`, { token: AUTH_TOKEN, origin: AUTHORING_ORIGIN });
    expect(script.status, JSON.stringify(script.body)).toBe(200);
    const s = script.body as { frames: { stepOffset: number; steps?: number; actions?: unknown; pointer?: unknown }[]; steps: number; notReplayed: Record<string, number> };
    expect(s.steps).toBe(60);
    expect(s.notReplayed).toEqual({ ui: 1, commands: 0, dialogue: 0 });
    expect(s.frames).toEqual([
      { stepOffset: 5, actions: { move: { v: 1, y: 1, p: 'pressed' } } },
      { stepOffset: 6, steps: 29, actions: { move: { v: 1, y: 1, p: 'held' } } },
      { stepOffset: 40, pointer: { x: 0.5, y: 0.25, buttons: 1, pressed: 1 } },
    ]);
    const outside = await http(`${bp.origin}/api/v1/projects/${V3_PROJECT}/play-recording?file=${encodeURIComponent('../x.json')}`, { token: AUTH_TOKEN, origin: AUTHORING_ORIGIN });
    expect(outside.status).toBe(400);
    const missing = await http(`${bp.origin}/api/v1/projects/${V3_PROJECT}/play-recording?file=runs%2Fnone.json`, { token: AUTH_TOKEN, origin: AUTHORING_ORIGIN });
    expect(missing.status).toBe(400);
  });
});
