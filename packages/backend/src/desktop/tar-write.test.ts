import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { testTempBase } from '../testing';
import { readTar as readTarChecked } from './fixtures';
import { tarNameSplit, writeTarGz, type TarEntry } from './tar-write';

/** The fixture reader, each header's checksum and magic asserted. */
function readTar(tar: Uint8Array): { name: string; mode: number; type: string; data: Uint8Array }[] {
  const all = readTarChecked(tar);
  for (const e of all) {
    expect(e.sumOk, e.name).toBe(true);
    expect(e.magic).toBe('ustar');
  }
  return all;
}

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

describe('tar writer', () => {
  it('writes a tar.gz that reads back with every mode, size and byte; streamed bodies included', async () => {
    const root = mkdtempSync(join(testTempBase(), 'tl-tarw-'));
    try {
      const big = Uint8Array.from({ length: 200_001 }, (_, i) => (i * 7) & 0xff);
      const longDir = `game/${'d'.repeat(60)}/${'e'.repeat(60)}`;
      const entries: TarEntry[] = [
        { name: 'game/', mode: 0o755, size: 0 },
        { name: 'game/game', mode: 0o755, size: big.length, body: Readable.from([big.subarray(0, 70_000), big.subarray(70_000)]) },
        { name: 'game/run.sh', mode: 0o755, size: 9, body: Buffer.from('#!/bin/sh') },
        { name: 'game/chrome-sandbox', mode: 0o755, size: 3, body: Buffer.from('abc') },
        { name: 'game/resources/app/app.json', mode: 0o644, size: 0, body: new Uint8Array(0) },
        { name: `${longDir}/${'n'.repeat(90)}.txt`, mode: 0o600, size: 2, body: Buffer.from('ok') },
      ];
      const file = join(root, 'game.tar.gz');
      const written = await writeTarGz(file, entries, 1_700_000_000);
      expect(written).toBe(statSync(file).size);
      const back = readTar(new Uint8Array(gunzipSync(readFileSync(file))));
      expect(back.map((e) => [e.name, e.mode, e.type])).toEqual(entries.map((e) => [e.name, e.mode, e.name.endsWith('/') ? '5' : '0']));
      expect(sha(back[1]!.data)).toBe(sha(big));
      expect(Buffer.from(back[5]!.data).toString()).toBe('ok');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('splits a 101–255 byte path at a folder and refuses a longer one by name', async () => {
    const p101 = `${'a'.repeat(50)}/${'b'.repeat(50)}`;
    expect(p101.length).toBe(101);
    expect(tarNameSplit(p101)).toEqual({ ok: true, prefix: 'a'.repeat(50), name: 'b'.repeat(50) });
    const p255 = `${'p'.repeat(154)}/${'n'.repeat(100)}`;
    expect(p255.length).toBe(255);
    expect(tarNameSplit(p255)).toEqual({ ok: true, prefix: 'p'.repeat(154), name: 'n'.repeat(100) });
    // A long name with its folder short enough: the split is at the last slash that fits.
    expect(tarNameSplit(`x/${'q'.repeat(120)}/y`)).toEqual({ ok: true, prefix: `x/${'q'.repeat(120)}`, name: 'y' });
    const tooLong = [`${'p'.repeat(156)}/${'n'.repeat(100)}`, `dir/${'n'.repeat(101)}`, 'z'.repeat(101)];
    for (const p of tooLong) {
      const r = tarNameSplit(p);
      expect(r.ok, p.slice(0, 20)).toBe(false);
      if (!r.ok) expect(r.message).toContain(p);
    }
    const root = mkdtempSync(join(testTempBase(), 'tl-tarw-'));
    try {
      await expect(writeTarGz(join(root, 'bad.tar.gz'), [{ name: tooLong[1]!, mode: 0o644, size: 0, body: new Uint8Array(0) }])).rejects.toThrow(tooLong[1]!);
      await expect(writeTarGz(join(root, 'short.tar.gz'), [{ name: 'f', mode: 0o644, size: 5, body: Buffer.from('abc') }])).rejects.toThrow(/gave 3 bytes/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
