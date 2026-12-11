/**
 * JSON that carries byte arrays: each `Uint8Array` is written as
 * `{ "$bytes": "<hex>" }` and read back as one, so a document with binary
 * parts (a recorded run's network messages) stays ordinary JSON any tool can
 * read.
 */
import { isPlainObject } from './objects';
import { bytesToHex, hexToBytes } from './sha256';

/** The key a byte array is written under. */
const BYTES_KEY = '$bytes';

/** The value as JSON text, byte arrays as hex. */
export function bytesJsonText(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v instanceof Uint8Array ? { [BYTES_KEY]: bytesToHex(v) } : v));
}

/** JSON text read back, byte arrays restored. */
export function parseBytesJson(text: string): unknown {
  return JSON.parse(text, (_key, v: unknown) => (isPlainObject(v) && typeof v[BYTES_KEY] === 'string' && Object.keys(v).length === 1 ? hexToBytes(v[BYTES_KEY]) : v));
}
