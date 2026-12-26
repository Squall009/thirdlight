/**
 * A call of a named function of the program being built, for shader code a
 * program runs at many places: written out at each of them it can be most of
 * the program's text, which three then has to write and the browser to parse
 * and compile (the light volume's read at 32 cells, the turbulence's noise at
 * three points an octave).
 *
 * The function is made once for each program and stage. Its code names the
 * textures and buffers as its own program does, so it cannot be kept past one
 * build, which is what three's own functions with a layout do.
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
    }
    return fn(...names.map((k) => this.inputs[k]![1]));
  }
}

const programFunctions = new WeakMap<object, Map<string, N>>();
