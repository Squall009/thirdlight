/**
 * One program built ahead at a time.
 *
 * three builds a program ahead with the renderer's own state changed (its target, outputs, context and call depth:
 * `_beginPreCompile`) and puts it back by `_finishPreCompile`, one state kept for the renderer. That holds for one
 * compile whose pauses put it back. It does not hold here:
 * - Two compiles whose pauses end in one task (every waiting build goes on at once when frames stop) would each begin:
 *   the first then builds with the second's outputs (a pipeline its target refuses), the second end finds no state and
 *   throws, and the renderer keeps a target, outputs and a call depth that are nobody's: later frames fail.
 * - A compile begins its first draw in the task that asked. When its program is there already nothing pauses, so what
 *   is left of that task, the drawn frame, ran inside the begun state: in contexts of another depth, without shadows.
 * - A draw that fails to build leaves the state begun, and a scene that fails while it is collected leaves the renderer
 *   collecting: every later draw is put on a list instead of drawn.
 *
 * So a build leaves the task that asked before it begins, begins when no other is begun, and is ended when it fails.
 *
 * Three gives a draw its textures in the same go, all of them, once its program is there: a scene that is loaded while
 * the game goes on shares most of its programs, and sent everything it wears in a frame or two. While frames are drawn
 * a draw's textures go ahead of its turn, a few a frame (`first-textures.ts`).
 *
 * Private API of the pinned three version, guarded: missing, nothing is installed.
 */

import type * as THREE from 'three';

import { buildPacerOf } from './build-pacer';
import { texturesThere } from './first-textures';

/** What a draw is built for, as far as this file reads it. */
interface DrawLike {
  readonly material: THREE.Material;
}

interface TurnsLike {
  _precompilationState?: State | null;
  _beginPreCompile?(state: State): void;
  _finishPreCompile?(): void;
  compileAsync?(...args: unknown[]): Promise<unknown>;
  _nodes?: { getForRenderAsync?(ro: DrawLike, yields?: unknown): Promise<unknown>; nodeFrame?: { renderId: number } } | null;
  _currentRenderContext?: unknown;
  _currentRenderObjectFunction?: unknown;
  _handleObjectFunction?: unknown;
  _compilationPromises?: unknown;
}

/** The compile a state is of. Three copies a compile's state for each of its draws, and this key with it. */
const COMPILE_KEY = Symbol('compile');
type State = { [COMPILE_KEY]?: object };

/** Builds waiting for the one begun to end, by renderer. */
const waiting = new WeakMap<object, (() => void)[]>();

/** Begin `state` again after a pause, once no other build is begun. */
export async function resumePreCompile(renderer: object, state: object): Promise<void> {
  const r = renderer as Required<TurnsLike>;
  const line = waiting.get(renderer);
  while (line !== undefined && r._precompilationState != null) await new Promise<void>((go) => void line.push(go));
  r._beginPreCompile(state as State);
}

/** Installed once per renderer, after what else wraps the two steps. Returns whether it was installed. */
export function installPrecompileTurns(renderer: unknown): boolean {
  const r = renderer as Required<TurnsLike> | null;
  const nodes = r?._nodes;
  if (r === null || r === undefined || waiting.has(r) || nodes === undefined || nodes === null) return false;
  if (typeof r._beginPreCompile !== 'function' || typeof r._finishPreCompile !== 'function' || typeof r.compileAsync !== 'function' || typeof nodes.getForRenderAsync !== 'function') return false;
  const line: (() => void)[] = [];
  waiting.set(r, line);
  /** What was begun when a state began inside it (a compile's first steps are taken in whatever task asks). */
  const outer = new WeakMap<State, State | null>();
  let collecting: object | null = null;

  const begin = r._beginPreCompile.bind(r);
  r._beginPreCompile = (state: State): void => {
    const around = r._precompilationState ?? null;
    if (collecting !== null) state[COMPILE_KEY] = collecting;
    begin(state);
    outer.set(state, around);
  };
  const finish = r._finishPreCompile.bind(r);
  r._finishPreCompile = (): void => {
    const state = r._precompilationState ?? null;
    if (state === null) return;
    finish();
    r._precompilationState = outer.get(state) ?? null;
    if (r._precompilationState === null) for (const go of line.splice(0)) go();
  };

  const getForRenderAsync = nodes.getForRenderAsync.bind(nodes);
  const pacer = buildPacerOf(r);
  nodes.getForRenderAsync = async (ro: DrawLike, yields?: unknown): Promise<unknown> => {
    const state = r._precompilationState ?? null;
    if (state === null) return getForRenderAsync(ro, yields);
    r._finishPreCompile();
    await undefined;
    while (pacer.live && !texturesThere(r, ro.material)) await pacer.turn();
    await resumePreCompile(r, state);
    return getForRenderAsync(ro, yields);
  };

  const compileAsync = r.compileAsync.bind(r);
  r.compileAsync = (...args: unknown[]): Promise<unknown> => {
    const compile = {};
    const end = (): void => {
      while (r._precompilationState?.[COMPILE_KEY] === compile) r._finishPreCompile();
    };
    const { _currentRenderContext, _currentRenderObjectFunction, _handleObjectFunction, _compilationPromises } = r;
    const renderId = nodes.nodeFrame?.renderId;
    const around = collecting;
    collecting = compile;
    let job: Promise<unknown>;
    try {
      job = compileAsync(...args);
    } finally {
      collecting = around;
    }
    // Three put these back itself, unless collecting failed.
    if (r._handleObjectFunction !== _handleObjectFunction) {
      end();
      Object.assign(r, { _currentRenderContext, _currentRenderObjectFunction, _handleObjectFunction, _compilationPromises });
      if (nodes.nodeFrame !== undefined && renderId !== undefined) nodes.nodeFrame.renderId = renderId;
    }
    return job.catch((e: unknown) => {
      end();
      throw e;
    });
  };
  return true;
}
