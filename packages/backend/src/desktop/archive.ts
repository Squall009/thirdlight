/**
 * The archive of a build: a zip for Windows, a tar.gz that keeps file modes
 * for Linux. Nothing is unpacked on disk on the way: a file of a release's zip
 * is copied straight in (raw, CRC and all, zip to zip; inflated as a stream,
 * zip to tar.gz). Nothing here holds the event loop for long: files are read
 * and inflated chunk by chunk, deflating is the thread pool's.
 */
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';
import type { ZipEntry } from '../zip-read';
import { deflatedPayload, fileZipSink, ZipWriter, type ZipPayload } from '../zip-write';
import { writeTarGz, type TarEntry } from './tar-write';

export const EXECUTABLE = 0o755;
export const PLAIN = 0o644;

/** One file of a build. */
export interface BuildFile {
  /** Its path in the build's folder. */
  readonly name: string;
  readonly mode: number;
  /** Its bytes, the file they are in, or an entry of a zip as it is stored there. */
  readonly from: Uint8Array | { readonly path: string; readonly bytes: number } | { readonly raw: Uint8Array; readonly entry: Pick<ZipEntry, 'method' | 'crc' | 'size'> };
}

/** A small file made here. */
export const textFile = (name: string, text: string, mode = PLAIN): BuildFile => ({ name, mode, from: new TextEncoder().encode(text) });

async function zipPayload({ from }: BuildFile): Promise<ZipPayload> {
  if (from instanceof Uint8Array) return deflatedPayload(from);
  if ('raw' in from) return { method: from.entry.method as 0 | 8, crc: from.entry.crc, size: from.entry.size, data: from.raw };
  return deflatedPayload(await readFile(from.path));
}

function* tarEntries(top: string, files: Iterable<BuildFile>): Generator<TarEntry> {
  for (const { name, mode, from } of files) {
    const as = { name: `${top}/${name}`, mode };
    if (from instanceof Uint8Array) yield { ...as, size: from.length, body: from };
    else if ('raw' in from) {
      const { raw, entry } = from;
      yield { ...as, size: entry.size, body: entry.method === 8 ? Readable.from([Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)]).pipe(createInflateRaw()) : raw };
    } else yield { ...as, size: from.bytes, body: createReadStream(from.path) };
  }
}

/** Write a build's files into the archive at `path`, all in the folder `top`. */
export async function writeArchive(path: string, format: 'zip' | 'tar.gz', top: string, files: Iterable<BuildFile>): Promise<void> {
  if (format === 'tar.gz') {
    await writeTarGz(path, tarEntries(top, files));
    return;
  }
  const sink = fileZipSink(path);
  const out = new ZipWriter(sink);
  try {
    for (const f of files) {
      out.add(`${top}/${f.name}`, await zipPayload(f));
      await sink.flush();
    }
    out.finish();
  } finally {
    await sink.close();
  }
}
