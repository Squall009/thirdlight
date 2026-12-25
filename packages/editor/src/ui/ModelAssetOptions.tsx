/**
 * A model asset's options in the Assets tab's side panel: the rig an
 * animation-only file's clips play on, the rig a part is worn on, the default materials of every
 * placement, and its Stamp section (the two voxel materials its stamped
 * cells carry). Each change is one `setAssetOptions` command (one undo).
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';
import type { MaterialDef, ModelVoxelStamp } from '@thirdlight/project-model';

import type { AssetView } from '../session/content-projection';
import { ClipsForField } from './ClipsForField';
import { PartForField } from './PartForField';
import { MaterialMappingEditor } from './material/MaterialInspector';
import { withEntry } from '../session/edit-selection';
import { stampCleared, stampMaterialOptions, withStampMaterial } from '../session/model-stamp-edits';

export function ModelAssetOptions(p: {
  asset: AssetView;
  materials: readonly MaterialDef[];
  /** The model file's own material names. */
  sourceMaterials: readonly string[];
  missingBones: (clipAssetId: string, rigAssetId: string) => Promise<string[] | null>;
  onClipsFor: (rig: string | null) => void;
  /** Mark the model a part of a rig (null: not a part); resolves to the refusal to show. */
  onPartFor: (rig: string | null) => Promise<string | null>;
  onMaterials: (mapping: Record<string, string> | null) => void;
  /** Import the model's file again with "extract textures" on or off. */
  onReimportExtract?: (path: string, extract: boolean) => void;
  /** The model's stamp materials set (null: cleared); absent: the section is not shown. */
  onStamp?: (args: { assetId: string; voxelStamp: ModelVoxelStamp | null }) => void;
}): JSX.Element {
  return (
    <>
      <ExtractTexturesField asset={p.asset} {...(p.onReimportExtract !== undefined ? { onReimport: p.onReimportExtract } : {})} />
      <ClipsForField
        assetId={p.asset.assetId}
        clipsFor={p.asset.clipsFor ?? null}
        onChange={p.onClipsFor}
        missingBones={p.missingBones}
      />
      <PartForField assetId={p.asset.assetId} partFor={p.asset.partFor ?? null} onChange={p.onPartFor} />
      <MaterialMappingEditor label="Default materials (every placement)" sourceNames={p.sourceMaterials} mapping={p.asset.materials ?? null} materials={p.materials} onChange={(slot, id) => p.onMaterials(withEntry(p.asset.materials, [slot], id) as Record<string, string> | null)} />
      {p.onStamp !== undefined && <StampSection asset={p.asset} materials={p.materials} onStamp={p.onStamp} />}
    </>
  );
}

/**
 * The Stamp section: what a stamped object of this model writes into a voxel
 * world's cells. Its whole cells (where its `_COL` parts stand: a trunk, a
 * rock) collide, block walkers and stop light; its partly covered cells (its
 * leaves) let light through by their share. Each carries one of two voxel
 * materials, which is also its colour in the far field. Which objects are
 * stamped is each object's: marked Static, unless its model component's
 * stamp is off.
 */
function StampSection(p: { asset: AssetView; materials: readonly MaterialDef[]; onStamp: (args: { assetId: string; voxelStamp: ModelVoxelStamp | null }) => void }): JSX.Element {
  const options = stampMaterialOptions(p.materials);
  const v = p.asset.voxelStamp;
  const pick = (part: 'solid' | 'cover', label: string, hint: string): JSX.Element => (
    <label className="tl-field" title={hint}>
      <span className="tl-field__label">{label}</span>
      <select
        className="tl-input"
        aria-label={`stamp ${part} material`}
        value={v?.[part] === undefined ? '' : String(v[part])}
        onChange={(e) => {
          const args = withStampMaterial(p.asset.assetId, v, part, e.target.value === '' ? null : Number(e.target.value));
          if (args !== null) p.onStamp(args);
        }}
      >
        <option value="">{v === undefined ? 'made on its first stamp' : 'none'}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name} · {o.id}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="tl-inspector__section" aria-label="model stamp" data-stamp={v === undefined ? '' : JSON.stringify(v)}>
      <div className="tl-subhead">Stamp</div>
      <p className="tl-hint">An object of this model marked Static is stamped into the voxel world it stands in (turn it off on the object: its model's stamp). Its whole cells, from its collision parts, collide, block walkers and stop light; its partly covered cells, its leaves, let light through by their share. Beyond the world's detail reach its cells are drawn in place of the model.</p>
      {pick('solid', 'whole cells', 'The voxel material of the whole cells (a trunk, a rock): its colour in the far field.')}
      {pick('cover', 'partial cells', 'The voxel material of the partly covered cells (leaves): its colour in the far field.')}
      {v !== undefined && (
        <button
          type="button"
          className="tl-btn tl-btn--small"
          aria-label="clear the stamp materials"
          title="Name no material: the next stamp of the model makes two plain ones from its colours."
          onClick={() => {
            const args = stampCleared(p.asset.assetId, v);
            if (args !== null) p.onStamp(args);
          }}
        >
          clear
        </button>
      )}
    </section>
  );
}

/**
 * The model's "extract textures" import setting and the texture assets its
 * images became. Changing the setting takes a re-import of the file (Unity's
 * Apply, Godot's Reimport), so an existing model never changes on its own.
 */
function ExtractTexturesField(p: { asset: AssetView; onReimport?: (path: string, extract: boolean) => void }): JSX.Element {
  const on = p.asset.extractTextures === true;
  const [want, setWant] = useState(on);
  const textures = Object.entries(p.asset.textures ?? {});
  const file = p.asset.convertedFrom?.format === 'glb' ? p.asset.convertedFrom.sourcePath : p.asset.convertedFrom === undefined ? p.asset.sourcePath : undefined;
  return (
    <div className="tl-field" data-extract-textures={on ? 'on' : 'off'}>
      <label className="tl-field tl-field--inline" title="The model file's images become texture assets next to it (PNG and JPEG encoded to KTX2 with mipmaps), counted and streamed like any texture. Off: they stay inside the file.">
        <input type="checkbox" aria-label="extract textures" checked={want} onChange={(e) => setWant(e.target.checked)} />
        <span className="tl-field__label">extract textures</span>
      </label>
      {want !== on && file !== undefined && p.onReimport !== undefined && (
        <button className="tl-btn tl-btn--small" onClick={() => p.onReimport?.(file, want)} title="Import the model's file again with this setting">
          reimport
        </button>
      )}
      {textures.length > 0 && (
        <ul className="tl-list" aria-label="extracted textures">
          {textures.map(([image, id]) => (
            <li key={image} data-texture-asset={id}>
              image {image} → {id}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
