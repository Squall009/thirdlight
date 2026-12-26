/**
 * What graphics memory a page holds and who made it, kept at the graphics API: every buffer and texture of its WebGPU
 * devices from its making to its `destroy`, held weakly, with its size and the calls that made it.
 *
 * Two sums come out of it. `held` is what the page still reaches. `dropped` is what the collector took without a
 * `destroy`: that memory came back only when the browser happened to clean up, and the browser hurries for its own
 * heap's sake, not for the graphics card's. A game should drop nothing.
 *
 * `installGpuLedger` is for `addInitScript`; both functions run in the page and close over nothing.
 */

/** What one place in the code made: how many buffers or textures, and their bytes (a texture's by its format, a third more with mip levels). */
export interface LedgerRow {
  readonly made: string;
  readonly n: number;
  readonly bytes: number;
}
export interface GpuLedger {
  readonly held: LedgerRow[];
  /** Since the page started. */
  readonly dropped: LedgerRow[];
}

interface LedgerState {
  rows: Set<{ ref: WeakRef<object>; bytes: number; made: number }>;
  makers: string[];
  dropped: Map<number, { n: number; bytes: number }>;
}

export function installGpuLedger(): void {
  const page = globalThis as unknown as { __tlGpuLedger?: LedgerState } & Record<string, { prototype: Record<string, (...a: unknown[]) => unknown> } | undefined>;
  if (page.__tlGpuLedger !== undefined) return;
  const state: LedgerState = { rows: new Set(), makers: [], dropped: new Map() };
  page.__tlGpuLedger = state;
  const makerOf = new Map<string, number>();
  const rowOf = new WeakMap<object, { ref: WeakRef<object>; bytes: number; made: number }>();
  Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 20);
  /** What made it: its label and the calls behind it, nearest first (each text kept once: a game makes thousands). */
  const maker = (kind: string, label: unknown): number => {
    const calls = (new Error().stack ?? '').split('\n').slice(3, 15).map((l) => l.trim().replace(/^at /, '').replace(/\(?\w+:\/\/[^)]*\/([^/)]+:\d+:\d+)\)?$/, '$1'));
    const text = `${kind}${typeof label === 'string' && label !== '' ? ` "${label}"` : ''}: ${calls.join(' < ')}`;
    let id = makerOf.get(text);
    if (id === undefined) {
      id = state.makers.push(text) - 1;
      makerOf.set(text, id);
    }
    return id;
  };
  const bitsATexel = (format: string): number => {
    if (/^(bc1|bc4|etc2-rgb8|eac-r11)/.test(format)) return 4;
    if (/^(bc|etc2|eac|astc)/.test(format)) return 8;
    // Packed colours, and depth in 24 bits, take 32 whatever their name counts.
    if (/^(rgb10|rg11|rgb9|depth24)/.test(format)) return 32;
    return Number(/\d+/.exec(format)?.[0] ?? 32) * (/^(rgba|bgra)/.test(format) ? 4 : /^rg/.test(format) ? 2 : 1);
  };
  const watch = (make: string, kind: string, bytesOf: (d: Record<string, unknown>) => number): void => {
    const proto = page['GPUDevice']?.prototype;
    const orig = proto?.[make];
    if (proto === undefined || orig === undefined) return;
    proto[make] = function (this: unknown, ...a: unknown[]) {
      const made = orig.apply(this, a) as object;
      const d = (a[0] ?? {}) as Record<string, unknown>;
      const row = { ref: new WeakRef(made), bytes: bytesOf(d), made: maker(kind, d['label']) };
      state.rows.add(row);
      rowOf.set(made, row);
      return made;
    };
  };
  watch('createBuffer', 'buffer', (d) => Number(d['size'] ?? 0));
  watch('createTexture', 'texture', (d) => {
    const s = d['size'] as readonly number[] | { width?: number; height?: number; depthOrArrayLayers?: number };
    const [w, h, n] = Array.isArray(s) ? [s[0], s[1], s[2]] : [(s as { width?: number }).width, (s as { height?: number }).height, (s as { depthOrArrayLayers?: number }).depthOrArrayLayers];
    const texels = Number(w ?? 1) * Number(h ?? 1) * Number(n ?? 1) * Number(d['sampleCount'] ?? 1);
    return Math.round((texels * bitsATexel(String(d['format'] ?? ''))) / 8 * (Number(d['mipLevelCount'] ?? 1) > 1 ? 4 / 3 : 1));
  });
  for (const name of ['GPUBuffer', 'GPUTexture']) {
    const proto = page[name]?.prototype;
    const orig = proto?.['destroy'];
    if (proto === undefined || orig === undefined) continue;
    proto['destroy'] = function (this: object, ...a: unknown[]) {
      const row = rowOf.get(this);
      if (row !== undefined) state.rows.delete(row);
      return orig.apply(this, a);
    };
  }
}

/** The ledger as it stands (after a collection: what is unreachable but not yet collected still counts as held). */
export function readGpuLedger(): GpuLedger {
  const state = (globalThis as unknown as { __tlGpuLedger?: LedgerState }).__tlGpuLedger;
  if (state === undefined) return { held: [], dropped: [] };
  const held = new Map<number, { n: number; bytes: number }>();
  for (const row of state.rows) {
    const gone = row.ref.deref() === undefined;
    const sums = gone ? state.dropped : held;
    if (gone) state.rows.delete(row);
    const sum = sums.get(row.made) ?? { n: 0, bytes: 0 };
    sum.n += 1;
    sum.bytes += row.bytes;
    sums.set(row.made, sum);
  }
  const rows = (sums: Map<number, { n: number; bytes: number }>): LedgerRow[] => [...sums].map(([made, s]) => ({ made: state.makers[made]!, ...s }));
  return { held: rows(held), dropped: rows(state.dropped) };
}

/** What `now` has more than `before`, the most bytes first. */
export function ledgerGrowth(before: readonly LedgerRow[], now: readonly LedgerRow[]): LedgerRow[] {
  const was = new Map(before.map((r) => [r.made, r]));
  return now
    .map((r) => ({ made: r.made, n: r.n - (was.get(r.made)?.n ?? 0), bytes: r.bytes - (was.get(r.made)?.bytes ?? 0) }))
    .filter((r) => r.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes);
}
