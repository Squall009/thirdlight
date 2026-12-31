/**
 * A call of a named function of the program being built, for shader code a
 * program runs at many places: written out at each of them it can be most of
 * the program's text, which three then has to write and the browser to parse
 * and compile (the light volume's read at 32 cells, the turbulence's noise at
 * three points an octave).
 *
 * The function is made once for each program and stage. Its code names the
 * textures and buffers as its own program does, so three's own functions with
 * a layout, whose text is kept past a build, will not do. Made anew by every
 * program it can be most of what building one costs (the light volume's read
 * is in every lit material). So one with an `owner` is kept with what it named:
 * the next program names the same in the same order (`Kept`) and takes the text
 * with its own names in it, the text a build of its own would have written.
 */
import { Fn } from 'three/tsl';
import * as THREE from 'three/webgpu';

/** Shader nodes: their types follow the caller's, which the checker cannot see. */
type N = any;

export class ProgramFunctionNode extends (THREE.Node as unknown as new (type: string) => { [k: string]: unknown }) {
  static get type(): string {
    return 'ProgramFunctionNode';
  }

  /** `name` stands for the body: two calls of one name in a program run the first one's. */
  constructor(
    private readonly returns: string,
    private readonly name: string,
    private readonly inputs: Readonly<Record<string, readonly [type: string, value: N]>>,
    private readonly body: (args: Record<string, N>) => N,
    /** All that the body depends on beside its arguments, the renderer and the name (null: more than that, each program makes its own). */
    private readonly owner: object | null = null,
  ) {
    super(returns);
  }

  setup(builder: N): N {
    let made = programFunctions.get(builder);
    if (made === undefined) programFunctions.set(builder, (made = new Map()));
    const key = `${builder.shaderStage}|${this.name}`;
    let fn = made.get(key);
    const names = Object.keys(this.inputs);
    if (fn === undefined) {
      fn = (Fn as N)(([...args]: N[]) => this.body(Object.fromEntries(names.map((k, i) => [k, args[i]])))).setLayout({ name: this.name, type: this.returns, inputs: names.map((k) => ({ name: k, type: this.inputs[k]![0] })) });
      made.set(key, fn);
      if (this.owner !== null) keepsOf(builder)?.owners.set(fn.shaderNode, this.owner);
    }
    return fn(...names.map((k) => this.inputs[k]![1]));
  }
}

const programFunctions = new WeakMap<object, Map<string, N>>();

/** A uniform, texture or buffer a function names: the node it was named by (one with a name of its own is not asked for again). */
interface Named {
  readonly node: N;
  /** What it is called in the kept text. */
  readonly was: string;
}

/**
 * A function's text as one program wrote it, and what that program was asked for meanwhile, in order: names, other
 * functions, nodes it has to update, and a function's text put into its own (`written`: the first call puts it there).
 */
interface Kept {
  readonly code: string;
  readonly steps: readonly (Named | { readonly fn: Kept } | { readonly updated: N } | { readonly written: Kept | N })[];
  /** What its text calls, in order: other kept functions, and three's own, which are every program's. */
  readonly includes: readonly (Kept | N)[];
}

/** One function being written: what it asked for so far (`whole`: nothing that could not be asked for again). */
interface Writing {
  readonly steps: Kept['steps'][number][];
  readonly named: Set<object>;
  whole: boolean;
}

/** What a build knows of its functions. */
interface Keeps {
  readonly owners: WeakMap<object, object>;
}

/** The kept functions, by their owner and then by the renderer's backend, the stage, the name and the inputs' types. */
const keptOf = new WeakMap<object, WeakMap<object, Map<string, Kept>>>();
const keeps = new WeakMap<object, Keeps | null>();

/** What a function asks its program for that is not asked for again: with any of these it is not kept. */
const NOT_KEPT = ['getVaryingFromNode', 'getBuiltin', 'getBufferAttributeFromNode', 'getStructTypeFromNode', 'enableDirective'] as const;

/** The names a program gives by its own count. */
const NUMBERED = /\bnodeUniform\d+/g;
const NUMBERED_NAME = /^nodeUniform\d+$/;

/**
 * Have `builder` keep the functions that have an owner, and take the kept ones (null: a builder without the members
 * this reads, or one whose programs are not WGSL: each program makes its own).
 */
function keepsOf(builder: N): Keeps | null {
  const known = keeps.get(builder);
  if (known !== undefined) return known;
  const backend = builder.renderer?.backend;
  const able = backend?.isWebGPUBackend === true && ['buildFunctionNode', 'getUniformFromNode', 'getCodeFromNode', 'addNode', 'addSequentialNode', 'addInclude'].every((m) => typeof builder[m] === 'function');
  if (!able) {
    keeps.set(builder, null);
    return null;
  }
  const owners = new WeakMap<object, object>();
  /** This program's functions, by three's shader node and by what was kept of them. */
  const nodes = new Map<object, N>();
  const byKept = new Map<Kept, N>();
  const keptAs = new WeakMap<object, Kept>();
  const writing: Writing[] = [];

  const { buildFunctionNode, getUniformFromNode, getCodeFromNode, addNode, addSequentialNode } = builder;
  builder.getUniformFromNode = (node: N, type: string, stage?: string, name: string | null = null): N => {
    const uniform = getUniformFromNode.call(builder, node, type, stage, name);
    const w = writing.at(-1);
    if (w !== undefined && !w.named.has(uniform)) {
      w.named.add(uniform);
      if (typeof node.getSharedNode === 'function' && (stage === undefined || stage === builder.shaderStage) && NUMBERED_NAME.test(uniform.name)) w.steps.push({ node, was: uniform.name });
      else w.whole = false;
    }
    return uniform;
  };
  builder.getCodeFromNode = (node: N, ...rest: unknown[]): N => {
    const w = writing.at(-1);
    if (w !== undefined && !w.named.has(node)) {
      w.named.add(node);
      w.steps.push({ written: keptAs.get(node) ?? node });
    }
    return getCodeFromNode.call(builder, node, ...rest);
  };
  const updated = (node: N): void => {
    if (node.updateType !== 'none' || node.updateBeforeType !== 'none' || node.updateAfterType !== 'none') writing.at(-1)?.steps.push({ updated: node });
  };
  builder.addNode = (node: N): void => {
    if (writing.length > 0 && !builder.nodes.has(node)) updated(node);
    addNode.call(builder, node);
  };
  for (const m of NOT_KEPT) {
    const own = builder[m];
    if (typeof own !== 'function') continue;
    builder[m] = (...args: unknown[]): unknown => {
      const w = writing.at(-1);
      if (w !== undefined) w.whole = false;
      return own.apply(builder, args);
    };
  }

  /** `kept` in this program: asks for what it asked for, and has its text with the names there are here. */
  const again = (kept: Kept): N => {
    let fn = byKept.get(kept);
    if (fn !== undefined) return fn;
    const names = new Map<string, string>();
    const { declarations } = builder;
    const stage = builder.getBuildStage();
    for (const step of kept.steps) {
      if ('fn' in step) again(step.fn);
      else if ('updated' in step) {
        addNode.call(builder, step.updated);
        addSequentialNode.call(builder, step.updated);
      } else if ('written' in step) {
        // (In a function's own set of names, as where it is written: the caller's know nothing of it.)
        builder.declarations = {};
        builder.setBuildStage('generate');
        ('steps' in step.written ? again(step.written as Kept) : step.written).build(builder, 'property');
        builder.setBuildStage(stage);
        builder.declarations = declarations;
      } else {
        const node = step.node.getSharedNode(builder);
        names.set(step.was, builder.getUniformFromNode(node, node.getInputType(builder), builder.shaderStage, null).name);
      }
    }
    fn = new (THREE.FunctionNode as N)(kept.code.replace(NUMBERED, (n) => names.get(n) ?? n), kept.includes.map((i) => ('steps' in i ? again(i as Kept) : i)));
    byKept.set(kept, fn);
    keptAs.set(fn, kept);
    return fn;
  };

  builder.buildFunctionNode = (shaderNode: N): N => {
    const owner = owners.get(shaderNode);
    let fn = nodes.get(shaderNode);
    if (fn === undefined && owner !== undefined) {
      let ofBackend = keptOf.get(owner);
      if (ofBackend === undefined) keptOf.set(owner, (ofBackend = new WeakMap()));
      let ofOwner = ofBackend.get(backend);
      if (ofOwner === undefined) ofBackend.set(backend, (ofOwner = new Map()));
      const { layout } = shaderNode;
      const key = `${builder.shaderStage}|${layout.name}|${layout.inputs.map((i: { type: string }) => i.type).join()}`;
      const kept = ofOwner.get(key);
      if (kept !== undefined) fn = again(kept);
      else {
        const w: Writing = { steps: [], named: new Set(), whole: true };
        writing.push(w);
        try {
          fn = buildFunctionNode.call(builder, shaderNode);
        } finally {
          writing.pop();
        }
        const includes = (fn.includes as N[]).map((i) => keptAs.get(i) ?? i);
        if (w.whole) {
          const made: Kept = { code: fn.code, steps: w.steps, includes };
          ofOwner.set(key, made);
          byKept.set(made, fn);
          keptAs.set(fn, made);
        }
      }
      nodes.set(shaderNode, fn);
    }
    if (fn === undefined) return buildFunctionNode.call(builder, shaderNode);
    // A function that calls this one asks for it again with it, and one that calls what is not kept is not kept.
    const w = writing.at(-1);
    const kept = keptAs.get(fn);
    if (w !== undefined && kept === undefined) w.whole = false;
    else if (w !== undefined && !w.named.has(kept!)) {
      w.named.add(kept!);
      w.steps.push({ fn: kept! });
    }
    return fn;
  };
  const made: Keeps = { owners };
  keeps.set(builder, made);
  return made;
}
