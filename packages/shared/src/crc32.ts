/**
 * CRC-32 (ISO-HDLC: reflected polynomial 0xedb88320, initial and final
 * XOR 0xffffffff), the checksum PNG chunks and zip entries carry.
 */

const TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** Updates an unfinalised CRC-32 state (`0xffffffff` initially) over `bytes[start..end)`. */
export function crc32Update(crc: number, bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = crc >>> 0;
  for (let i = start; i < end; i++) c = (TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return c >>> 0;
}

/** Updates an unfinalised CRC-32 state with a little-endian 32-bit word. */
export function crc32U32LE(crc: number, v: number): number {
  let c = crc >>> 0;
  c = (TABLE[(c ^ (v & 0xff)) & 0xff] as number) ^ (c >>> 8);
  c = (TABLE[(c ^ ((v >>> 8) & 0xff)) & 0xff] as number) ^ (c >>> 8);
  c = (TABLE[(c ^ ((v >>> 16) & 0xff)) & 0xff] as number) ^ (c >>> 8);
  c = (TABLE[(c ^ ((v >>> 24) & 0xff)) & 0xff] as number) ^ (c >>> 8);
  return c >>> 0;
}

/** The CRC-32 of `bytes`, as an unsigned 32-bit number. */
export function crc32(bytes: Uint8Array): number {
  return (crc32Update(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}
