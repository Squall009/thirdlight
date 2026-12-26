/**
 * What the Scene view loads from assets, held in one resource manager — the
 * same manager a game page holds its resources in (`@thirdlight/runtime`).
 *
 * The model files the placements show are held by the objects that show them
 * (the scene adapter's realization, as in Play) and the decoded textures by
 * the materials that draw with them; when the editor opens another scene, the
 * objects of the one before let go and what no object of the new scene holds
 * is freed (a model both scenes use stays). The frees run in a task after the
 * change, once the view's objects for the new scene took their holds. The
 * editor's own reads (a file's pieces, a thumbnail, a preview) go through
 * the same manager, so a file is parsed once whoever asks.
 *
 * The authoring token never reaches the renderer: the bytes come through the
 * session client's authenticated reads.
 */
import { isKtx2 } from '@thirdlight/shared';
import * as THREE from 'three';
import type { SpriteSheet } from '@thirdlight/project-model';
import { spriteSheetTextures } from '@thirdlight/project-model/sprite-sheet-edit';
import { parseFillLayer } from '@thirdlight/project-model/texture-slots';
import { createResourceManager, type ResourceManager, type ResourceObservation } from '@thirdlight/runtime';
import { createMaterialLibrary, decodeTexture, type MaterialLibrary, type SceneAdapterModelAsset, type SceneAdapterModels, type SceneAdapterOptions } from '@thirdlight/three-adapter';

import type { SessionClient } from '../session/client';
import { parseDecalPageTextureKey } from '../session/decal-atlas';
import { parseSlotTextureKey } from '../session/texture-slots';
import { ModelFiles } from './model-files';
import { StandIns, type ModelFileBytes } from './stand-ins';
import { DIGEST_RE } from '@thirdlight/project-model/content-helpers';
import { isStampedModelRow } from '@thirdlight/project-model/model-stamp';

export interface SceneViewAssets {
  readonly resources: ResourceManager;
  /** A texture asset's current version, decoded (lights' cookies, the environment, lightmaps). */
  readonly loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
  /** A slot array's stand-ins while the backend makes it (a material library's `previewTexture`). */
  readonly previewTexture: (key: string, show: (t: THREE.Texture) => void) => THREE.Texture | null;
  /** A texture asset's stored bytes, or a slot list's assembled array's (its `slotTextureKey`). */
  readonly loadBytes: (assetId: string) => Promise<Uint8Array>;
  /** A voxel material texture's map file (the backend's, as a build ships it). */
  readonly mapBytes: (map: string, texture: string) => Promise<Uint8Array>;
  readonly materialLibrary: MaterialLibrary;
  /** The model rows and bytes the scene adapter realizes placements from (rows follow reimports). */
  readonly models: SceneAdapterModels;
  /** The sprite sheets the scene adapter draws sprites from, as last edited. */
  readonly sprites: NonNullable<SceneAdapterOptions['sprites']>;
  /** The editor's own reads of model files (pieces, colliders, thumbnails, previews). */
  readonly files: ModelFiles;
  /** What decides how an asset's placements are drawn (its version, vertex colours, default materials, images). */
  assetKey(assetId: string): string;
  /** What decides how a sheet's sprites are drawn (its record and its images' versions; '' while they are being read). */
  sheetKey(sheetId: string): string;
  /** Draw a model asset from another file than its own (null: from its own again); the caller has the view look at its assets again. */
  standIn(assetId: string, file: ModelFileBytes | null): void;
  /** Report what is resident now (a model or texture arrived). */
  report(): void;
  dispose(): void;
}

/** A layer whose mean colour is not known yet: mid grey, its height in the middle. */
const MEAN_UNKNOWN = [128, 128, 128, 128] as const;

/** One texel per layer (RGBA 0–255): a slot array as its layers' mean colours. */
function meanColourArray(colours: readonly (readonly number[])[]): THREE.DataArrayTexture {
  const data = new Uint8Array(colours.length * 4);
  colours.forEach((c, i) => data.set([c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 255], i * 4));
  const t = new THREE.DataArrayTexture(data, 1, 1, colours.length);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** A copy of exactly these bytes (the adapter keeps what it is handed). */
const ownBuffer = (b: ArrayBufferView): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export function createSceneViewAssets(o: {
  readonly client: SessionClient;
  /** Something the Scene view draws changed (a material's texture arrived, a preview attached). */
  readonly changed: () => void;
  /** What is resident after each settle, load or change (the view shows it as `data-resources`). */
  readonly onResources?: (observation: ResourceObservation) => void;
  readonly onSetBuilt?: (entityId: string, chunks: number) => void;
  readonly onFailuresChanged?: (failures: ReadonlyMap<string, { code: string; message: string }>) => void;
}): SceneViewAssets {
  const { client } = o;
  const report = (): void => o.onResources?.(resources.observe());
  const resources = createResourceManager({
    schedule: (settle) =>
      setTimeout(() => {
        settle();
        report();
      }, 0),
  });
  /** Slot arrays whose stand-ins are being asked for: the array itself is asked for once they are (their encodes queue first). */
  const slotStandIns = new Map<string, Promise<void>>();
  /** Each slot texture's mean colour as the backend answered it (by texture, version and how the array reads it). */
  const means = new Map<string, readonly number[]>();
  const meanKey = (id: string, mode: string, height: boolean): string => `${id}@${client.content.resolveVersion(id)?.version ?? 0}|${mode}|${height ? 'h' : ''}`;
  /**
   * A slot array's stand-ins while the backend makes it: for a colour array
   * at once each layer's mean colour (a constant layer's own; one not known
   * yet mid grey), then the means the backend reads, then the array at a
   * preview size. Normal and data arrays only get the preview: what a graph
   * reads without them (a flat normal, an unoccluded rough surface) is
   * neutral already, where a colour's is plain white.
   */
  const previewTexture = (key: string, show: (t: THREE.Texture) => void): THREE.Texture | null => {
    const slots = parseSlotTextureKey(key);
    if (slots === null) return null;
    const height = slots.height === true;
    const colour = slots.mode === 'color';
    const known = slots.layers.map((id) => parseFillLayer(id) ?? means.get(meanKey(id, slots.mode, height)) ?? null);
    let previewShown = false;
    const base = colour && known.some((c) => c === null)
      ? client.textureSlotBase(slots.layers, slots.mode, height).then((b) => {
          if (b === null) return;
          b.base.forEach((c, i) => {
            const id = slots.layers[i]!;
            if (parseFillLayer(id) === null) means.set(meanKey(id, slots.mode, height), c);
          });
          if (!b.final && !previewShown) show(meanColourArray(b.base));
        })
      : Promise.resolve();
    const preview = client.textureSlotPreviewBytes(slots.layers, slots.mode, height).then(async (bytes) => {
      if (bytes === null) return;
      const t = await decodeTexture(bytes);
      previewShown = true;
      show(t);
    });
    const settled = Promise.allSettled([base, preview]).then(() => undefined);
    slotStandIns.set(key, settled);
    void settled.then(() => {
      if (slotStandIns.get(key) === settled) slotStandIns.delete(key);
    });
    return colour ? meanColourArray(known.map((c) => c ?? MEAN_UNKNOWN)) : null;
  };
  const loadTexture = async (assetId: string): Promise<THREE.Texture | null> => {
    // A material's per-layer slots: the array the backend assembles from them (after its stand-ins were asked for).
    const slots = parseSlotTextureKey(assetId);
    if (slots !== null) {
      await slotStandIns.get(assetId);
      return decodeTexture(await client.textureSlotBytes(slots.layers, slots.mode, slots.height === true));
    }
    // A composed decal page array (the decal atlas's pages, as Play draws them).
    const page = parseDecalPageTextureKey(assetId);
    if (page !== null) return decodeTexture(await client.decalPageArrayBytes(page));
    // A texture the editor has not read the facts of yet is read by id first (the editor holds no whole catalog).
    await client.catalog.ensureAssets([assetId]);
    const v = client.content.resolveVersion(assetId);
    if (v === null) return null;
    const bytes = await client.assetBytes(assetId, v.version);
    // A KTX2 texture transcodes with three's Basis files next to the editor page.
    if (isKtx2(bytes)) return decodeTexture(bytes);
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const t = new THREE.Texture(bitmap as unknown as HTMLImageElement);
    t.needsUpdate = true;
    return t;
  };
  // Project materials (shared by boxes, models and instance sets).
  const materialLibrary = createMaterialLibrary({
    loadTexture,
    previewTexture,
    resources,
    onChange: () => {
      o.changed();
      report();
    },
  });
  // The Scene view's foliage stands still until its wind preview is switched on: an editing view draws on demand,
  // and swaying grass would keep it drawing every frame.
  materialLibrary.setWindHeld(true);
  /** A model asset's row as the adapter reads it (one object per version, so it compares equal while nothing changed). */
  const rows = new Map<string, SceneAdapterModelAsset>();
  const standIns = new StandIns();
  const rowOf = (assetId: string): SceneAdapterModelAsset | undefined => {
    const own = ownRow(assetId);
    return own === undefined ? undefined : standIns.rowOf(own);
  };
  const ownRow = (assetId: string): SceneAdapterModelAsset | undefined => {
    const v = client.content.resolveVersion(assetId);
    if (v === null || !DIGEST_RE.test(v.sourceDigest)) return undefined;
    const a = client.content.getAsset(assetId);
    const key = `${assetId}@${v.version}`;
    const hit = rows.get(key);
    if (hit !== undefined && hit.materials === a?.materials && hit.textures === a?.textures && hit.vertexColors === a?.vertexColors && hit.clipsFor === a?.clipsFor && hit.partFor === a?.partFor && hit.lod === a?.lod && hit.occluder === a?.occluder && hit.stamped === (isStampedModelRow(a) ? true : undefined) && hit.bounds === a?.bounds) return hit;
    const row: SceneAdapterModelAsset = {
      assetId,
      version: v.version,
      sourceDigest: v.sourceDigest,
      ...(a?.vertexColors !== undefined ? { vertexColors: a.vertexColors } : {}),
      ...(a?.materials !== undefined ? { materials: a.materials } : {}),
      ...(a?.clipsFor !== undefined ? { clipsFor: a.clipsFor } : {}),
      ...(a?.partFor !== undefined ? { partFor: a.partFor } : {}),
      ...(a?.textures !== undefined ? { textures: a.textures } : {}),
      ...(a?.lod !== undefined ? { lod: a.lod } : {}),
      ...(a?.occluder !== undefined ? { occluder: a.occluder } : {}),
      // Its static objects in a voxel world are that world's prop cells: their model is drawn to the detail reach.
      ...(isStampedModelRow(a) ? { stamped: true } : {}),
      // Its import box: an instance set of it is held to its end by size before the model is read.
      ...(a?.bounds !== undefined ? { bounds: a.bounds } : {}),
      // Every model version's distance-field file can be asked of the backend (made there when missing): static
      // placements feed the live light and the bakes with their shape and surfels, as in Play.
      bricks: true,
    };
    rows.set(key, row);
    return row;
  };
  const models: SceneAdapterModels = {
    assets: [],
    animation: [],
    liveRows: true,
    rowOf,
    findRow: async (assetId) => {
      await client.catalog.ensureAssets([assetId]);
      return rowOf(assetId);
    },
    resolveBytes: async (assetId, version) => ownBuffer(standIns.bytesOf(assetId, version) ?? (await client.assetBytes(assetId, version))),
    // Raw bytes: instance sets read them as floats, terrain tiles as their blobs.
    resolveBuffer: (digest) => client.bufferBytes(digest),
    resolveBricks: async (assetId, version) => {
      const bytes = await client.modelBricks(assetId, version);
      // A model with nothing to make a field of is lit by the probes only (no tile, its pixels read no texel).
      if (bytes === null) throw new Error(`${assetId} has no distance-field bricks`);
      return bytes;
    },
    loadTexture,
    ...(o.onSetBuilt !== undefined ? { onInstanceSetBuilt: o.onSetBuilt } : {}),
  };
  const versionOf = (assetId: string): number => client.content.resolveVersion(assetId)?.version ?? 0;
  /** A sheet once its record and its images' facts are read; the ones that are not are asked for (the view hears when they come). */
  const sheetOf = (sheetId: string): SpriteSheet | undefined => {
    const sheet = client.catalog.spriteSheet(sheetId);
    if (sheet === undefined) {
      void client.catalog.ensureResources('spritesheet', [sheetId]);
      return undefined;
    }
    const unread = spriteSheetTextures(sheet).filter((id) => client.content.getAsset(id) === undefined && !client.catalog.assetAbsent(id));
    if (unread.length === 0) return sheet;
    void client.catalog.ensureAssets(unread);
    return undefined;
  };
  /** A number for each sheet record read: an edited sheet is another one. */
  const sheetNumbers = new WeakMap<SpriteSheet, number>();
  let sheetsSeen = 0;
  const sprites: NonNullable<SceneAdapterOptions['sprites']> = { sheet: sheetOf, loadTexture, textureKey: (assetId) => `${assetId}@${versionOf(assetId)}` };
  const files = new ModelFiles({
    resolve: client.assetByteResolver(),
    resources,
    descriptorFor: (assetId) => {
      const v = client.content.resolveVersion(assetId);
      if (!v || !DIGEST_RE.test(v.sourceDigest)) return null;
      return { assetId, version: v.version, sourceDigest: v.sourceDigest, sourceByteLength: v.sourceByteLength };
    },
    ensureDescriptor: (assetId) => client.catalog.ensureAssets([assetId]),
    onChanged: () => {
      o.changed();
      report();
    },
    loadTexture,
    assetTexturesFor: (assetId) => client.content.getAsset(assetId)?.textures ?? null,
    vertexColorsFor: (assetId) => client.content.getAsset(assetId)?.vertexColors ?? 'data',
    ...(o.onFailuresChanged !== undefined ? { onFailuresChanged: o.onFailuresChanged } : {}),
  });
  /** A texture asset's stored bytes (the probe tiles' files are data, never decoded as images); a slot list's assembled array's. */
  const loadBytes = async (assetId: string): Promise<Uint8Array> => {
    const slots = parseSlotTextureKey(assetId);
    if (slots !== null) return client.textureSlotBytes(slots.layers, slots.mode, slots.height === true);
    await client.catalog.ensureAssets([assetId]);
    const v = client.content.resolveVersion(assetId);
    if (v === null) throw new Error(`${assetId} is not an asset of this project`);
    return client.assetBytes(assetId, v.version);
  };
  return {
    resources,
    loadTexture,
    previewTexture,
    loadBytes,
    mapBytes: (map, texture) => client.voxelMapBytes(texture, map),
    materialLibrary,
    models,
    sprites,
    files,
    sheetKey: (sheetId) => {
      const sheet = sheetOf(sheetId);
      if (sheet === undefined) return '';
      let n = sheetNumbers.get(sheet);
      if (n === undefined) sheetNumbers.set(sheet, (n = sheetsSeen += 1));
      return [n, ...spriteSheetTextures(sheet).map(versionOf)].join('|');
    },
    assetKey: (assetId) => {
      const row = rowOf(assetId);
      return row === undefined ? '' : JSON.stringify([row.version, row.vertexColors ?? null, row.materials ?? null, row.textures ?? null, row.clipsFor ?? null, row.partFor ?? null, row.lod ?? null, row.occluder ?? null]);
    },
    standIn: (assetId, file) => {
      const own = ownRow(assetId);
      if (own !== undefined) standIns.set(own, file);
    },
    report,
    dispose() {
      materialLibrary.dispose();
      files.dispose();
      resources.dispose();
    },
  };
}
