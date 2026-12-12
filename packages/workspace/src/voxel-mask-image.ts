/**
 * A fill's mask held in an image (`editVoxels` with a fill whose `mask` is
 * `{image}`): the image read from the game folder by the backend's readers
 * (the heightmap's: PNG of 1, 8 or 16 bits, TIFF, …) into the mask's run
 * lengths before the stroke runs, so the stroke itself is the plain command
 * every other caller sends (edit-mask.ts) and lands like any hand edit (the
 * world grid, or a stack's edit layer), one undo step.
 *
 * Placement is one pixel a column of the fill's box: pixel (i, j) is column
 * (min x + i, min z + j), rows top first along +z, so the image's size is
 * the box's columns exactly. A pixel is set where its first channel lies
 * above half its range (black unset, white set, whatever the bit depth).
 */
import { maskColumns } from '@thirdlight/voxel';
import { HeightmapUnreadable, type HeightmapOpen, type HeightSource } from './heightmap-source';
import { refuse, type VoxelWorldError } from './voxel-world-answers';

/** Image rows read at once: a strip, never the image (a reader that read the whole file holds its own copy). */
const MASK_ROWS_A_READ = 256;

/** The command's fill mask named by an image (`{image}` alone), or null when it names none. */
function imageOf(envelope: Record<string, unknown>): { cmd: Record<string, unknown>; image: unknown } | null {
  if (envelope.op !== 'editVoxels') return null;
  const args = envelope.args as Record<string, unknown> | undefined;
  const cmd = args?.command as Record<string, unknown> | undefined;
  if (typeof cmd !== 'object' || cmd === null || cmd.kind !== 'fill') return null;
  const mask = cmd.mask as Record<string, unknown> | undefined;
  if (typeof mask !== 'object' || mask === null || Array.isArray(mask) || !('image' in mask)) return null;
  return { cmd, image: mask.image };
}

/**
 * The envelope with its fill's image mask read into runs (an envelope that names none comes back as it is), or the
 * refusal: no image readers, a path that is not a string, an image that cannot be read or is not the box's size.
 */
export async function withMaskImage(envelope: Record<string, unknown>, gameDir: string | null, open: HeightmapOpen | undefined): Promise<{ ok: true; envelope: Record<string, unknown> } | { ok: false; error: VoxelWorldError }> {
  const named = imageOf(envelope);
  if (named === null) return { ok: true, envelope };
  const at = '/args/command/mask/image';
  const { cmd, image } = named;
  const mask = cmd.mask as Record<string, unknown>;
  if (Object.keys(mask).length !== 1) return refuse('invalid_args', 'validation', 'an image mask is {image} alone', '/args/command/mask');
  if (typeof image !== 'string' || image.length === 0) return refuse('invalid_args', 'validation', 'image is a file of the game folder, by its path from the folder', at);
  const min = cmd.min;
  const max = cmd.max;
  const corner = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isInteger(n));
  // The command's own check names a bad box; the image is read only for one.
  if (!corner(min) || !corner(max) || min[0]! > max[0]! || min[2]! > max[2]!) return { ok: true, envelope };
  if (gameDir === null || open === undefined) return refuse('invalid_args', 'validation', 'this backend reads no images', at);
  let source: HeightSource;
  try {
    source = await open(gameDir, { image });
  } catch (e) {
    if (e instanceof HeightmapUnreadable) return refuse('invalid_args', 'validation', e.message, at);
    throw e;
  }
  try {
    const { width, depth } = maskColumns(min, max);
    if (source.width !== width || source.height !== depth) return refuse('invalid_args', 'validation', `the image is ${source.width} × ${source.height} pixels; the fill's box is ${width} × ${depth} columns (one pixel a column)`, at);
    const runs = await imageRuns(source);
    return { ok: true, envelope: { ...envelope, args: { ...(envelope.args as Record<string, unknown>), command: { ...cmd, mask: { runs } } } } };
  } finally {
    await source.close();
  }
}

/** An image's set pixels as run lengths, row by row, the first run unset. */
async function imageRuns(source: HeightSource): Promise<number[]> {
  const half = source.unitMax / 2;
  const runs: number[] = [];
  let want = false;
  let n = 0;
  for (let y0 = 0; y0 < source.height; y0 += MASK_ROWS_A_READ) {
    const rows = await source.rows(y0, Math.min(MASK_ROWS_A_READ, source.height - y0));
    for (let i = 0; i < rows.length; i++) {
      if (rows[i]! > half === want) n++;
      else {
        runs.push(n);
        want = !want;
        n = 1;
      }
    }
  }
  runs.push(n);
  return runs;
}
