/**
 * Which pictures of the set a change needs (`tools/gate.sh phase`: the paths changed since the merge base with
 * main). One table from path patterns to areas, and a pure function from a list of changed paths to the ids to take.
 *
 * The table lists what is safe to skip and what belongs to one area (by folder or exact path); every other path is the
 * renderer's shared code and takes the whole set. Listing the shared files instead would miss every new file, so a file nobody listed can
 * never skip a picture: a wrong guess costs minutes of pictures, never a missed one. Every path under `packages/`
 * that no area names, the lockfile and the picture code itself are shared that way. A picture not taken is
 * `not taken: untouched` in the pack (picture-pack.ts): the read and the review page show it as the previous pack's.
 */
import { PICTURES, type PictureEntry } from './picture-list';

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

/** Exact paths under `packages/` (written without the prefix). */
const exact = (...paths: string[]) => {
  const set = new Set(paths.map((p) => `packages/${p}`));
  return (path: string): boolean => set.has(path);
};

/**
 * Files inside an area's folder that the renderer's shared code reads: the effects' curves and noise are compiled into
 * every material that takes the effects' shader helpers.
 */
const SHARED_IN_FOLDER = exact('effects/src/curves.ts', 'effects/src/noise.ts');

/**
 * The areas: a package path an area owns takes that area's pictures (and no other). An area owns a folder or an exact
 * list of files, never a word in a name: a file the shared material, shader, surface or stream code reads (height fog
 * on every material, the voxel ground's cover tint, the far mesh's gas and liquid, the light volume's layout) draws
 * in every picture, so it is not listed and takes the whole set. The lists hold the files nothing outside their area
 * draws through: the area's own commands, edits, editor parts, data writes and its draw code reached only from them.
 */
export const PICTURE_AREAS: readonly { readonly area: string; readonly file: (path: string) => boolean; readonly takes: (p: PictureEntry) => boolean }[] = [
  {
    area: 'fog',
    file: exact(
      'editor/src/session/fog-body-box.ts', 'editor/src/ui/fog/FogBodyFields.tsx', 'editor/src/ui/shell/useFogBodyTools.ts',
      'editor/src/viewport/fog-body-outline.ts', 'three-adapter/src/fog-march-fixture.ts', 'three-adapter/src/fog-presence-reference.ts',
      'workspace/src/fog-commands.ts', 'workspace/src/voxel-far-gas-build.ts', 'workspace/src/voxel-fog.ts',
    ),
    takes: (p) => startsWith('fog-')(p) || cameraOrScreen(p) === 'world-fill',
  },
  {
    area: 'fluids',
    file: exact(
      'editor/src/session/fluid-edits.ts', 'editor/src/session/world-water.ts', 'editor/src/ui/material/FluidCard.tsx',
      'editor/src/ui/shell/useWaterTools.ts', 'editor/src/ui/water/WaterBodyFields.tsx', 'editor/src/ui/water/WorldWaterFields.tsx',
      'editor/src/viewport/water-leaks.ts', 'project-model/src/fluid-presets.ts', 'three-adapter/src/fluid-ripples-reference.ts',
      'workspace/src/voxel-far-liquid-build.ts', 'workspace/src/voxel-sea.ts', 'workspace/src/voxel-water-table.ts', 'workspace/src/voxel-water.ts',
    ),
    takes: startsWith('water', 'lava-', 'sea-', 'wading', 'fluid-', 'flow-'),
  },
  {
    area: 'plants and cover',
    file: exact(
      'backend/src/dressing-model-problems.ts', 'commands/src/dressing-ops.ts', 'editor/src/session/dressing-edits.ts',
      'editor/src/ui/material/DressingCard.tsx', 'editor/src/viewport/scene-plants.ts', 'editor/src/viewport/voxel-plants-gesture.ts',
      'game-host/src/voxel-plants-page.ts', 'project-model/src/large-plants.ts', 'three-adapter/src/cover-models.ts',
      'three-adapter/src/cover-view.ts', 'three-adapter/src/voxel-plants-draw.ts', 'voxel/src/plant-tiles.ts',
      'workspace/src/dressing-models.ts', 'workspace/src/dressing-pieces.ts', 'workspace/src/plant-commands.ts',
      'workspace/src/plant-follow-ups.ts', 'workspace/src/plant-materials.ts', 'workspace/src/voxel-plant-ops.ts', 'workspace/src/voxel-plants.ts',
    ),
    takes: startsWith('cover-', 'forest-', 'cards-', 'static-props', 'dressing-', 'large-plants', 'impostor-'),
  },
  {
    area: 'see-through',
    file: exact('backend/src/occluder-problems.ts', 'editor/src/viewport/see-through-preview.ts'),
    takes: (p) => (p.kind === 'world' && p.run === 'seeThrough') || startsWith('see-through-', 'cutaway')(p),
  },
  {
    // The volume's own files: it draws only where a quality level turns it on (the volume runs). Its layout, colours
    // and read are lent to the fog, the far glow and the material pool, so they are shared.
    area: 'the light volume',
    file: exact(
      ...['changes', 'emitters', 'eye-round', 'filter', 'follow', 'following', 'lamps', 'lanes', 'liquid', 'looks', 'pacing', 'reference', 'refine', 'room-fixture', 'settings', 'start', 'sun-wgsl', 'sun', 'terms', 'wgsl'].map((n) => `three-adapter/src/voxel-light-volume-${n}.ts`),
      'three-adapter/src/voxel-light-volume.ts',
    ),
    takes: (p) => (p.kind === 'world' && (p.run === 'dayVolume' || p.run === 'lampsVolume')) || cameraOrScreen(p) === 'play-profiler-volume',
  },
  {
    area: 'effects',
    file: (path) => (path.startsWith('packages/effects/') && !SHARED_IN_FOLDER(path)) || exact(
      'commands/src/effect-ops.ts', 'editor/src/session/effect-edit.ts', 'editor/src/ui/effect/EffectDocument.tsx',
      'editor/src/ui/preview/EffectPreview.tsx', 'editor/src/viewport/effect-preview.ts', 'editor/src/viewport/preview-effect.ts',
      'three-adapter/src/adapter-effects.ts', 'three-adapter/src/effects-draw.ts', 'three-adapter/src/effects-gpu-batch.ts',
      'three-adapter/src/effects-gpu.ts', 'three-adapter/src/effects-player.ts', 'three-adapter/src/effects-start-budget.ts',
      'three-adapter/src/effects-timeline.ts',
    )(path),
    takes: startsWith('fires-'),
  },
  {
    area: 'material sets',
    file: exact('editor/src/session/texture-sets.ts'),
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
