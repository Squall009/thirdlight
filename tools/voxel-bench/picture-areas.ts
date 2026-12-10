/**
 * Which pictures of the set a change needs (`tools/gate.sh phase`: the paths changed since the merge base with
 * main). One table from path patterns to areas, and a pure function from a list of changed paths to the ids to take.
 *
 * The table lists what is safe to skip and what belongs to one area; every other path is the renderer's shared code
 * and takes the whole set. Listing the shared files instead would miss every new file, so a file nobody listed can
 * never skip a picture: a wrong guess costs minutes of pictures, never a missed one. Every path under `packages/`
 * that no area names, the lockfile and the picture code itself are shared that way. A picture not taken is
 * `not taken: untouched` in the pack (picture-pack.ts): the read and the review page show it as the previous pack's.
 */
import { PICTURES, type PictureEntry } from './picture-list';

/** A file's name split into lower-case words (`WaterBodyFields.tsx` → water, body, fields, tsx). */
function words(path: string): string[] {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== '');
}
const named = (...ws: string[]) => (path: string): boolean => words(path).some((w) => ws.includes(w));
const cameraOrScreen = (p: PictureEntry): string => (p.kind === 'world' ? p.camera : p.screen);
const startsWith = (...prefixes: string[]) => (p: PictureEntry): boolean => prefixes.some((x) => cameraOrScreen(p).startsWith(x));

/** The picture code: what takes the pictures and where they are placed. A change here takes the whole set. */
const PICTURE_CODE = /^tools\/(voxel-bench\/(picture-[^/]*|pictures-cli|light-shots-cli|lighting-cameras|editor-screens|bench-world[^/]*)\.ts|perf\/frame-run\.ts)$/;

/**
 * Paths that take no picture. Tests (and the tools' own unit tests), documentation, the MCP adapter, the protocol
 * and the exporter's scan draw nothing; the repository's tools other than the benches draw nothing either.
 */
const NO_PICTURE = /^(docs\/|archive\/|tests\/|packages\/(mcp-adapter|protocol)\/|packages\/exporter\/src\/scan\.ts$|tools\/(?!voxel-bench\/|perf\/))|\.md$/;
/** A unit test anywhere (the picture code's own too) draws nothing. */
const UNIT_TEST = /\.test\.(ts|tsx|mjs|mts)$/;

/** The areas: a package path whose file belongs to one takes that area's pictures (and no other). */
export const PICTURE_AREAS: readonly { readonly area: string; readonly file: (path: string) => boolean; readonly takes: (p: PictureEntry) => boolean }[] = [
  {
    area: 'fog',
    file: (path) => named('fog', 'gas')(path) || path.includes('/src/fog/'),
    takes: (p) => startsWith('fog-')(p) || cameraOrScreen(p) === 'world-fill',
  },
  {
    area: 'fluids',
    file: named('fluid', 'fluids', 'water', 'liquid', 'lava', 'sea', 'underwater', 'ripples', 'waves', 'wading'),
    takes: startsWith('water', 'lava-', 'sea-', 'wading', 'fluid-', 'flow-'),
  },
  {
    area: 'plants and cover',
    file: named('plant', 'plants', 'cover', 'dressing', 'impostor', 'impostors', 'forest'),
    takes: startsWith('cover-', 'forest-', 'cards-', 'static-props', 'dressing-', 'large-plants', 'impostor-'),
  },
  {
    area: 'see-through',
    file: (path) => /see-through|occluder|cutaway/i.test(path.slice(path.lastIndexOf('/') + 1)),
    takes: (p) => (p.kind === 'world' && p.run === 'seeThrough') || startsWith('see-through-', 'cutaway')(p),
  },
  {
    area: 'the light volume',
    file: (path) => /(^|\/)voxel-light-volume[^/]*$/.test(path),
    takes: (p) => (p.kind === 'world' && (p.run === 'dayVolume' || p.run === 'lampsVolume')) || cameraOrScreen(p) === 'play-profiler-volume',
  },
  {
    area: 'effects',
    file: (path) => path.startsWith('packages/effects/') || named('effect', 'effects', 'particle', 'particles', 'flipbook')(path),
    takes: startsWith('fires-'),
  },
  {
    area: 'material sets',
    file: (path) => /(^|\/)(voxel-material-(pool|residency|table)|texture-sets)\.ts$/.test(path),
    takes: (p) => p.kind === 'world' && p.run === 'sets',
  },
  {
    area: 'the editor',
    file: (path) => path.startsWith('packages/editor/'),
    takes: (p) => p.kind === 'screen',
  },
];

/** What one path takes: its area and ids ('all': the renderer's shared code). */
export function pathArea(path: string, list: readonly PictureEntry[] = PICTURES): { readonly area: string; readonly ids: readonly string[] | 'all' } {
  if (UNIT_TEST.test(path)) return { area: 'no picture', ids: [] };
  if (PICTURE_CODE.test(path)) return { area: 'the picture code', ids: 'all' };
  if (NO_PICTURE.test(path)) return { area: 'no picture', ids: [] };
  if (path.startsWith('packages/')) {
    const a = PICTURE_AREAS.find((x) => x.file(path));
    if (a !== undefined) return { area: a.area, ids: list.filter(a.takes).map((p) => p.id) };
  }
  return { area: path === 'package-lock.json' ? 'the lockfile' : 'shared', ids: 'all' };
}

/** The pictures to take for a list of changed paths, and why (an empty list: no difference known, the whole set). */
export interface PictureChoice {
  readonly ids: readonly string[];
  readonly all: boolean;
  readonly reason: string;
}

export function picturesForPaths(paths: readonly string[], list: readonly PictureEntry[] = PICTURES): PictureChoice {
  const changed = paths.map((p) => p.trim()).filter((p) => p !== '');
  if (changed.length === 0) return { ids: list.map((p) => p.id), all: true, reason: 'no changed paths given: the whole set' };
  const ids = new Set<string>();
  const areas = new Map<string, number>();
  for (const path of changed) {
    const a = pathArea(path, list);
    if (a.ids === 'all') return { ids: list.map((p) => p.id), all: true, reason: `${path} is ${a.area === 'shared' ? "the renderer's shared code" : a.area}: the whole set` };
    areas.set(a.area, (areas.get(a.area) ?? 0) + 1);
    for (const id of a.ids) ids.add(id);
  }
  const chosen = list.filter((p) => ids.has(p.id)).map((p) => p.id);
  const by = [...areas].map(([a, n]) => `${a} (${n} ${n === 1 ? 'path' : 'paths'})`).join(', ');
  return { ids: chosen, all: false, reason: `${changed.length} changed paths, by area: ${by}: ${chosen.length} of ${list.length} pictures` };
}
