/**
 * The markers of a C3D motion capture file: where each of the small balls on
 * an actor's skin was, frame by frame. What else such a file may hold (force
 * plates, muscles) is passed over. Lengths come out in metres, y up.
 *
 * The format: blocks of 512 bytes; a header, the parameters (named values in
 * named groups), then the frames, each with four numbers a marker.
 * https://www.c3d.org/docs/C3D_User_Guide.pdf
 */
import type { Vec3 } from './math.mts';

export interface Markers {
  /** Seconds a frame. */
  readonly frameTime: number;
  readonly frames: number;
  /** A marker's place in each frame (NaN: no camera saw it). */
  readonly position: ReadonlyMap<string, readonly Vec3[]>;
}

const BLOCK = 512;

/** The parameters by `GROUP:NAME`: texts, or numbers. */
function parametersOf(bytes: DataView, start: number): Map<string, string[] | number[]> {
  const groups = new Map<number, string>();
  const found: { group: number; name: string; value: string[] | number[] }[] = [];
  const text = (at: number, length: number): string => String.fromCharCode(...Array.from({ length }, (_, i) => bytes.getUint8(at + i)));
  for (let at = start + 4; ; ) {
    const length = Math.abs(bytes.getInt8(at));
    const id = bytes.getInt8(at + 1);
    if (length === 0 || id === 0) break;
    const name = text(at + 2, length);
    const next = at + 2 + length;
    const offset = bytes.getInt16(next, true);
    if (id < 0) groups.set(-id, name);
    else {
      const type = bytes.getInt8(next + 2);
      const sizes = Array.from({ length: bytes.getUint8(next + 3) }, (_, i) => bytes.getUint8(next + 4 + i));
      const data = next + 4 + sizes.length;
      const count = sizes.reduce((n, s) => n * s, 1);
      const value =
        type === -1
          ? Array.from({ length: sizes.length > 1 ? count / sizes[0]! : 1 }, (_, i) => text(data + i * (sizes[0] ?? 1), sizes[0] ?? 1).trim())
          : Array.from({ length: count }, (_, i) => (type === 4 ? bytes.getFloat32(data + i * 4, true) : type === 2 ? bytes.getInt16(data + i * 2, true) : bytes.getUint8(data + i)));
      found.push({ group: id, name, value });
    }
    if (offset === 0) break;
    at = next + offset;
  }
  return new Map(found.map((p) => [`${groups.get(p.group) ?? ''}:${p.name}`, p.value]));
}

export function readC3d(file: Uint8Array): Markers {
  const bytes = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const parameters = (bytes.getUint8(0) - 1) * BLOCK;
  if (bytes.getUint8(1) !== 0x50 || bytes.getUint8(parameters + 3) !== 84) throw new Error('not a C3D file as PCs write them');
  const p = parametersOf(bytes, parameters);
  const [points, analog] = [bytes.getUint16(2, true), bytes.getUint16(4, true)];
  const frames = bytes.getUint16(8, true) - bytes.getUint16(6, true) + 1;
  // Below zero: the numbers are written as they are, not as steps of it.
  if (!(bytes.getFloat32(12, true) < 0)) throw new Error('a C3D file with whole numbers is not read here');
  const start = (bytes.getUint16(16, true) - 1) * BLOCK;
  const rate = bytes.getFloat32(20, true);
  const labels = p.get('POINT:LABELS') as string[];
  const unit = (p.get('POINT:UNITS') as string[] | undefined)?.[0] === 'mm' ? 0.001 : 1;
  const size = (points * 4 + analog) * 4;
  const position = new Map<string, Vec3[]>();
  labels.slice(0, points).forEach((label, i) => {
    position.set(label, Array.from({ length: frames }, (_, f): Vec3 => {
      const at = start + f * size + i * 16;
      const [x, y, z, seen] = [0, 4, 8, 12].map((o) => bytes.getFloat32(at + o, true)) as [number, number, number, number];
      // The file's z is up.
      return seen < 0 ? [NaN, NaN, NaN] : [x * unit, z * unit, -y * unit];
    }));
  });
  return { frameTime: 1 / rate, frames, position };
}
