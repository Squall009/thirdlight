/**
 * A program's text hangs on what it draws, not on what a start made first.
 *
 * The browser keeps what a program was compiled to for the game's next start, under the program's text. One worded
 * otherwise is compiled anew, and compiling is most of what a large scene waits for before its first picture. Three
 * words nearly every program by what was made first, in two places:
 *
 * - The members of the uniform block that programs share are sorted by when their nodes were made, so all of them
 *   change places when, say, a texture arrives before a model that was first the last time. Here they stand in the
 *   order the program came to them. Two programs share a block when they list the same in the same order, which
 *   those that list the same nearly always do (a town of 286 programs has 49 blocks so, 45 sorted).
 * - A function shared by programs is asked for early by the first program ever to use it, which builds it, and where
 *   it is called by every later one: the first lists it further up. Here they are listed sorted. WGSL takes a function
 *   declared after its use; WebGL 2's GLSL does not, and keeps three's order.
 *
 * And a list of matrices is worded as long as the buffer that holds it, not as what is in use of it: figures whose
 * bones are held in buffers of one size (character-skeleton.ts) are drawn by one program, however many bones each has.
 */

interface ListedUniforms {
  readonly uniforms: unknown[];
}

/** What this reads and replaces of three's node builder. */
interface TextBuilder {
  /** The blocks of uniforms by their group's name. */
  readonly uniformGroups?: Readonly<Record<string, ListedUniforms>>;
  /** The functions by the stage that lists them. */
  readonly codes?: Readonly<Record<string, { readonly code: string }[] | undefined>>;
  /** What each stage reads, by its kind. */
  readonly uniforms?: Readonly<Record<string, readonly { readonly type: string; readonly node: { bufferType?: string; bufferCount?: number; value?: unknown } }[] | undefined>>;
  getBindings(): unknown;
  getUniforms(stage: string): string;
  getCodes(stage: string): string;
}

interface TextBackend {
  readonly isWebGPUBackend?: boolean;
  createNodeBuilder?(...a: unknown[]): TextBuilder;
}

/** Numbers in a matrix. */
const MATRIX = 16;

const worded = new WeakSet<object>();

/** Three sorts a shared block's members as an array sorts itself (`Bindings.getSharedBindGroup`): this one stays as it is. */
const AS_LISTED: PropertyDescriptor = {
  value: function asListed<T>(this: T): T {
    return this;
  },
};

const byCode = (a: { readonly code: string }, b: { readonly code: string }): number => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);

/** Word every program `renderer` builds from now on by what it draws alone (once per renderer). Returns whether it was installed. */
export function installProgramText(renderer: unknown): boolean {
  const backend = (renderer as { readonly backend?: TextBackend | null } | null)?.backend;
  const create = backend?.createNodeBuilder;
  if (backend === undefined || backend === null || typeof create !== 'function' || worded.has(backend)) return false;
  worded.add(backend);
  const anyOrder = backend.isWebGPUBackend === true;
  backend.createNodeBuilder = function createNodeBuilderWorded(this: TextBackend, ...a) {
    const made = create.apply(this, a);
    const { getBindings, getCodes } = made;
    made.getBindings = function getBindingsAsListed(this: TextBuilder) {
      for (const group of Object.values(this.uniformGroups ?? {})) if (!Object.hasOwn(group.uniforms, 'sort')) Object.defineProperty(group.uniforms, 'sort', AS_LISTED);
      return getBindings.call(this);
    };
    if (anyOrder) {
      const { getUniforms } = made;
      made.getUniforms = function getUniformsAsHeld(this: TextBuilder, stage) {
        for (const { type, node } of this.uniforms?.[stage] ?? []) {
          if (type === 'buffer' && node.bufferType === 'mat4' && node.value instanceof Float32Array) node.bufferCount = node.value.length / MATRIX;
        }
        return getUniforms.call(this, stage);
      };
      made.getCodes = function getCodesSorted(this: TextBuilder, stage) {
        this.codes?.[stage]?.sort(byCode);
        return getCodes.call(this, stage);
      };
    }
    return made;
  };
  return true;
}
