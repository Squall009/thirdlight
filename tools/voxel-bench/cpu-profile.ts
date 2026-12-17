/**
 * The page's own CPU split by what ran, from the browser's sampling profiler (CDP `Profiler`): the play-start bench
 * records a window of the game page (a settled view, a flight) and reads where its main thread went, by the functions
 * on each sample's stack. The page's scripts are bundled unminified, each module after a `// packages/...` (or
 * `// node_modules/...`) line, so a sample's line in the bundle names its source file; a function is `file name`.
 *
 * Two reads: the time a frame in named functions with everything they called (`inclusive`: the per-set cull, the copy
 * table's list and writes, three's draws), and, for the frames over a bound, each frame's time split into exclusive
 * categories (`HITCH_CATEGORIES`: what arrived or was built in that frame) by the first category any frame of the
 * sample's stack belongs to, in the categories' order. Bench data only: nothing in the engine is counted for it.
 */

/** The protocol's profile (`Profiler.stop`), as far as it is read. */
export interface CpuProfile {
  readonly nodes: ReadonlyArray<{ readonly id: number; readonly callFrame: { readonly functionName: string; readonly url: string; readonly lineNumber: number }; readonly children?: readonly number[] }>;
  /** µs on the profiler's clock. */
  readonly startTime: number;
  readonly endTime: number;
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}

/** One sample: when (µs, the profiler's clock), how long it stands for (µs), its stack root first (`file name`). */
export interface CpuSample {
  readonly t: number;
  readonly dt: number;
  readonly stack: readonly string[];
}

/** Where a bundle's modules and classes are: module starts and class spans, by 0-based line, in order. */
export interface BundleIndex {
  readonly modules: ReadonlyArray<readonly [line: number, file: string]>;
  readonly classes: ReadonlyArray<readonly [from: number, to: number, name: string]>;
}

/**
 * A bundle's index: each `// packages/…` or `// node_modules/…` comment line starts a module (`packages/<p>/src/` and
 * `node_modules/` left off the name), and each `var Name = class` (or `class Name`) runs to the next line closing it
 * at the same indent.
 */
export function bundleIndex(text: string): BundleIndex {
  const modules: Array<readonly [number, string]> = [];
  const classes: Array<readonly [number, number, string]> = [];
  const lines = text.split('\n');
  let open: { indent: string; from: number; name: string } | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (open !== null) {
      if (line.startsWith(open.indent) && /^\s*};?\s*$/.test(line) && line.length - line.trimStart().length === open.indent.length) {
        classes.push([open.from, i, open.name]);
        open = null;
      }
      continue;
    }
    const m = /^\s*\/\/ ((?:packages|node_modules)\/\S+\.(?:ts|js|mjs))\s*$/.exec(line);
    if (m !== null) {
      modules.push([i, m[1]!.replace(/^node_modules\//, '').replace(/^packages\/([^/]+)\/src\//, '$1/')]);
      continue;
    }
    const c = /^(\s*)(?:(?:var|let|const) (\w+) = class\b|class (\w+)\b).*{\s*$/.exec(line);
    if (c !== null) open = { indent: c[1]!, from: i, name: (c[2] ?? c[3])! };
  }
  return { modules, classes };
}

/** The last entry at or before `line` of a list sorted by its first number (-1: none). */
function lastAt<T extends readonly [number, ...unknown[]]>(list: readonly T[], line: number): number {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]![0] <= line) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** A 0-based bundle line's place: its module ('?' before the first) and its class, if inside one. */
export function placeAt(index: BundleIndex, line: number): { file: string; cls: string | null } {
  const m = lastAt(index.modules, line);
  const c = lastAt(index.classes, line);
  const cls = c >= 0 && index.classes[c]![1] >= line ? index.classes[c]![2] : null;
  return { file: m >= 0 ? index.modules[m]![1] : '?', cls };
}

/**
 * The profile's samples with their stacks (`file name`, root first). `indexOf(url)`: the index of a bundle
 * the page loaded (null: the url's file name stands for the file); a method is `Class.name`. The profiler's own pseudo frames ("(idle)",
 * "(program)", "(garbage collector)") are their names.
 */
export function cpuSamples(p: CpuProfile, indexOf: (url: string) => BundleIndex | null): CpuSample[] {
  const parent = new Map<number, number>();
  const byId = new Map(p.nodes.map((n) => [n.id, n] as const));
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const stacks = new Map<number, string[]>();
  const keyOf = (id: number): string => {
    const f = byId.get(id)!.callFrame;
    if (f.url === '') return f.functionName === '' ? '(anonymous)' : f.functionName.startsWith('(') ? f.functionName : `? ${f.functionName}`;
    const index = indexOf(f.url);
    const name = f.functionName === '' ? '(anonymous)' : f.functionName;
    if (index === null) return `${f.url.split('/').pop() ?? f.url} ${name}`;
    const at = placeAt(index, f.lineNumber);
    return `${at.file} ${at.cls !== null && at.cls !== name ? `${at.cls}.${name}` : name}`;
  };
  const stackOf = (id: number): string[] => {
    const known = stacks.get(id);
    if (known !== undefined) return known;
    const up = parent.get(id);
    const key = keyOf(id);
    // The root's own frame ("(root)") is left out.
    const s = up === undefined ? [] : [...stackOf(up), key];
    stacks.set(id, s);
    return s;
  };
  const out: CpuSample[] = [];
  let t = p.startTime;
  for (let i = 0; i < p.samples.length; i += 1) {
    t += p.timeDeltas[i] ?? 0;
    const next = p.timeDeltas[i + 1];
    const dt = next !== undefined ? next : i > 0 ? (p.timeDeltas[i] ?? 0) : 0;
    out.push({ t, dt, stack: stackOf(p.samples[i]!) });
  }
  return out;
}

/** The first sample whose stack holds `functionName` (the clock mark a page ran), its time (µs), or null. */
export function markTime(samples: readonly CpuSample[], functionName: string): number | null {
  for (const s of samples) if (s.stack.some((k) => k.endsWith(` ${functionName}`) || k === functionName)) return s.t;
  return null;
}

/**
 * Each named function's time with what it called (ms), summed over `samples` between `from` and `to` (µs), keyed by
 * `file name`; a function on a stack twice counts once. `match`: which keys to keep (all when absent).
 */
export function inclusiveMs(samples: readonly CpuSample[], from: number, to: number, match?: (key: string) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of samples) {
    if (s.t < from || s.t > to) continue;
    const seen = new Set<string>();
    for (const k of s.stack) {
      if (seen.has(k) || (match !== undefined && !match(k))) continue;
      seen.add(k);
      out.set(k, (out.get(k) ?? 0) + s.dt / 1000);
    }
  }
  return out;
}

/** Self time (ms) by the stack's last frame between `from` and `to` (µs), the costliest first. */
export function selfMs(samples: readonly CpuSample[], from: number, to: number, top = 30): Array<readonly [string, number]> {
  const by = new Map<string, number>();
  for (const s of samples) {
    if (s.t < from || s.t > to) continue;
    const k = s.stack[s.stack.length - 1] ?? '(root)';
    by.set(k, (by.get(k) ?? 0) + s.dt / 1000);
  }
  return [...by].sort((a, b) => b[1] - a[1]).slice(0, top);
}

/**
 * What a frame over the bound spent its time on: each sample goes to the first category (in this order) whose test
 * its stack passes (`file Class.name` frames, root first; three is one bundled file, so its frames are told apart by
 * class). The copy table's selection built again is tested before the pipeline builds it holds; a draw's first
 * bindings (once a render object) before the draws' steady work that holds them.
 */
const has = (re: RegExp) => (stack: readonly string[]): boolean => stack.some((k) => re.test(k));
const W = '^three/build/three\\.webgpu\\.js ';
const copyRun = has(/^three-adapter\/copy-rows\.ts (CopyRowsTable\.)?run$/);
const kernelBuild = has(new RegExp(`${W}((WGSL)?NodeBuilder\\.\\S+|Pipelines\\._get\\w+|Bindings\\._createBindings)$`));
export const HITCH_CATEGORIES: ReadonlyArray<readonly [name: string, test: (stack: readonly string[]) => boolean]> = [
  ['pool or selection growth, kernels built again', (st) => has(/^three-adapter\/occlusion-instances\.ts (InstanceOcclusion\.)?(grow|makePools|makeTable|makeArgs)$/)(st) || has(/^three-adapter\/copy-rows\.ts (CopyRowsTable\.)?(dropKernels|make|ensureCounters|regrown)$/)(st) || (copyRun(st) && kernelBuild(st))],
  ['render and compute pipeline builds', has(new RegExp(`${W}((WGSL)?NodeBuilder\\.\\S+|WebGPUPipelineUtils\\.\\S+|WebGPUBackend\\.(createRenderPipeline|createComputePipeline|createProgram|createNodeBuilder)|Pipelines\\.(_getRenderPipeline|_getComputePipeline|_getProgrammableStage)|\\S+\\.compileAsync)$`))],
  ['texture uploads', (st) => has(new RegExp(`${W}(WebGPUTextureUtils\\.\\S+|Textures\\.updateTexture|WebGPUBackend\\.(createTexture|updateTexture|generateMipmaps))$`))(st) || has(/ (writeTexture|copyExternalImageToTexture)$/)(st)],
  ['first render objects of new draws', has(new RegExp(`${W}(RenderObjects\\.createRenderObject|RenderObject|Geometries\\.initGeometry|Bindings\\._init|Bindings\\._createBindings)$`))],
  ['attach a set', has(/^three-adapter\/(models\.ts (attachInstanceSet|attachForAsset|replaceInstanceSet)|copies-gpu\.ts (buildGpuCopySet|GpuCopySet)|copies-prepare\.ts \S+)$/)],
  ['asset read, parse and prepare', has(/^(three\/examples\/jsm\/(loaders\/GLTFLoader|libs\/meshopt_decoder\.module|utils\/SkeletonUtils)\.js |three-adapter\/(gltf-loader|visual|model-store|visual-resources)\.ts )/)],
  ['sets let go', (st) => has(/^three-adapter\/models\.ts (disposeInstanceSet|releaseSet|letGo\S*)$/)(st) || has(/^three-adapter\/instance-set-residency\.ts \S*(release|letGo)\S*$/i)(st)],
  ["three's draws (every frame's)", has(new RegExp(`${W}Renderer\\.(_renderScene|_renderObjectDirect|render|compute)$`))],
  ['garbage collector', (st) => st[0] === '(garbage collector)'],
  ['native, outside script', (st) => st[0] === '(program)'],
  ['idle', (st) => st[0] === '(idle)'],
];

/** Time (ms) a window spent in each hitch category, and what is left ("other page work"). */
export function hitchSplit(samples: readonly CpuSample[], from: number, to: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of samples) {
    if (s.t < from || s.t > to) continue;
    const cat = HITCH_CATEGORIES.find(([, test]) => test(s.stack))?.[0] ?? 'other page work';
    out[cat] = (out[cat] ?? 0) + s.dt / 1000;
  }
  for (const k of Object.keys(out)) out[k] = Math.round(out[k]! * 100) / 100;
  return out;
}
