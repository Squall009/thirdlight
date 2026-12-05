/**
 * A program past the device's texture units, caught before its pipeline is
 * made.
 *
 * A fragment stage samples only so many textures (WebGPU's
 * `maxSampledTexturesPerShaderStage`, 16 on the low tier's GPUs; WebGL 2's
 * `MAX_TEXTURE_IMAGE_UNITS`). The engine keeps its own lit programs within
 * `LIT_TEXTURE_UNITS` under its worst case (`lit-texture-units.test.ts`), but
 * a material with many textures of its own (a graph sampling several maps)
 * can pass the limit where the engine's reads are all on (the surface cache,
 * decals, the screen-space histories, the light path). Past it a WebGPU
 * pipeline fails validation and the object stops drawing with nothing said;
 * a WebGL 2 program fails to link.
 *
 * So the program's sampled textures are counted from its bindings when three
 * asks for its pipeline (three has built the program by then, not the
 * pipeline). Past the limit no pipeline is made and that draw is made again
 * with a fallback of its material: the material's own (a program its owner
 * keeps under {@link TEXTURE_UNIT_FALLBACK_KEY}, e.g. the voxel surface's flat
 * table colours), else a plain copy (its colour, side and transparency: none
 * of its own textures); and the scene's host hears a problem naming the
 * material and the object, once a material ({@link TEXTURE_UNIT_PROBLEM_KEY};
 * the console when none listens). Each draw asks its own material first, so
 * the fallback lasts only while the program is past the limit: once the
 * engine's reads that pushed it over go (see-through switched off, another
 * lighting store), three builds the program again and it draws as itself.
 * The same material keeps its look on objects whose programs fit.
 */
import * as THREE from 'three/webgpu';

/** A shader stage's bit in a binding's visibility (WebGPU's `GPUShaderStage`, three's on both backends). */
export const VERTEX_STAGE = 1;
export const FRAGMENT_STAGE = 2;
/** A scene's `userData` key for who hears of a material past the limit drawn in it (absent: the console). */
export const TEXTURE_UNIT_PROBLEM_KEY = 'tlTextureUnitProblem';
/** A material's `userData` key for the material it draws with where its program passes the limit (absent: a plain copy). */
export const TEXTURE_UNIT_FALLBACK_KEY = 'tlTextureUnitFallback';

type RenderObjectFn = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown, lightsNode: unknown, clippingContext: unknown, passId: unknown) => void;

/** What the guard reads of a three render object. */
interface RenderObjectLike {
  readonly object: THREE.Object3D;
  readonly material: THREE.Material;
  readonly scene: THREE.Scene;
  getBindings(): readonly { readonly bindings: readonly { readonly isSampledTexture?: boolean; readonly visibility: number }[] }[];
  getNodeBuilderState(): { readonly fragmentShader?: string | null };
}

interface PipelinesLike {
  getForRender(renderObject: RenderObjectLike, promises?: unknown): unknown;
}

interface BindingsLike {
  getForRender(renderObject: RenderObjectLike): readonly unknown[];
}

/** What a refused render object's bindings are: none made, none updated. */
const NO_BINDINGS: readonly unknown[] = Object.freeze([]);

interface GuardedRenderer {
  renderObject: RenderObjectFn;
  readonly _pipelines?: PipelinesLike;
  readonly _bindings?: BindingsLike;
  readonly backend: { readonly device?: { readonly limits?: { readonly maxSampledTexturesPerShaderStage?: number } }; readonly gl?: WebGL2RenderingContext };
}

/** A sampler a GLSL fragment shader declares (`uniform highp sampler2DShadow name;`). */
const GLSL_SAMPLER = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[iu]?sampler\w*\s+\w+/g;

/**
 * The textures a program's fragment stage samples: its bindings for that
 * stage (WGSL's builder marks each binding's stages); GLSL's builder marks
 * none, so there the samplers its fragment shader declares.
 */
export function fragmentTexturesOf(ro: Pick<RenderObjectLike, 'getBindings' | 'getNodeBuilderState'>): number {
  const n = stageTexturesOf(ro, FRAGMENT_STAGE);
  return n ?? ro.getNodeBuilderState().fragmentShader?.match(GLSL_SAMPLER)?.length ?? 0;
}

/**
 * The textures a program samples in one stage (`stage`: {@link VERTEX_STAGE}, {@link FRAGMENT_STAGE}), from its
 * bindings' stage marks; null when its builder marks no stages (GLSL).
 */
export function stageTexturesOf(ro: Pick<RenderObjectLike, 'getBindings'>, stage: number): number | null {
  let n = 0;
  let staged = false;
  for (const g of ro.getBindings()) {
    for (const b of g.bindings) {
      if (b.visibility !== 0) staged = true;
      if (b.isSampledTexture === true && (b.visibility & stage) !== 0) n += 1;
    }
  }
  return staged ? n : null;
}

/**
 * A program's sampled fragment textures (or another stage's, `stage`) by name (a diagnostic): each binding's name
 * with its texture's name where it has one; GLSL's builder marks no stages, so there the samplers its fragment shader
 * declares.
 */
export function fragmentTextureNamesOf(ro: Pick<RenderObjectLike, 'getBindings' | 'getNodeBuilderState'>, stage = FRAGMENT_STAGE): string[] {
  const names: string[] = [];
  let staged = false;
  for (const g of ro.getBindings()) {
    for (const b of g.bindings as readonly { readonly isSampledTexture?: boolean; readonly visibility: number; readonly name?: string; readonly texture?: TextureLike | null }[]) {
      if (b.visibility !== 0) staged = true;
      if (b.isSampledTexture === true && (b.visibility & stage) !== 0) names.push(b.texture ? `${b.name ?? '?'} (${textureLabel(b.texture)})` : (b.name ?? '?'));
    }
  }
  if (staged) return names;
  return [...(ro.getNodeBuilderState().fragmentShader?.match(GLSL_SAMPLER) ?? [])].map((m) => m.split(/\s+/).pop() ?? m);
}

/** What a texture's label reads of it. */
interface TextureLike {
  readonly name?: string;
  readonly isDepthTexture?: boolean;
  readonly image?: { readonly width?: number; readonly height?: number; readonly depth?: number } | null;
}

/** A texture's name, else its kind and size (most engine textures carry no name): `DataArrayTexture 1024×1024×12`. */
function textureLabel(t: TextureLike): string {
  if (t.name) return t.name;
  // three's own flags, not the class's name (a minified build renames classes).
  const flags = t as Record<string, unknown>;
  const kind = ['isDataArrayTexture', 'isData3DTexture', 'isCompressedArrayTexture', 'isCompressedTexture', 'isCubeTexture', 'isStorageTexture', 'isFramebufferTexture', 'isRenderTargetTexture', 'isDataTexture', 'isCanvasTexture', 'isVideoTexture'].find((f) => flags[f] === true)?.slice(2) ?? (t.isDepthTexture === true ? 'DepthTexture' : 'Texture');
  const i = t.image;
  const size = i?.width !== undefined && i.height !== undefined ? ` ${i.width}×${i.height}${i.depth !== undefined && i.depth > 1 ? `×${i.depth}` : ''}` : '';
  return `${kind}${t.isDepthTexture === true && kind !== 'DepthTexture' ? ' (depth)' : ''}${size}`;
}

/** A program the guard saw while recording: its material, the textures it samples and whether it was admitted. */
export interface GuardedProgram {
  readonly material: string;
  readonly used: number;
  readonly names: readonly string[];
  readonly admitted: boolean;
  /** Render objects seen with this material and these textures. */
  objects: number;
}

/** One renderer's guard: the limit, the fallbacks made, who hears a problem. */
export class TextureUnitGuard {
  /** A test or a diagnostic run may lower the device's limit (null: the device's). */
  limitOverride: number | null = null;
  /** Materials reported, and the plain copies made. */
  private readonly told = new WeakSet<THREE.Material>();
  private readonly made = new WeakMap<THREE.Material, THREE.Material>();
  private deviceLimit: number | null = null;
  /** Programs found past the limit (a diagnostic). */
  over = 0;
  /** Draws made with a fallback (a diagnostic). */
  fallbackDraws = 0;
  /** A diagnostic asked for each program's textures from now on (off: nothing is kept). */
  recording = false;
  /** The programs seen while recording, by material and texture list. */
  readonly programs = new Map<string, GuardedProgram>();

  constructor(private readonly renderer: GuardedRenderer) {}

  /** The fragment stage's sampled-texture limit. */
  limit(): number {
    if (this.limitOverride !== null) return this.limitOverride;
    if (this.deviceLimit === null) {
      const b = this.renderer.backend;
      const gpu = b.device?.limits?.maxSampledTexturesPerShaderStage;
      const gl = b.gl;
      this.deviceLimit = gpu ?? (gl !== undefined ? (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number) : 16);
    }
    return this.deviceLimit;
  }

  /** Whether `ro`'s program may get a pipeline; past the limit, the problem told (once a material). */
  admit(ro: RenderObjectLike, given: THREE.Material, scene: THREE.Scene): boolean {
    const used = fragmentTexturesOf(ro);
    const limit = this.limit();
    if (this.recording) this.record(ro, given, used, used <= limit);
    if (used <= limit) return true;
    this.over += 1;
    if (!this.told.has(given)) {
      this.told.add(given);
      const message = `Material ${given.name === '' ? '(unnamed)' : given.name} on ${ro.object.name === '' ? 'an object' : ro.object.name} samples ${used} textures in one shader where this GPU allows ${limit}; it draws with a plain fallback there (its own textures left out). Sample fewer textures in the material (combine maps into one texture's channels).`;
      const tell = scene.userData[TEXTURE_UNIT_PROBLEM_KEY] as ((code: string, message: string) => void) | undefined;
      if (tell !== undefined) tell('texture_units', message);
      else console.warn(message);
    }
    return false;
  }

  private record(ro: RenderObjectLike, given: THREE.Material, used: number, admitted: boolean): void {
    const names = fragmentTextureNamesOf(ro);
    const key = `${given.name}|${names.join(',')}`;
    const seen = this.programs.get(key);
    if (seen !== undefined) seen.objects += 1;
    else this.programs.set(key, { material: given.name, used, names, admitted, objects: 1 });
  }

  /** What a draw of `m` past the limit draws with: `m`'s own fallback, else a plain copy (shared by every object `m` falls back on). */
  fallbackOf(m: THREE.Material): THREE.Material {
    const own = m.userData[TEXTURE_UNIT_FALLBACK_KEY] as THREE.Material | undefined;
    if (own?.isMaterial === true) return own;
    let f = this.made.get(m);
    if (f === undefined) {
      const s = new THREE.MeshStandardNodeMaterial();
      const src = m as THREE.Material & { color?: THREE.Color; roughness?: number; metalness?: number };
      if (src.color !== undefined) s.color.copy(src.color);
      if (src.roughness !== undefined) s.roughness = src.roughness;
      if (src.metalness !== undefined) s.metalness = src.metalness;
      s.side = m.side;
      s.transparent = m.transparent;
      s.opacity = m.opacity;
      s.name = `${m.name} (fallback)`;
      this.made.set(m, (f = s));
    }
    return f;
  }
}

const guards = new WeakMap<object, TextureUnitGuard>();

/** `renderer`'s guard (null: not installed). */
export function textureUnitGuardOf(renderer: object): TextureUnitGuard | null {
  return guards.get(renderer) ?? null;
}

/**
 * Guard `renderer`'s draws (installed last, so it sees each draw's material
 * as the scene gave it): three's pipeline request for a program past the
 * limit makes none, and its object draws with the fallback from then on.
 */
export function installTextureUnitGuard(renderer: GuardedRenderer): TextureUnitGuard {
  const guard = new TextureUnitGuard(renderer);
  guards.set(renderer, guard);
  const base = renderer.renderObject;
  /**
   * The material the scene gave the draw under way (variants are made from it further down), and whether a program
   * of that draw was refused. three's precompile asks for bindings and pipelines after the draw calls it collected
   * have returned: there a refused program's object gets its fallback the next time it is drawn (the same render
   * object, refused again).
   */
  let given: THREE.Material | null = null;
  let refused = false;
  const admitted = new WeakMap<RenderObjectLike, boolean>();
  /** Counted once a render object (three makes a new one when its program changes): asked every draw. */
  const admits = (ro: RenderObjectLike): boolean => {
    let ok = admitted.get(ro);
    if (ok === undefined) admitted.set(ro, (ok = guard.admit(ro, given ?? ro.material, ro.scene)));
    if (!ok) refused = true;
    return ok;
  };
  let hooked: unknown = null;
  renderer.renderObject = function renderObjectGuarded(this: GuardedRenderer, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) {
    // three makes its managers when the renderer starts; hook them the first draw after. Bind groups are made
    // before the pipeline (a WebGPU layout past the limit fails there already): neither is made past it.
    const bindings = this._bindings;
    const pipelines = this._pipelines;
    if (bindings !== undefined && pipelines !== undefined && bindings !== hooked) {
      hooked = bindings;
      const bindingsFor = bindings.getForRender;
      bindings.getForRender = function getBindingsGuarded(this: BindingsLike, ro) {
        return admits(ro) ? bindingsFor.call(this, ro) : NO_BINDINGS;
      };
      const pipelineFor = pipelines.getForRender;
      pipelines.getForRender = function getPipelineGuarded(this: PipelinesLike, ro, promises) {
        return admits(ro) ? pipelineFor.call(this, ro, promises) : null;
      };
    }
    // Every draw comes here: nothing but a few assignments unless its program was refused.
    if (scene.overrideMaterial !== null) {
      base.call(this, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      return;
    }
    const before = given;
    const refusedBefore = refused;
    given = material;
    refused = false;
    try {
      base.call(this, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      // Refused this draw (its own material is asked first every time): the fallback in its place, this draw only.
      if (refused) {
        guard.fallbackDraws += 1;
        base.call(this, object, scene, camera, geometry, guard.fallbackOf(material), group, lightsNode, clippingContext, passId);
      }
    } finally {
      given = before;
      refused = refusedBefore;
    }
  };
  return guard;
}
