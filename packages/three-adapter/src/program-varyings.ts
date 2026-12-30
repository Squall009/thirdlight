/**
 * What a program hands from its vertices to its pixels, in no more values than the graphics card takes.
 *
 * A card takes a limited number of such values, each counted whole however small it is: 16 on every card, about twice
 * that on a desktop's; what the pixels ask of the card itself (which side of a face they are on) takes the place of one.
 * A material with all its layers, seen from both sides, on copies with a colour and a fade of their own hands on more
 * than 16, and a program with more than the card takes is refused: what wears it is not drawn. So the device is asked
 * for as many as its card has (page-gpu.ts), and where a program still hands on more, those of up to three numbers
 * travel together, as many as four numbers hold. The numbers the pixels get are the same ones.
 */

/** Every device takes this many. */
export const VARYINGS_ANYWHERE = 16;

/** One value handed on, as three writes it: how it is spread over a face, its name, what it is. */
interface Varying {
  readonly spread: string;
  readonly name: string;
  readonly type: string;
}

/** Values that travel in one of four numbers. */
interface Packed {
  readonly spread: string;
  readonly scalar: string;
  room: number;
  readonly values: Varying[];
}

const HANDED_ON = /^@location\(\s*\d+\s*\)\s*(@interpolate\([^)]*\))?\s*(\w+)\s*:\s*(.+)$/;
const NUMBERS = /^(?:(f32|i32|u32)|vec([234])<(f32|i32|u32)>)$/;
const COMPONENTS = 'xyzw';

/** The struct a vertex program returns, and the pixel program's head. */
const RETURNED = /(struct VaryingsStruct \{)([^}]*)(\})/;
const TAKEN = /(@fragment\s+fn main\( ?)([\s\S]*?)( ?\) -> \w[^{]*\{)/;

/** The lines of a list (one of them may hold commas of its own, in brackets). */
const entriesOf = (list: string): string[] => list.split(/,\s*\n/).map((s) => s.trim()).filter((s) => s !== '');

function read(entry: string): Varying | null {
  const m = HANDED_ON.exec(entry);
  return m === null ? null : { spread: m[1] ?? '', name: m[2]!, type: m[3]!.trim() };
}

/** How many numbers a value of `type` is, and of what kind (null: none that can be taken apart). */
function numbersOf(type: string): { readonly scalar: string; readonly n: number } | null {
  const m = NUMBERS.exec(type);
  return m === null ? null : m[1] !== undefined ? { scalar: m[1], n: 1 } : { scalar: m[3]!, n: Number(m[2]) };
}

/** `values` put together by four numbers, the larger ones first; those that found no company stay by themselves. */
function pack(values: readonly Varying[]): Packed[] {
  const packs: Packed[] = [];
  const alone: Packed[] = [];
  const sized = values.map((v) => ({ v, is: numbersOf(v.type) }));
  for (const { v, is } of sized) if (is === null || is.n > 3) alone.push({ spread: v.spread, scalar: '', room: 0, values: [v] });
  for (let n = 3; n >= 1; n -= 1) {
    for (const { v, is } of sized) {
      if (is?.n !== n) continue;
      const with_ = packs.find((p) => p.room >= n && p.scalar === is.scalar && p.spread === v.spread);
      if (with_ === undefined) packs.push({ spread: v.spread, scalar: is.scalar, room: 4 - n, values: [v] });
      else {
        with_.values.push(v);
        with_.room -= n;
      }
    }
  }
  return [...alone, ...packs];
}

/**
 * The two programs `vertex` and `fragment` (WGSL as three writes it) with no more than `most` values handed on (null:
 * they have no more, or it cannot be done). What the fragment program asks of the card itself counts among them.
 */
export function fitVaryings(vertex: string, fragment: string, most: number): { readonly vertex: string; readonly fragment: string } | null {
  const returned = RETURNED.exec(vertex);
  const taken = TAKEN.exec(fragment);
  if (returned === null || taken === null) return null;
  const given = entriesOf(returned[2]!);
  const asked = entriesOf(taken[2]!);
  const values = given.map(read).filter((v) => v !== null);
  const own = asked.filter((s) => s.startsWith('@builtin(') && !/^@builtin\(\s*position\s*\)/.test(s)).length;
  if (values.length + own <= most) return null;
  const packs = pack(values);
  if (packs.length + own > most) return null;

  const handed: string[] = [];
  const loose: string[] = [];
  const together: string[] = [];
  const apart: string[] = [];
  packs.forEach(({ spread, scalar, room, values: of }, at) => {
    const place = `@location( ${at} )${spread === '' ? '' : ` ${spread}`}`;
    if (of.length === 1) {
      handed.push(`${place} ${of[0]!.name} : ${of[0]!.type}`);
      return;
    }
    const name = `tlPacked${at}`;
    handed.push(`${place} ${name} : vec4<${scalar}>`);
    const parts = of.map((v) => `tlLoose.${v.name}`);
    for (let i = 0; i < room; i += 1) parts.push(`${scalar}( 0 )`);
    together.push(`varyings.${name} = vec4<${scalar}>( ${parts.join(', ')} );`);
    let from = 0;
    for (const v of of) {
      const { n } = numbersOf(v.type)!;
      loose.push(`${v.name} : ${v.type}`);
      apart.push(`let ${v.name} = ${name}.${COMPONENTS.slice(from, from + n)};`);
      from += n;
    }
  });
  const isLoose = new Set(packs.flatMap((p) => (p.values.length > 1 ? p.values.map((v) => v.name) : [])));
  const rest = (list: readonly string[]): string[] => list.filter((s) => read(s) === null);
  const struct = `$1\n\t${[...handed, ...rest(given)].join(',\n\t')}\n$3;\nstruct LooseVaryings {\n\t${loose.join(',\n\t')}\n};\nvar<private> tlLoose : LooseVaryings`;
  return {
    vertex: vertex
      .replace(/\bvaryings\.(\w+)/g, (whole, name: string) => (isLoose.has(name) ? `tlLoose.${name}` : whole))
      .replace(RETURNED, struct)
      .replace(/\breturn varyings;/, `${together.join('\n\t')}\n\n\treturn varyings;`),
    fragment: fragment.replace(TAKEN, (_, head: string, _list, tail: string) => `${head}${[...handed, ...rest(asked)].join(',\n\t')}${tail}\n\n\t${apart.join('\n\t')}\n`),
  };
}

/** What this reads and replaces of three's node builder. */
interface FittingBuilder {
  vertexShader: string | null;
  fragmentShader: string | null;
  buildCode(): void;
}

interface FittingBackend {
  readonly isWebGPUBackend?: boolean;
  readonly device?: { readonly limits?: { readonly maxInterStageShaderVariables?: number } } | null;
  createNodeBuilder?(...a: unknown[]): FittingBuilder;
}

const fitting = new WeakSet<object>();

/** Every program `renderer` builds from now on hands on no more values than its device takes (once per renderer; WebGL 2 packs them itself). Returns whether it was installed. */
export function installFittingVaryings(renderer: unknown): boolean {
  const backend = (renderer as { readonly backend?: FittingBackend | null } | null)?.backend;
  const create = backend?.createNodeBuilder;
  if (backend?.isWebGPUBackend !== true || typeof create !== 'function' || fitting.has(backend)) return false;
  fitting.add(backend);
  backend.createNodeBuilder = function createNodeBuilderFitting(this: FittingBackend, ...a) {
    const made = create.apply(this, a);
    const { buildCode } = made;
    made.buildCode = function buildCodeFitting(this: FittingBuilder) {
      buildCode.call(this);
      const { vertexShader, fragmentShader } = this;
      if (vertexShader === null || fragmentShader === null) return;
      const fit = fitVaryings(vertexShader, fragmentShader, backend.device?.limits?.maxInterStageShaderVariables ?? VARYINGS_ANYWHERE);
      if (fit === null) return;
      this.vertexShader = fit.vertex;
      this.fragmentShader = fit.fragment;
    };
    return made;
  };
  return true;
}
