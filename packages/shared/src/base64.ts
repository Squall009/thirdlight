/** Bytes as base64 text and back, by the web's own functions (Node and every browser have them). */
const web = globalThis as unknown as { btoa(binary: string): string; atob(text: string): string };

/** Characters made at a time (arguments of one call). */
const CHUNK = 0x8000;

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return web.btoa(s);
}

/** Null: `text` is not base64. */
export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> | null {
  let s: string;
  try {
    s = web.atob(text);
  } catch {
    return null;
  }
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}
