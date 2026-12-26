/** Single files out of a tar.gz held in memory, read as it is inflated: the archive is never whole in memory a second time, and nothing of it reaches the disk. */
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

const BLOCK = 512;

const text = (b: Buffer, at: number, length: number): string => b.toString('latin1', at, at + length).replace(/\0.*$/s, '');

/** The files of `archive` named in `names` (a name it lacks is missing in the answer). Throws when it is no tar.gz. */
export async function filesOfTarGz(archive: Uint8Array, names: readonly string[]): Promise<Map<string, Uint8Array>> {
  const found = new Map<string, Uint8Array>();
  let header = Buffer.alloc(0);
  /** The file that is read now (null: one that is passed over), and what is left of it with its padding. */
  let file: { name: string; bytes: Buffer; at: number } | null = null;
  let left = 0;
  const source = Readable.from([Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength)]).pipe(createGunzip());
  for await (const piece of source as AsyncIterable<Buffer>) {
    let at = 0;
    while (at < piece.length) {
      if (left > 0) {
        const n = Math.min(left, piece.length - at);
        if (file !== null && file.at < file.bytes.length) {
          const wanted = Math.min(n, file.bytes.length - file.at);
          piece.copy(file.bytes, file.at, at, at + wanted);
          file.at += wanted;
        }
        left -= n;
        at += n;
        continue;
      }
      if (file !== null) {
        found.set(file.name, file.bytes);
        file = null;
        if (found.size === names.length) return found;
      }
      const n = Math.min(BLOCK - header.length, piece.length - at);
      header = Buffer.concat([header, piece.subarray(at, at + n)]);
      at += n;
      if (header.length < BLOCK) continue;
      const h = header;
      header = Buffer.alloc(0);
      // Two empty blocks end the archive.
      if (h.every((b) => b === 0)) continue;
      if (text(h, 257, 5) !== 'ustar') throw new Error('it is not a tar archive');
      const size = parseInt(text(h, 124, 12).trim(), 8);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('the tar archive is damaged');
      const prefix = text(h, 345, 155);
      const name = prefix === '' ? text(h, 0, 100) : `${prefix}/${text(h, 0, 100)}`;
      const kind = text(h, 156, 1);
      if ((kind === '0' || kind === '') && names.includes(name)) file = { name, bytes: Buffer.alloc(size), at: 0 };
      left = Math.ceil(size / BLOCK) * BLOCK;
      if (file !== null && left === 0) {
        found.set(name, file.bytes);
        file = null;
      }
    }
  }
  return found;
}
