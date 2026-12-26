/**
 * The Project tab: the project window (folders, every asset, resource and
 * scene, search, moves, the Create menu; ui/project/ProjectWindow.tsx) and
 * the import flow's job/failure/cancel status. The chosen item shows in the
 * one Inspector (ui/project/ItemInspector.tsx), not here.
 *
 * Display + intent only: every action issues the typed backend command / route
 * through the session client (the sole mutation path).
 *
 * Browser-only (React).
 */
import { useRef, useState, type JSX, type ReactNode } from 'react';
import { IMPORT_EXTENSIONS } from '@thirdlight/project-model/limits';
import type { ProjectItem } from '../session/project-items';
import type { AssetImportState } from '../session/asset-browser';
import type { TileThumbnails } from '../viewport/thumbnails';
import { useAssetSummaries, useCatalog } from './catalog/catalog-context';
import type { AnimationRoleKey } from '@thirdlight/project-model';
import { TexturePackForm, type PackOutcome, type PackRequest } from './TexturePackForm';
import type { LoadingNameActions } from './useLoadingNames';
import { ProjectWindow } from './project/ProjectWindow';
import { useStudioModel } from './studio/studio-context';
import type { ProjectCommands } from './project/useProjectCommands';
import type { ImportSettings } from './useAssetImport';
import type { ItemActions } from './project/useItemActions';
import type { ProjectAsk } from './project/useProjectAsk';

interface Props {
  importState: AssetImportState;
  selectedAssetId: string | null;
  onRefresh: () => void;
  onSelect: (assetId: string) => void;
  onImport: (file: File) => void;
  onReimport: (file: File) => void;
  /** A folder project: files can be imported from the game folder in place. */
  folderImport: boolean;
  onImportFromFolder: () => void;
  onReimportFromFolder: () => void;
  onPublish: () => void;
  onCancel: () => void;
  onDiscard: () => void;
  /** The animated-reimport mapping for a pending model
   * reimport (`null` when the pending publish has no obligation). */
  roleMapping: { clipNames: string[]; referencingEntityIds: string[] } | null;
  roleEntity: string;
  roleDraft: Record<AnimationRoleKey, string>;
  onRoleEntityChange: (id: string) => void;
  onRoleDraftChange: (roles: Record<AnimationRoleKey, string>) => void;
  /** The tile pictures (from the import cache). */
  thumbnails: TileThumbnails | null;
  /** The pieces of the selected model file, read when it was selected (a file with 2+ pieces expands into piece tiles). */
  pieces: { assetId: string; list: readonly { name: string }[] } | null;
  /** How new files are imported: a PNG/JPEG texture as is or encoded to KTX2; a model's images extracted into texture assets or kept inside. */
  importSettings?: ImportSettings;
  /** Pack a KTX2 texture (array) from texture assets; resolves to an error or what was re-encoded. */
  onPackTexture?: (req: PackRequest) => Promise<PackOutcome>;
  /** The folder controls (where uploads land, folder import) below the import buttons. */
  importExtra?: ReactNode;
  /** Labels on a multi-selection (one item's address and labels are in the Inspector). */
  loading?: LoadingNameActions;
  /** The project window's folder (null: All assets); new items and uploads go into it. */
  folder: string | null;
  onFolder: (folder: string | null) => void;
  /** Open an item's editor (a double-click). */
  onOpenItem: (item: ProjectItem) => void;
  /** Show an item in the Inspector (a click). */
  onInspect: (item: ProjectItem) => void;
  /** The Create menu, deletes. */
  actions?: ItemActions;
  /** What the project window is asked to show (a search, an item in its folder); it says when it took it. */
  ask: ProjectAsk | null;
  onAsked: () => void;
  /** Moves, folder renames and new folders. */
  projectCommands: ProjectCommands;
}

const BUSY = new Set(['staging', 'uploading', 'inspecting', 'publishing']);
/** The file picker's filter: the extensions an import takes, and their media types for pickers that filter by type. */
const IMPORT_ACCEPT = [...Object.keys(IMPORT_EXTENSIONS), 'model/gltf-binary', 'audio/wav', 'image/png', 'image/jpeg', 'image/webp', 'audio/ogg', 'audio/mpeg', 'audio/flac', 'font/ttf', 'font/otf', 'font/woff2', 'font/woff'].join(',');

export function AssetBrowser(p: Props): JSX.Element {
  const studio = useStudioModel();
  const importInput = useRef<HTMLInputElement | null>(null);
  const reimportInput = useRef<HTMLInputElement | null>(null);
  const catalog = useCatalog();
  const [selected] = useAssetSummaries(p.selectedAssetId !== null ? [p.selectedAssetId] : []);
  const [packing, setPacking] = useState(false);
  // The publish is disabled until the role mapping is
  // complete (every role bound + the entity chosen) — the command would be
  // `field_missing` / stage-3 refused otherwise.
  const roleIncomplete =
    p.roleMapping !== null &&
    ((['idle', 'run', 'airborne'] as AnimationRoleKey[]).some((k) => p.roleDraft[k].trim() === '') ||
      !p.roleMapping.referencingEntityIds.includes(p.roleEntity));
  const roleMapping = p.roleMapping !== null && p.importState.phase === 'proposed' ? p.roleMapping : null;

  return (
    <div className="tl-panel tl-assets">
      <div className="tl-panel__title">
        Assets
        <button className="tl-btn tl-btn--small" onClick={p.onRefresh} title="Read the project index again">
          refresh
        </button>
      </div>

      <div className="tl-assets__body">
      <div className="tl-assets__main">
      <ProjectWindow
        folder={p.folder}
        onFolder={p.onFolder}
        selectedAssetId={p.selectedAssetId}
        onSelectAsset={p.onSelect}
        onInspect={p.onInspect}
        ask={p.ask}
        onAsked={p.onAsked}
        onOpen={p.onOpenItem}
        commands={p.projectCommands}
        {...(p.actions !== undefined ? { actions: p.actions } : {})}
        {...(p.loading !== undefined ? { loading: p.loading } : {})}
        thumbnails={p.thumbnails}
        pieces={p.pieces}
        fileName={(id) => catalog.asset(id)?.displayName ?? id}
      />

      <div className="tl-assets__actions">
        <input
          ref={importInput}
          className="tl-assets__file"
          type="file"
          accept={IMPORT_ACCEPT}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) p.onImport(f);
            e.target.value = '';
          }}
        />
        <button className="tl-btn" disabled={BUSY.has(p.importState.phase)} onClick={() => importInput.current?.click()} title="Stage + inspect + publish a new model (.glb, or .fbx converted by Blender), audio of any length (.wav/.ogg/.opus/.mp3/.flac), texture (.png/.jpg/.webp) or font (.ttf/.otf/.woff2/.woff) asset">
          import…
        </button>
        <input
          ref={reimportInput}
          className="tl-assets__file"
          type="file"
          accept={IMPORT_ACCEPT}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) p.onReimport(f);
            e.target.value = '';
          }}
        />
        <button
          className="tl-btn"
          disabled={!selected || BUSY.has(p.importState.phase)}
          onClick={() => reimportInput.current?.click()}
          title="Import other bytes for the selected asset: its file in the game folder is replaced (one undo puts it back)"
        >
          reimport…
        </button>
        {p.importSettings !== undefined && (
          <label className="tl-field tl-field--inline" title="A new model's images become texture assets next to it (in <model>_textures/, PNG and JPEG encoded to KTX2 with mipmaps), counted and streamed like any texture; off: they stay inside the model file. An existing model keeps its own setting (change it in its inspector).">
            <input type="checkbox" aria-label="extract model textures" checked={p.importSettings.extractTextures} onChange={(e) => p.importSettings?.setExtractTextures(e.target.checked)} />
            <span className="tl-field__label">extract model textures</span>
          </label>
        )}
        {p.importSettings !== undefined && (
          <label className="tl-field tl-field--inline" title="How a PNG or JPEG texture is imported: as is, or encoded to KTX2 with mipmaps — colour art as ETC1S (small), normal maps as UASTC (precise, linear). A KTX2 stays compressed on the GPU.">
            <span className="tl-field__label">textures</span>
            <select className="tl-input tl-input--small" aria-label="texture import encoding" value={p.importSettings.textureEncoding} onChange={(e) => p.importSettings?.setTextureEncoding(e.target.value as 'none' | 'color' | 'normal' | 'data')}>
              <option value="none">keep the image</option>
              <option value="color">KTX2 colour (ETC1S)</option>
              <option value="normal">KTX2 normal map (UASTC)</option>
              <option value="data">KTX2 data (UASTC, linear)</option>
            </select>
          </label>
        )}
        {p.onPackTexture !== undefined && (
          <button className="tl-btn" aria-pressed={packing} onClick={() => setPacking((v) => !v)} title="Pack channels of PNG/JPEG textures into one KTX2 texture — several layers make a texture array (a painted terrain's layers)">
            pack texture…
          </button>
        )}
        {studio !== null && (
          <button className="tl-btn" onClick={() => studio.shelf.show(true)} title="Pick something that is saved in Thirdlight Studio and bring it into the project">
            from Studio…
          </button>
        )}
        {p.folderImport && (
          <>
            <button className="tl-btn" disabled={BUSY.has(p.importState.phase)} onClick={p.onImportFromFolder} title="Pick a .glb/.fbx/.wav/.png/.jpg/.webp/.ogg/.mp3 in the game folder; files are referenced where they are, an .fbx is converted to glTF">
              from project folder…
            </button>
            <button
              className="tl-btn"
              disabled={!selected || BUSY.has(p.importState.phase)}
              onClick={p.onReimportFromFolder}
              title="Use another file in the game folder for the selected asset (undoable)"
            >
              reimport from folder…
            </button>
          </>
        )}
      </div>

      {p.importExtra}

      {packing && p.onPackTexture !== undefined && <TexturePackForm onPack={p.onPackTexture} onClose={() => setPacking(false)} />}

      <div className={`tl-assets__status tl-assets__status--${p.importState.phase}`}>
        <span>import: {p.importState.phase}</span>
        {p.importState.phase === 'uploading' && (
          <span>
            {' '}
            {p.importState.bytesSent}/{p.importState.totalBytes} B
          </span>
        )}
        {p.importState.job && <span> job: {p.importState.job.state}</span>}
        {p.importState.error && (
          <div className="tl-assets__error" title={p.importState.error.message}>
            {p.importState.error.code}
          </div>
        )}
        <div className="tl-assets__row">
          <button className="tl-btn tl-btn--small" disabled={p.importState.phase !== 'proposed' || roleIncomplete} onClick={p.onPublish} title={roleIncomplete ? 'Choose the animation role mapping first (an animated re-import is all-or-nothing)' : 'Commit the validated proposal as one publishAsset command'}>
            publish
          </button>
          <button className="tl-btn tl-btn--small" disabled={!BUSY.has(p.importState.phase)} onClick={p.onCancel} title="Cancel: no command is sent">
            cancel
          </button>
          <button className="tl-btn tl-btn--small" onClick={p.onDiscard} title="Discard the staged bytes">
            discard
          </button>
        </div>
        {roleMapping !== null && (
          <div className="tl-asset__roles">
            <div className="tl-subhead">Animation mapping (required — the reimport is all-or-nothing)</div>
            <p className="tl-note">
              {roleMapping.referencingEntityIds.length} entit{roleMapping.referencingEntityIds.length === 1 ? 'y' : 'ies'} reference this asset's animation. The publish moves the selected entity's full profile to the NEW version with these bindings (one undo restores both); a rejected reimport keeps the old version AND the old component.
            </p>
            <label className="tl-field">
              <span className="tl-field__label">entity to re-map</span>
              <select className="tl-input" value={p.roleEntity} onChange={(e) => p.onRoleEntityChange(e.target.value)}>
                {roleMapping.referencingEntityIds.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
            {(['idle', 'run', 'airborne'] as AnimationRoleKey[]).map((k) => (
              <label className="tl-field" key={k}>
                <span className="tl-field__label">{k}</span>
                <select className="tl-input" value={p.roleDraft[k]} onChange={(e) => p.onRoleDraftChange({ ...p.roleDraft, [k]: e.target.value })}>
                  <option value="">— choose the clip (required) —</option>
                  {roleMapping.clipNames.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <p className="tl-note">Clip names come from the just-inspected bytes (clipIndex = their index in that list — the play-time range/mismatch checks then pass by construction).</p>
          </div>
        )}
      </div>
      </div>

      </div>
    </div>
  );
}
