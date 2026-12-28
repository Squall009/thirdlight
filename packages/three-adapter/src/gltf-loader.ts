/**
 * The pinned three.js GLTFLoader-backed port (`dependencies.md`, "GLB
 * loading | no new pin: the pinned `three` package's
 * `examples/jsm/loaders/GLTFLoader.js` (+ its animation subpath)").
 *
 * This module is the ONLY place this package imports the loader, and it is
 * exposed on the `@thirdlight/three-adapter/gltf-loader` subpath — not from the
 * package root. Rationale: the export/play-preview bundle graphs import the
 * three-adapter **root**, and `export.md` requires those bundles' recorded
 * exception counts to stay exact; a root-level loader import would add
 * GLTFLoader's own inert `https://`/`process.` occurrences to them.
 *
 * Bounds and honesty:
 *  - the port never fetches: it parses supplied bytes only, and `GLTFLoader`
 *    resolves every buffer/image from the single BIN chunk (the import
 *    profile rejects external URIs);
 *  - it pre-guards the container (magic/version/length, JSON chunk, the
 *    extension lists) so an unsupported-extension GLB fails closed instead of
 *    being realized with silently-ignored semantics. This is a *rendering*
 *    guard, not the import-profile validator (`asset-pipeline` owns that);
 *    the renderer never re-implements the import profile;
 *  - it owns everything it creates: it counts the geometries/materials/textures
 *    reachable from the loaded scene (plus the parser's cached textures from
 *    `parser.associations`) at load time and disposes exactly that set, once,
 *    through `LoadedGlb.dispose()`;
 *  - a parse that completes after the caller aborted is discarded and released
 *    by the port itself (no leak, no late hand-off).
 */
import { GLB_CHUNK_JSON, GLB_MAGIC } from '@thirdlight/shared';
import {
  BufferGeometry,
  ClampToEdgeWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearMipMapNearestFilter,
  Material,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapLinearFilter,
  NearestMipmapNearestFilter,
  NoColorSpace,
  Object3D,
  RepeatWrapping,
  Texture,
  type AnimationClip,
  type MagnificationTextureFilter,
  type Mesh,
  type MinificationTextureFilter,
  type Wrapping,
} from 'three';
import type { GLTFParser, GLTFLoaderPlugin } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { M2_GLTF_EXTENSION_ALLOWLIST, MODEL_JSON_CHUNK_BYTES_MAX, modelNodePaths, type ModelSkinBones } from '@thirdlight/project-model';
import type { ModelFile } from '@thirdlight/project-model/model-file';
import { animatedNodes, animationClipsOf } from './model-clips';
import { createModelFileReader, type ModelFileReader } from './model-file-worker';
import { SKIN_INDEX_KEY } from './model-parts';
import { takeMorphWeights } from './pieces';
import { decoderFiles } from './decoder-files';
import { sharedKtx2Loader, transcoderReady } from './ktx2';
import { setRestBounds } from './skinned-spheres';
import {
  visualLoadFailure,
  type AssetVersionDescriptor,
  type ExtractedImages,
  type LoadTurn,
  type GlbLoaderPort,
  type LoadedGlb,
} from './visual';
import { TEXTURE_ASSET_KEY } from './resource-bytes';
import { PAINT_MESH_KEY } from './vertex-paint-draw';

const GL_FILTERS: Readonly<Record<number, MagnificationTextureFilter | MinificationTextureFilter>> = {
  9728: NearestFilter,
  9729: LinearFilter,
  9984: NearestMipmapNearestFilter,
  9985: LinearMipMapNearestFilter,
  9986: NearestMipmapLinearFilter,
  9987: LinearMipmapLinearFilter,
};
const GL_WRAPS: Readonly<Record<number, Wrapping>> = { 33071: ClampToEdgeWrapping, 33648: MirroredRepeatWrapping, 10497: RepeatWrapping };

/**
 * The loader plugin that draws a file's extracted images from their texture
 * assets: a texture whose image the model names is a copy of the asset's
 * texture (a streamed one's copy joins its stream) with the file's sampler,
 * marked as the asset's; a texture asset that is not there draws the file's
 * stand-in. The copies are the load's own (disposed with it).
 */
function extractedImagesPlugin(images: ExtractedImages, copies: Set<Texture>): (parser: GLTFParser) => GLTFLoaderPlugin {
  return (parser) => ({
    name: 'thirdlight_extracted_images',
    loadTexture(textureIndex: number): Promise<Texture> | null {
      const json = parser.json as { textures?: { source?: number; sampler?: number; name?: string }[]; samplers?: { magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number }[]; images?: { name?: string }[] };
      const def = json.textures?.[textureIndex];
      const source = def?.source;
      if (def === undefined || source === undefined) return null;
      const assetId = images.map[String(source)];
      if (assetId === undefined) return null;
      return images.load(assetId).then((t) => {
        if (t === null) return parser.loadTextureImage(textureIndex, source, parser.textureLoader) as Promise<Texture>;
        const c = t.clone();
        const sampler = def.sampler !== undefined ? (json.samplers?.[def.sampler] ?? {}) : {};
        c.flipY = false;
        c.name = def.name ?? json.images?.[source]?.name ?? '';
        // The material's slot gives the colour space (glTF: sRGB for colour maps); data otherwise.
        c.colorSpace = NoColorSpace;
        c.magFilter = (GL_FILTERS[sampler.magFilter ?? -1] as MagnificationTextureFilter | undefined) ?? LinearFilter;
        c.minFilter = (GL_FILTERS[sampler.minFilter ?? -1] as MinificationTextureFilter | undefined) ?? LinearMipmapLinearFilter;
        c.wrapS = GL_WRAPS[sampler.wrapS ?? -1] ?? RepeatWrapping;
        c.wrapT = GL_WRAPS[sampler.wrapT ?? -1] ?? RepeatWrapping;
        // A texture that brings its own mip levels (a KTX2, compressed or transcoded to RGBA) keeps them.
        if (!(c as { isCompressedTexture?: boolean }).isCompressedTexture && c.mipmaps.length === 0) c.generateMipmaps = c.minFilter !== NearestFilter && c.minFilter !== LinearFilter;
        c.userData[TEXTURE_ASSET_KEY] = assetId;
        c.needsUpdate = true;
        copies.add(c);
        parser.associations.set(c, { textures: textureIndex });
        return c;
      });
    },
  });
}

/** The extensions this realization path honors: the import allowlist. */
export const GLTF_LOADER_ALLOWED_EXTENSIONS: readonly string[] = M2_GLTF_EXTENSION_ALLOWLIST;

/** The import profile's JSON chunk bound, and a loose image-entry bound the loader re-checks. */
const GLB_JSON_CHUNK_BYTES_MAX = MODEL_JSON_CHUNK_BYTES_MAX;
const GLB_IMAGE_ENTRY_LIMIT = 4_096;

export interface GltfLoaderPortOptions {
  /** Extensions this path may honor; default: GLTF_LOADER_ALLOWED_EXTENSIONS. */
  readonly allowedExtensions?: readonly string[];
  /**
   * Where three's Draco and Basis decoder files are served (`<base>draco/`,
   * `<base>basis/`, a URL ending in `/`). Without it a GLB that needs one of
   * them fails with `unsupported_extension` (meshopt needs no files).
   */
  readonly decoderBase?: string;
  /** What reads files into their document and packed clips (absent: this page does, in the load's own task). */
  readonly files?: ModelFileReader;
}

/** Extensions whose payload needs decoder files at load time. */
const DECODER_EXTENSIONS: Readonly<Record<string, 'draco' | 'basis'>> = {
  KHR_draco_mesh_compression: 'draco',
  KHR_texture_basisu: 'basis',
};

/** Settles once `draco` has its decoder's files. */
function dracoReady(draco: DRACOLoader): Promise<void> {
  const files = draco as unknown as { decoderPending: Promise<unknown> | null };
  return decoderFiles(draco, () => (draco.preload(), files.decoderPending!), () => (files.decoderPending = null));
}

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return 'unknown loader error';
}

/** The extension and image declarations of a file's document, bounded. */
type DocumentGuard = { readonly used: readonly string[]; readonly required: readonly string[]; readonly images: number };

function stringList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > 128) return null;
    out.push(entry);
    if (out.length > 64) return null;
  }
  return out;
}

const corrupt = (message: string): ReturnType<typeof visualLoadFailure> => visualLoadFailure('corrupt', message);

/** The container's framing, before anything parses it; throws what is wrong. */
function guardContainer(bytes: Uint8Array): void {
  if (bytes.byteLength < 20) throw corrupt('the GLB container is shorter than a header plus one chunk');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw corrupt('the GLB magic is not "glTF"');
  if (view.getUint32(4, true) !== 2) throw corrupt('the GLB container version is not 2');
  if (view.getUint32(8, true) !== bytes.byteLength) throw corrupt('the declared GLB length does not match the supplied bytes');
  if (view.getUint32(16, true) !== GLB_CHUNK_JSON) throw corrupt('the first GLB chunk is not the JSON chunk');
  const jsonLength = view.getUint32(12, true);
  if (jsonLength === 0 || jsonLength % 4 !== 0 || 20 + jsonLength > bytes.byteLength) throw corrupt('the JSON chunk framing is invalid');
  if (jsonLength > GLB_JSON_CHUNK_BYTES_MAX) throw corrupt('the JSON chunk exceeds the profile bound');
}

/** The document's declarations; throws what is wrong. */
function guardDocument(json: Readonly<Record<string, unknown>>): DocumentGuard {
  const used = stringList(json['extensionsUsed']);
  const required = stringList(json['extensionsRequired']);
  if (used === null || required === null) throw corrupt('the extension lists are not bounded string arrays');
  const images = Array.isArray(json['images']) ? json['images'].length : 0;
  if (images > GLB_IMAGE_ENTRY_LIMIT) throw corrupt('the image list exceeds the profile bound');
  return { used, required, images };
}

/**
 * The loader plugin that hands three's parser a file already read: the
 * document goes to the parser as an object (never parsed again), and its one
 * buffer is these bytes.
 */
function readBufferPlugin(bin: ArrayBuffer | null): (parser: GLTFParser) => GLTFLoaderPlugin {
  return (parser) => ({
    name: 'thirdlight_read_buffer',
    beforeRoot() {
      const buffers = (parser.json as { buffers?: { uri?: string }[] }).buffers;
      if (bin === null || buffers?.[0] === undefined || buffers[0].uri !== undefined) return null;
      // The binary container's own entry is where the parser looks for a buffer without an address.
      (parser.extensions as Record<string, unknown>)['KHR_binary_glTF'] = { name: 'KHR_binary_glTF', body: bin };
      return null;
    },
  });
}

/**
 * The loader plugin that makes a file's meshes and materials each in its turn: three's parser asks for all of them at
 * once and makes them in one task, tens of ms for a character's file.
 */
function turnsPlugin(turn: LoadTurn): (parser: GLTFParser) => GLTFLoaderPlugin {
  return (parser) => ({
    name: 'thirdlight_turns',
    loadMesh: (index) => turn().then(() => parser.loadMesh(index)),
    loadMaterial: (index) => turn().then(() => parser.loadMaterial(index)),
  });
}

type OwnedSets = {
  readonly geometries: Set<BufferGeometry>;
  readonly materials: Set<Material>;
  readonly textures: Set<Texture>;
};

/**
 * Name each mesh as vertex paint stores it (its node's path from the scene
 * root and its primitive, `Body/Hull#0`; project-model `modelNodePaths`), from
 * the loader's record of which node and primitive made it. Copies of the
 * model keep the name (it is in their `userData`).
 */
function nameMeshesForPaint(gltf: GLTF, json: Readonly<Record<string, unknown>>): void {
  let paths: Map<number, string> | null = null;
  try {
    const assoc = gltf.parser.associations as Map<Object3D, { nodes?: number; primitives?: number } | undefined>;
    gltf.scene.traverse((o) => {
      if ((o as { isMesh?: boolean }).isMesh !== true) return;
      const own = assoc.get(o);
      const node = own?.nodes ?? (o.parent !== null ? assoc.get(o.parent)?.nodes : undefined);
      if (node === undefined) return;
      paths ??= modelNodePaths(json);
      const path = paths.get(node);
      if (path !== undefined) o.userData[PAINT_MESH_KEY] = `${path}#${own?.primitives ?? 0}`;
    });
  } catch {
    /* the association map is the loader's own record: without it nothing is named (and no paint drawn) */
  }
}

/**
 * Mark each skinned mesh with the file's skin it is bound by (the shared
 * skeleton orders its palette by skin), and read a file's skins when it has
 * bones but no skinned mesh (three builds no skeleton for a skeleton file).
 */
function skinsOf(gltf: GLTF, file: ModelFile): readonly ModelSkinBones[] | undefined {
  const nodes = Array.isArray(file.json['nodes']) ? (file.json['nodes'] as { skin?: unknown }[]) : [];
  let skinned = false;
  try {
    const assoc = gltf.parser.associations as Map<Object3D, { nodes?: number } | undefined>;
    gltf.scene.traverse((o) => {
      if ((o as { isSkinnedMesh?: boolean }).isSkinnedMesh !== true) return;
      skinned = true;
      const node = assoc.get(o)?.nodes ?? (o.parent !== null ? assoc.get(o.parent)?.nodes : undefined);
      const skin = node !== undefined ? nodes[node]?.skin : undefined;
      if (typeof skin === 'number') o.userData[SKIN_INDEX_KEY] = skin;
    });
  } catch {
    /* the association map is the loader's own record: without it the meshes keep the hierarchy's order */
  }
  return skinned ? undefined : file.skins;
}

/**
 * A file's mesh of several materials has one weight for each of its morph targets; three makes a mesh for every
 * material, with weights of its own. In a copy they go by one list again: a face is posed once, and is one face
 * whichever of them a clip names.
 */
function shareSurfaceWeights(root: Object3D): void {
  const first = new Map<string, Mesh>();
  root.traverse((o) => {
    const mesh = o as Mesh;
    const name = mesh.userData[PAINT_MESH_KEY] as string | undefined;
    if (mesh.morphTargetInfluences === undefined || name === undefined) return;
    const node = name.slice(0, name.lastIndexOf('#'));
    const known = first.get(node);
    if (known === undefined) first.set(node, mesh);
    else if (known.morphTargetInfluences!.length === mesh.morphTargetInfluences.length) takeMorphWeights(mesh, known);
  });
}

/** Whether anything under `root` is skinned: its bones may hang anywhere in its file. */
function hasSkinnedMesh(root: Object3D): boolean {
  let found = false;
  root.traverse((o) => void ((o as { isSkinnedMesh?: boolean }).isSkinnedMesh === true && (found = true)));
  return found;
}

/** A copy of `scene` with copies of `children` alone: a kit file's one piece, without the dozens beside it. */
function copyWith(scene: Object3D, children: readonly Object3D[]): Object3D {
  const copy = scene.clone(false);
  for (const child of children) copy.add(child.clone());
  return copy;
}

/** The nodes the file's clips move, as the loader made them (one outside the scene is made here, as the loader would for its clip). */
async function nodesOf(gltf: GLTF, file: ModelFile): Promise<Map<number, Object3D>> {
  const out = new Map<number, Object3D>();
  await Promise.all(
    [...animatedNodes(file)].map(async (i) => {
      const node = (await gltf.parser.getDependency('node', i)) as Object3D | undefined;
      if (node === undefined) return;
      node.updateMatrix();
      out.set(i, node);
    }),
  );
  return out;
}

/** Collect every GPU resource this load owns (scene graph + parser cache). */
function collectOwned(gltf: GLTF): OwnedSets {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  gltf.scene.traverse((object: Object3D) => {
    const mesh = object as { geometry?: unknown; material?: unknown };
    if (mesh.geometry instanceof BufferGeometry) geometries.add(mesh.geometry);
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const m of material) if (m instanceof Material) materials.add(m);
    } else if (material instanceof Material) {
      materials.add(material);
    }
  });
  // `parser.associations` also holds the cached source textures that materials
  // clone from; disposing only the clones would keep those GPU resources alive.
  try {
    for (const object of gltf.parser.associations.keys()) {
      if (object instanceof BufferGeometry) geometries.add(object);
      else if (object instanceof Material) materials.add(object);
      else if (object instanceof Texture) textures.add(object);
    }
  } catch {
    /* the association map is best-effort (implementation detail of the loader) */
  }
  return { geometries, materials, textures };
}

/** The GLTFLoader-backed loader port (one instance may serve many loads). */
export function createGltfLoaderPort(options: GltfLoaderPortOptions = {}): GlbLoaderPort {
  const allowed = new Set(options.allowedExtensions ?? GLTF_LOADER_ALLOWED_EXTENSIONS);
  // The Draco/KTX2 loaders start decoder workers: created on first need, then shared.
  let draco: DRACOLoader | null = null;
  const files = options.files ?? createModelFileReader();
  return {
    async load(
      bytes: Uint8Array,
      loadOptions: { readonly signal: AbortSignal; readonly descriptor: AssetVersionDescriptor; readonly images?: ExtractedImages; readonly turn?: LoadTurn },
    ): Promise<LoadedGlb> {
      guardContainer(bytes);
      const file = await files.read(bytes);
      if (typeof file === 'string') throw corrupt(file);
      const guard = guardDocument(file.json);
      const unsupported = [...guard.used, ...guard.required].find((name) => !allowed.has(name));
      if (unsupported !== undefined) {
        throw visualLoadFailure('unsupported_extension', `the GLB declares extension '${unsupported}', which this visual path cannot honor`);
      }

      const needs = new Set([...guard.used, ...guard.required].map((name) => DECODER_EXTENSIONS[name]).filter((d) => d !== undefined));
      if (needs.size > 0 && options.decoderBase === undefined) {
        throw visualLoadFailure('unsupported_extension', `the GLB needs the ${[...needs].join(' and ')} decoder, which is not available here`);
      }

      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.register(readBufferPlugin(file.bin));
      // Copies of texture assets this load draws extracted images with (and the loader's copies of those).
      const assetCopies = new Set<Texture>();
      if (loadOptions.images !== undefined) loader.register(extractedImagesPlugin(loadOptions.images, assetCopies));
      if (loadOptions.turn !== undefined) loader.register(turnsPlugin(loadOptions.turn));
      const decoders: Promise<void>[] = [];
      if (needs.has('draco')) {
        if (draco === null) {
          draco = new DRACOLoader();
          draco.setDecoderPath(`${options.decoderBase}draco/`);
        }
        loader.setDRACOLoader(draco);
        decoders.push(dracoReady(draco));
      }
      if (needs.has('basis')) {
        // The page's one KTX2Loader (KTX2 texture assets share it).
        const ktx2 = sharedKtx2Loader(options.decoderBase!);
        loader.setKTX2Loader(ktx2);
        decoders.push(transcoderReady(ktx2));
      }
      // One that does not come is left to the parse: its textures stay out, its meshes refuse the model.
      await Promise.allSettled(decoders);
      let gltf: GLTF;
      try {
        // A document as an object is what the parser takes when it has no container to open (its types name only the latter).
        gltf = await loader.parseAsync(file.json as unknown as string, '');
      } catch (e) {
        throw classify(e, guard.images > 0);
      }

      nameMeshesForPaint(gltf, file.json);
      const skins = skinsOf(gltf, file);
      const packed = file.clips !== null && file.clips.length > 0 ? animationClipsOf(file, await nodesOf(gltf, file)) : null;
      const owned = collectOwned(gltf);
      // A material's copy of an asset's texture (a UV set or transform of its own) belongs to this load too.
      gltf.scene.traverse((o) => {
        const m = (o as { material?: Material | Material[] }).material;
        for (const mat of m === undefined ? [] : Array.isArray(m) ? m : [m]) {
          for (const v of Object.values(mat)) if (v instanceof Texture && v.userData[TEXTURE_ASSET_KEY] !== undefined) owned.textures.add(v);
        }
      });
      for (const c of assetCopies) owned.textures.add(c);
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        for (const geometry of owned.geometries) {
          try {
            geometry.dispose();
          } catch {
            /* best effort */
          }
        }
        for (const material of owned.materials) {
          try {
            material.dispose();
          } catch {
            /* best effort */
          }
        }
        for (const texture of owned.textures) {
          try {
            texture.dispose();
          } catch {
            /* best effort */
          }
        }
      };

      if (loadOptions.signal.aborted) {
        // The caller cancelled while the loader was parsing: release the whole
        // result here and report an abort (the adapter turns it into
        // `asset_load_cancelled`).
        release();
        const abort = new Error('the GLB load was aborted before it completed');
        abort.name = 'AbortError';
        throw abort;
      }

      const animations: readonly AnimationClip[] = packed?.clips ?? gltf.animations;
      let measured = false;
      return {
        root: gltf.scene,
        animations,
        ...(packed !== null ? { clipFacts: packed.facts } : {}),
        // SkeletonUtils.clone rebinds skinned meshes to the clone's own bones
        // (Object3D.clone would leave them driven by the original skeleton): what is skinned is copied with its whole file.
        createInstance: (keeps) => {
          const kept = keeps === undefined ? null : gltf.scene.children.filter(keeps);
          let copy: Object3D;
          if (kept !== null && !kept.some(hasSkinnedMesh)) copy = copyWith(gltf.scene, kept);
          else {
            if (!measured) setRestBounds(gltf.scene);
            measured = true;
            copy = cloneSkinned(gltf.scene);
          }
          shareSurfaceWeights(copy);
          return copy;
        },
        ...(skins !== undefined ? { skins } : {}),
        dispose: release,
        ownership: {
          geometries: owned.geometries.size,
          materials: owned.materials.size,
          textures: owned.textures.size,
          listeners: 0,
          objectUrls: 0,
        },
      };
    },
  };
}

/** Map a loader error onto the port's stable failure reasons (bounded by message). */
function classify(e: unknown, containerHasImages: boolean): unknown {
  const message = messageOf(e);
  if (/draco|meshopt|ktx|basis|extension|EXT_|KHR_/i.test(message)) {
    return visualLoadFailure('unsupported_extension', message);
  }
  if (/texture|image|bitmap/i.test(message)) return visualLoadFailure('invalid_image', message);
  if (/animation|track|clip|keyframe/i.test(message)) return visualLoadFailure('invalid_clip', message);
  if (containerHasImages) return visualLoadFailure('invalid_image', message);
  return visualLoadFailure('corrupt', message);
}
