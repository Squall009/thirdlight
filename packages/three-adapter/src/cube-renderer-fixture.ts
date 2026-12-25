/**
 * A renderer for the tests of what three draws into cubes of its own (a sky's light map, the cube of a sky's picture):
 * three's makers run on it as they are. It draws nothing. What a face and level of a texture holds it tells by what was
 * drawn there, over which of its texels: the material, the numbers it was drawn with, and what the textures it read held
 * at that time. Two textures that hold the same were made by the same draws, in whatever frames and squares. No GPU.
 */
import * as THREE from 'three';

interface Held {
  /** What was drawn there. */
  readonly what: string;
  /** The texels it was drawn over. */
  readonly over: Set<number>;
}

/** One draw: the level and the texels of it, and its material's name. */
export interface CubeDraw {
  readonly target: THREE.RenderTarget;
  readonly material: string;
  readonly face: number;
  readonly level: number;
  readonly texels: number;
}

const short = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
};

/** Squares a side of a level is told apart by. */
const CELLS = 32;

export function cubeRenderer() {
  let target: THREE.RenderTarget | null = null;
  let face = 0;
  let level = 0;
  let mrt: unknown = null;
  const held = new Map<THREE.Texture, Map<string, Held>>();
  const smaller = new Map<THREE.Texture, string>();
  /** The widths of the faces of the textures drawn into. */
  const widths = new Map<THREE.Texture, number>();
  const draws: CubeDraw[] = [];

  /** What `texture` holds, whole: every face and level drawn into, and the levels three made of the first. */
  function holds(texture: THREE.Texture): string {
    const faces = held.get(texture);
    if (faces === undefined) return texture.name === 'PMREM' ? 'black' : `image ${texture.uuid}`;
    const all = [...faces].sort(([a], [b]) => (a < b ? -1 : 1)).map(([at, h]) => {
      const cells = Math.min(CELLS, widths.get(texture)! >> Number(at.split(':')[1])) ** 2;
      return `${at} ${h.what}${h.over.size === cells ? '' : ` ${h.over.size} of ${cells}`}`;
    });
    return short([...all, smaller.get(texture) ?? ''].join('|'));
  }

  /** The numbers and textures a material's nodes are drawn with. */
  function numbers(root: unknown): string[] {
    const out: string[] = [];
    const seen = new Set<unknown>();
    const walk = (v: unknown, depth: number): void => {
      if (typeof v !== 'object' || v === null || seen.has(v) || depth > 6) return;
      seen.add(v);
      const node = v as { isUniformNode?: boolean; isTextureNode?: boolean; value?: unknown };
      if (node.isTextureNode === true) out.push(holds(node.value as THREE.Texture));
      else if (node.isUniformNode === true) out.push(JSON.stringify((node.value as { toArray?: () => unknown } | null)?.toArray?.() ?? node.value));
      else for (const [key, inner] of Object.entries(v)) if (!key.startsWith('_') && key !== 'uuid') walk(inner, depth + 1);
    };
    walk(root, 0);
    return out;
  }

  const lookOf = (scene: THREE.Object3D): string => {
    const all: string[] = [];
    scene.traverse((o) => {
      const material = (o as THREE.Mesh).material as (THREE.Material & { fragmentNode?: unknown; colorNode?: unknown }) | undefined;
      if (material === undefined) return;
      const own = (o as { isSkyMesh?: boolean }).isSkyMesh === true ? Object.values(o).filter((v) => (v as { isUniformNode?: boolean } | null)?.isUniformNode === true) : [material.userData['skyUniforms'], material.fragmentNode, material.colorNode];
      all.push(material.name || material.type, ...numbers(own));
    });
    return short(all.join(','));
  };

  const facesOf = (texture: THREE.Texture, width: number): Map<string, Held> => {
    widths.set(texture, width);
    let faces = held.get(texture);
    if (faces === undefined) held.set(texture, (faces = new Map()));
    return faces;
  };

  const renderer = {
    coordinateSystem: THREE.WebGPUCoordinateSystem,
    xr: { enabled: false },
    reversedDepthBuffer: false,
    autoClear: true,
    autoClearColor: true,
    autoClearDepth: true,
    autoClearStencil: true,
    backend: { isWebGPUBackend: true },
    hasInitialized: () => true,
    getClearColor: (into: THREE.Color) => into.set(0),
    getRenderTarget: () => target,
    getActiveCubeFace: () => face,
    getActiveMipmapLevel: () => level,
    setRenderTarget(t: THREE.RenderTarget | null, f = 0, l = 0): void {
      target = t;
      face = f;
      level = l;
    },
    getMRT: () => mrt,
    setMRT(m: unknown): void {
      mrt = m;
    },
    render(scene: THREE.Object3D): void {
      const t = target!;
      if (mrt !== null) throw new Error("a draw into a cube of its own with a scene pass's outputs");
      const { texture } = t;
      const side = t.width >> level;
      const cells = Math.min(CELLS, side);
      const cell = side / cells;
      // three takes a scissor's size over by the level, its place not.
      const [x, y, w, h] = t.scissorTest ? [t.scissor.x, t.scissor.y, t.scissor.z >> level, t.scissor.w >> level] : [0, 0, side, side];
      const at = `${face}:${level}`;
      const faces = facesOf(texture, t.width);
      const what = lookOf(scene);
      const before = faces.get(at);
      let now: Held = { what, over: new Set() };
      if (!renderer.autoClear && before !== undefined) now = before.what === what ? before : { what: short(`${before.what}+${what}`), over: before.over };
      for (let j = y / cell; j < (y + h) / cell; j += 1) for (let i = x / cell; i < (x + w) / cell; i += 1) now.over.add(j * cells + i);
      faces.set(at, now);
      if (texture.generateMipmaps && (texture as { mipmapsAutoUpdate?: boolean }).mipmapsAutoUpdate !== false) {
        smaller.delete(texture);
        smaller.set(texture, `levels of ${holds(texture)}`);
      }
      const mesh = (scene as THREE.Mesh).isMesh === true ? scene : scene.children[0];
      draws.push({ target: t, material: ((mesh as THREE.Mesh | undefined)?.material as THREE.Material | undefined)?.name ?? '', face, level, texels: w * h });
    },
    copyTextureToTexture(from: THREE.Texture, to: THREE.Texture, region: THREE.Box3, _at: null, fromLevel: number, toLevel: number): void {
      for (let f = region.min.z; f < region.max.z; f += 1) {
        const h = held.get(from)?.get(`${f}:${fromLevel}`);
        if (h !== undefined) facesOf(to, widths.get(from)!).set(`${f}:${toLevel}`, { what: h.what, over: new Set(h.over) });
      }
    },
  };
  return { renderer, draws, holds };
}
