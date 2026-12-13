/**
 * The backend's one zip writer: local headers, entry bytes and the central directory, written to a chunk sink.
 * Plain Node, no zip library and no zip64: an archive refuses (by the entry's name) to pass 65,535 entries or
 * 4 GiB. The export download writes a stored zip into memory; a desktop build writes to a file, copying entries
 * of Electron's zip raw (already deflated, with their CRC) and deflating the rest. An entry given a unix mode is
 * written as made on unix, so an unzip keeps its permissions; one without is written exactly as the export zip
 * always was.
 */
import { open, type FileHandle } from 'node:fs/promises';
import { crc32, deflateRaw } from 'node:zlib';

/** Where the writer's bytes go, in order. */
export interface ZipSink {
  write(chunk: Uint8Array): void;
}

/** One entry, ready to write: its bytes as they go into the archive. */
export interface ZipPayload {
  /** 0 stored, 8 deflate. */
  readonly method: 0 | 8;
  /** CRC-32 of the uncompressed bytes. */
  readonly crc: number;
  /** Uncompressed size. */
  readonly size: number;
  /** The bytes as stored in the archive (compressed when `method` is 8). */
  readonly data: Uint8Array;
}

const LOC_SIG = 0x04034b50;
const CEN_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const MAX_ENTRIES = 0xffff;
const MAX_U32 = 0xffffffff;
const UTF8_NAMES = 0x0800;
const VERSION = 20;
const MADE_ON_UNIX = 3 << 8;
// A fixed DOS time (zip has no timezone); an export's identity is its buildId, not mtimes.
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1; // 1980-01-01

/** A stored entry. */
export function storedPayload(bytes: Uint8Array): ZipPayload {
  return { method: 0, crc: crc32(bytes) >>> 0, size: bytes.length, data: bytes };
}

/** A deflated entry, compressed on libuv's thread pool (never on the event loop). */
export function deflatedPayload(bytes: Uint8Array): Promise<ZipPayload> {
  return new Promise((done, fail) => {
    deflateRaw(bytes, (err, out) => (err !== null ? fail(err) : done({ method: 8, crc: crc32(bytes) >>> 0, size: bytes.length, data: new Uint8Array(out.buffer, out.byteOffset, out.byteLength) })));
  });
}

/** Writes entries to a sink, then the central directory on `finish`. */
export class ZipWriter {
  private readonly central: Uint8Array[] = [];
  private offset = 0;
  private count = 0;
  private finished = false;
  private readonly enc = new TextEncoder();

  constructor(private readonly sink: ZipSink) {}

  /** Add one entry; `mode` (e.g. 0o100755) marks it as made on unix with those permissions. */
  add(name: string, p: ZipPayload, mode?: number): void {
    if (this.finished) throw new Error(`zip: "${name}" added after the archive was finished`);
    if (this.count >= MAX_ENTRIES) throw new Error(`zip: "${name}" would be entry ${this.count + 1}; a zip without zip64 holds at most ${MAX_ENTRIES}`);
    if (p.size > MAX_U32 || p.data.length > MAX_U32 || this.offset + 30 + p.data.length > MAX_U32) throw new Error(`zip: "${name}" would pass 4 GiB; a zip without zip64 stops there`);
    const nameBytes = this.enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, LOC_SIG, true);
    lv.setUint16(4, VERSION, true);
    lv.setUint16(6, UTF8_NAMES, true);
    lv.setUint16(8, p.method, true);
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, p.crc, true);
    lv.setUint32(18, p.data.length, true);
    lv.setUint32(22, p.size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, CEN_SIG, true);
    cv.setUint16(4, mode === undefined ? VERSION : MADE_ON_UNIX | VERSION, true);
    cv.setUint16(6, VERSION, true);
    cv.setUint16(8, UTF8_NAMES, true);
    cv.setUint16(10, p.method, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, p.crc, true);
    cv.setUint32(20, p.data.length, true);
    cv.setUint32(24, p.size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(38, mode === undefined ? 0 : ((mode & 0xffff) << 16) >>> 0, true);
    cv.setUint32(42, this.offset, true);
    cd.set(nameBytes, 46);
    this.sink.write(local);
    this.sink.write(p.data);
    this.central.push(cd);
    this.offset += local.length + p.data.length;
    this.count += 1;
  }

  /** Write the central directory and the end record. */
  finish(): void {
    if (this.finished) return;
    this.finished = true;
    const cdSize = this.central.reduce((n, c) => n + c.length, 0);
    if (this.offset + cdSize + 22 > MAX_U32) throw new Error('zip: the central directory would pass 4 GiB; a zip without zip64 stops there');
    for (const c of this.central) this.sink.write(c);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, EOCD_SIG, true);
    ev.setUint16(8, this.count, true);
    ev.setUint16(10, this.count, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, this.offset, true);
    this.sink.write(end);
  }
}

/** Collects the archive in memory. */
export function memoryZipSink(): ZipSink & { bytes(): Uint8Array } {
  const parts: Uint8Array[] = [];
  return {
    write: (c) => void parts.push(c),
    bytes: () => {
      const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out;
    },
  };
}

/**
 * Writes the archive to a file. Chunks queue until `flush`, which writes them with the file system's async calls;
 * a packager flushes after each entry, so at most one entry waits in memory.
 */
export function fileZipSink(path: string): ZipSink & { flush(): Promise<void>; close(): Promise<void>; readonly written: number } {
  let queue: Uint8Array[] = [];
  let handle: FileHandle | null = null;
  let written = 0;
  const flush = async (): Promise<void> => {
    if (handle === null) handle = await open(path, 'w');
    const chunks = queue;
    queue = [];
    for (const c of chunks) {
      let at = 0;
      while (at < c.length) at += (await handle.write(c, at, c.length - at)).bytesWritten;
      written += c.length;
    }
  };
  return {
    write: (c) => void queue.push(c),
    flush,
    close: async () => {
      await flush();
      await handle?.close();
      handle = null;
    },
    get written() {
      return written;
    },
  };
}
