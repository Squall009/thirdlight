/**
 * Block chunk files, a retired format the store keeps as stored, through the
 * real service and filesystem on a copy of tests/fixtures/retired-systems/
 * (one scene's chunks in JSON text files, the other's in binary ones).
 *
 * The project opens with every chunk of both forms; a save of an edit in each
 * scene leaves every chunk file byte for byte in its own form, whatever the
 * project's block_chunk_storage says; the binary reader and the JSON writer
 * read back the same chunk; a damaged binary chunk file is refused with its
 * path and left as it is.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { openWorkspaceService } from './service';
import { chunkFileBytes, readBinaryChunkFile } from './chunk-files';
import type { WorkspaceService } from './index';

const FIXTURE = resolve(import.meta.dirname, '..', '..', '..', 'tests', 'fixtures', 'retired-systems');
const PID = 'retired-0001';
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
let seq = 0;

function project(tag: string): { dir: string; open: () => WorkspaceService } {
  const root = join(tmpdir(), `tl-chunks-${tag}-${process.pid}-${Date.now().toString(36)}-${roots.length}`);
  mkdirSync(join(root, 'projects'), { recursive: true });
  roots.push(root);
  cpSync(FIXTURE, join(root, 'projects', PID), { recursive: true });
  return { dir: join(root, 'projects', PID), open: () => openWorkspaceService({ root }) };
}

const revision = (s: WorkspaceService): number => (s.query({ op: 'queryProject', projectId: PID }) as unknown as { revision: number }).revision;
function ok(s: WorkspaceService, op: string, args: Record<string, unknown>): void {
  seq += 1;
  const r = s.runCommand({ op, projectId: PID, expectedRevision: revision(s), requestId: `req-${(0xc000 + seq).toString(16).padStart(32, '0')}`, args }) as unknown as { ok: boolean };
  expect(r.ok, JSON.stringify(r).slice(0, 600)).toBe(true);
}
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const blocksDir = (dir: string, sceneId: string): string => join(dir, 'scenes', `${sceneId}.blocks`);
const chunkFiles = (dir: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const sid of ['scene-main', 'scene-two']) for (const n of readdirSync(blocksDir(dir, sid))) out.set(`${sid}/${n}`, sha(readFileSync(join(blocksDir(dir, sid), n))));
  return out;
};
type Scene = { sceneId: string; blocks?: { entityId: string; chunks?: { cx: number; cz: number }[] }[] };
const scenesOf = (s: WorkspaceService): Scene[] => {
  const r = s.readCapturedV3(PID);
  if (!r.ok) throw new Error(r.error.code);
  return r.read.scenes as unknown as Scene[];
};

describe('block chunk files, kept as stored', () => {
  it('opens with every chunk of both forms; an edit in each scene leaves every chunk file as it was', () => {
    const p = project('kept');
    const s = p.open();
    const before = chunkFiles(p.dir);
    expect([...before.keys()].filter((k) => k.startsWith('scene-main/')).every((k) => k.endsWith('.json'))).toBe(true);
    expect([...before.keys()].filter((k) => k.startsWith('scene-two/')).every((k) => k.endsWith('.bin'))).toBe(true);
    const chunks = scenesOf(s).map((sc) => (sc.blocks ?? []).flatMap((b) => b.chunks ?? []).length);
    expect(chunks).toEqual([3, 2]);
    // The project's setting says binary; the JSON scene stays JSON when it is written.
    ok(s, 'createEntity', { sceneId: 'scene-main', kind: 'box', name: 'Crate', transform: { position: [1, 1, 1] }, box: { size: [1, 1, 1] } });
    ok(s, 'createEntity', { sceneId: 'scene-two', kind: 'box', name: 'Crate', transform: { position: [1, 1, 1] }, box: { size: [1, 1, 1] } });
    expect(chunkFiles(p.dir)).toEqual(before);
    const kept = scenesOf(s).map((sc) => sc.blocks);
    s.close();
    // Read again after a reopen: the same chunks.
    const again = p.open();
    expect(scenesOf(again).map((sc) => sc.blocks)).toEqual(kept);
    again.close();
  });

  it('a binary chunk reads back as the chunk its JSON file would hold', () => {
    const p = project('codec');
    const s = p.open();
    const layer = (scenesOf(s).find((sc) => sc.sceneId === 'scene-two')!.blocks ?? [])[0]!;
    s.close();
    const chunk = readBinaryChunkFile(readFileSync(join(blocksDir(p.dir, 'scene-two'), `${layer.entityId}.0.0.bin`)));
    expect([chunk.cx, chunk.cz]).toEqual([0, 0]);
    expect(chunk.columns.length).toBeGreaterThan(0);
    // Written in the binary form again, the same bytes (the store compares digests and writes nothing unchanged).
    const bin = chunkFileBytes(PID, 'scene-two', layer.entityId, chunk, 'binary').bytes;
    expect(sha(bin)).toBe(sha(readFileSync(join(blocksDir(p.dir, 'scene-two'), `${layer.entityId}.0.0.bin`))));
    const text = new TextDecoder().decode(chunkFileBytes(PID, 'scene-two', layer.entityId, chunk, 'json').bytes);
    expect(text).toContain('"type": "block-chunk"');
  });

  it('a damaged binary chunk file is refused with its path', () => {
    const p = project('damaged');
    const name = readdirSync(blocksDir(p.dir, 'scene-two')).find((n) => n.endsWith('.bin'))!;
    const f = join(blocksDir(p.dir, 'scene-two'), name);
    const bytes = readFileSync(f);
    writeFileSync(f, bytes.subarray(0, bytes.length - 4));
    const s = p.open();
    const q = s.query({ op: 'queryProject', projectId: PID }) as unknown as { ok: boolean };
    expect(q.ok).toBe(false);
    expect(JSON.stringify(q)).toContain(name);
    s.close();
    expect(existsSync(f)).toBe(true);
  });
});
