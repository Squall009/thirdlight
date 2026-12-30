/**
 * Memory given back the moment nobody needs it.
 *
 * What a texture's file, a decoder or a worker hands over lies outside the script's heap, and stays there until the
 * browser finds out that nobody holds it: mostly with a clean-up of all memory, which holds the page up for several
 * pictures. The browser starts one as soon as there is a certain share more of it than after the last, so hundreds of
 * megabytes that are sent to the graphics card once and never looked at again bring one after the other. Taken from
 * their array the bytes go at once, and nobody has to look for them.
 */

/** The bytes behind `data` are gone from here on: every view of them is empty (nothing where the browser cannot, or others share them). */
export function giveBack(data: ArrayBufferView | ArrayBufferLike): void {
  const buffer = (ArrayBuffer.isView(data) ? data.buffer : data) as ArrayBufferLike & { transfer?: (length: number) => ArrayBuffer };
  if (buffer instanceof ArrayBuffer && buffer.byteLength > 0) buffer.transfer?.(0);
}
