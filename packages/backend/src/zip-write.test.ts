import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { zipDirectory } from './exports';
import { testTempBase } from './testing';
import { zipEntries, zipRaw, zipRead, type ZipResult } from './zip-read';
import { deflatedPayload, fileZipSink, memoryZipSink, storedPayload, ZipWriter } from './zip-write';

/** A small export-shaped folder: nested files, a binary over 64 KiB, an empty file and a UTF-8 name. */
function fixtureExport(root: string): string {
  const dir = join(root, 'game-0001@r3');
  mkdirSync(join(dir, 'js', 'chunks'), { recursive: true });
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>g</title>\n');
  writeFileSync(join(dir, 'js', 'main.js'), 'export const a = 1;\n'.repeat(50));
  writeFileSync(join(dir, 'js', 'chunks', 'c-1.js'), 'export {};\n');
  writeFileSync(join(dir, 'data', 'blob.bin'), Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31 + 7) & 0xff));
  writeFileSync(join(dir, 'data', 'empty.json'), '');
  writeFileSync(join(dir, 'data', 'grüße.txt'), 'hallo');
  return dir;
}

/** Today's export zip of the fixture, recorded from the writer before it gained the chunk sink. */
const FIXTURE_ZIP = { bytes: 71_686, sha256: 'b7329c90d159701095b51155cc0e69c5ab59ae6d143be78b85228ea168055b4e' };

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const ok = <T>(r: ZipResult<T>): T => {
  if (!r.ok) throw new Error(r.message);
  return r.value;
};

describe('zip writer', () => {
  it('gives zipDirectory the export zip\'s bytes unchanged', () => {
    const root = mkdtempSync(join(testTempBase(), 'tl-zipw-'));
    try {
      const z = zipDirectory(fixtureExport(root));
      expect(z.length).toBe(FIXTURE_ZIP.bytes);
      expect(sha(z)).toBe(FIXTURE_ZIP.sha256);
      // Stored, no modes: what the export download always sent.
      const entries = ok(zipEntries(z));
      expect(entries.map((e) => [e.method, e.externalAttrs])).toEqual(entries.map(() => [0, 0]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('writes a file that reads back with the same bytes and unix modes; a raw copy keeps its CRC', async () => {
    const root = mkdtempSync(join(testTempBase(), 'tl-zipw-'));
    try {
      const big = Uint8Array.from({ length: 300_000 }, (_, i) => (i % 251) ^ (i >> 9));
      const files: { name: string; data: Uint8Array; mode?: number; deflate: boolean }[] = [
        { name: 'game/game', data: big, mode: 0o100755, deflate: true },
        { name: 'game/run.sh', data: Buffer.from('#!/bin/sh\nexec ./game "$@"\n'), mode: 0o100755, deflate: false },
        { name: 'game/resources/app/app.json', data: Buffer.from('{"a":1}'), mode: 0o100644, deflate: true },
        { name: 'game/ünïcode.txt', data: Buffer.from('x'), deflate: false },
        { name: 'game/empty', data: new Uint8Array(0), mode: 0o100600, deflate: true },
      ];
      const src = join(root, 'src.zip');
      const sink = fileZipSink(src);
      const w = new ZipWriter(sink);
      for (const f of files) {
        w.add(f.name, f.deflate ? await deflatedPayload(f.data) : storedPayload(f.data), f.mode);
        await sink.flush();
      }
      w.finish();
      await sink.close();
      const bytes = new Uint8Array(readFileSync(src));
      expect(sink.written).toBe(bytes.length);
      const entries = ok(zipEntries(bytes));
      expect(entries.map((e) => e.name)).toEqual(files.map((f) => f.name));
      entries.forEach((e, i) => {
        const f = files[i]!;
        expect(sha(ok(zipRead(bytes, e, 1 << 20))), e.name).toBe(sha(f.data));
        expect(e.externalAttrs >>> 16, e.name).toBe(f.mode ?? 0);
        expect(e.method, e.name).toBe(f.deflate ? 8 : 0);
      });
      expect(entries[0]!.compressedSize).toBeLessThan(big.length);

      // Copy every entry raw into a second archive: compressed bytes and CRCs unchanged, readable as before.
      const copy = memoryZipSink();
      const w2 = new ZipWriter(copy);
      for (const e of entries) w2.add(e.name, { method: e.method as 0 | 8, crc: e.crc, size: e.size, data: ok(zipRaw(bytes, e)) }, e.externalAttrs >>> 16 || undefined);
      w2.finish();
      const out = copy.bytes();
      const copied = ok(zipEntries(out));
      copied.forEach((e, i) => {
        const was = entries[i]!;
        expect([e.crc, e.compressedSize, e.size, e.externalAttrs]).toEqual([was.crc, was.compressedSize, was.size, was.externalAttrs]);
        expect(sha(ok(zipRaw(out, e)))).toBe(sha(ok(zipRaw(bytes, was))));
        expect(sha(ok(zipRead(out, e, 1 << 20)))).toBe(sha(files[i]!.data));
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses entry 65,536 and a payload past 4 GiB by name, and adding after finish', () => {
    const w = new ZipWriter({ write: () => undefined });
    const p = storedPayload(new Uint8Array(0));
    for (let i = 0; i < 0xffff; i += 1) w.add(`f${i}`, p);
    expect(() => w.add('one-too-many', p)).toThrow(/"one-too-many".*65535/);
    const w2 = new ZipWriter({ write: () => undefined });
    expect(() => w2.add('huge.bin', { method: 0, crc: 0, size: 2 ** 32, data: new Uint8Array(0) })).toThrow(/"huge.bin".*4 GiB/);
    w2.finish();
    expect(() => w2.add('late', p)).toThrow(/"late"/);
  });
});
