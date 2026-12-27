/**
 * A material's voxel use in the Inspector: whether and how the record is
 * also a voxel material (its voxel id, use, kit, tile and relief depth, a
 * gas's colour and full density, what a character may hold of it:
 * ClimbCard.tsx, what it shows as it breaks: DamageCard.tsx),
 * the badges of what it can be used for, for ground and construction
 * the Dressing card (what grows on it: DressingCard.tsx), and for a liquid
 * the Fluid card (its preset, its fluid block, its look: FluidCard.tsx). Every change is one
 * `setMaterial` (committed on release), so each is one undo; the backend's
 * refusals (a voxel id another material has, a kit the project lacks) show
 * as every material refusal does.
 *
 * An instance is a voxel variant when it has a voxel part of its own: its
 * own id (the id is never inherited), the rest its parent's unless it sets
 * them. Texture sets per surface (wall, floor, ceiling) are named on the
 * record by MCP and drawn once voxel texture arrays are; this section shows
 * how many it names.
 *
 * Browser-only (React).
 */
import { freeVoxelId } from '@thirdlight/project-model/voxel-materials';
import { createContext, useContext, type JSX } from 'react';
import type { MaterialDef } from '@thirdlight/project-model';
import { materialBadges, VOXEL_MATERIAL_LIMITS, VOXEL_MATERIAL_USES, voxelGasLook, voxelTileMetresDefault, voxelUseTakesKit, type MaterialVoxel, type VoxelGasLook, type VoxelMaterialUse } from '@thirdlight/project-model/voxel-materials';
import { voxelUseTakesDressing } from '../../session/dressing-edits';
import { RefPicker } from '../catalog/RefPicker';
import { ClimbCard } from './ClimbCard';
import { DamageCard } from './DamageCard';
import { DressingCard } from './DressingCard';
import { FluidCard } from './FluidCard';
import { NumberField } from './NumberField';

/** What each badge says (the material library's tile shows the same). */
export const BADGE_TITLES: Readonly<Record<string, string>> = {
  mesh: 'draws on meshes (props, characters, kit pieces)',
  voxel: 'a voxel material: voxel tools list it',
  kit: "its voxel edges draw a kit's detail pieces",
  liquid: 'a liquid',
  decal: 'a decal',
  graph: 'a node graph that compiles its own shader',
};

/** A material's badges as tags. */
export function MaterialBadges(p: { badges: readonly string[] }): JSX.Element {
  return (
    <span className="tl-material-badges" aria-label="material badges">
      {p.badges.map((b) => (
        <span key={b} className="tl-tag" data-badge={b} title={BADGE_TITLES[b] ?? b}>
          {b}
        </span>
      ))}
    </span>
  );
}

export { freeVoxelId };

/** Asks the material ids the project's worlds' cells hold, so a new voxel material skips them (absent: none known). */
export const HeldVoxelIdsContext = createContext<(() => Promise<ReadonlySet<number>>) | null>(null);

/**
 * The voxel section of a material (or instance) record. `resolved`: the record with its chain folded in (what it
 * draws as: its badges); `parent`: an instance's parent resolved (what a variant inherits, shown as placeholders).
 */
export function MaterialVoxelSection(p: { material: MaterialDef; resolved: MaterialDef; parent: MaterialDef | null; materials: readonly MaterialDef[]; onSave: (m: MaterialDef) => void }): JSX.Element {
  const m = p.material;
  const own = m.voxel;
  const instance = m.instanceOf !== undefined;
  const inherited = p.parent?.voxel;
  const L = VOXEL_MATERIAL_LIMITS;
  const held = useContext(HeldVoxelIdsContext);
  const save = (voxel: MaterialVoxel | undefined): void => {
    const { voxel: _old, ...rest } = m;
    p.onSave(voxel === undefined ? rest : { ...rest, voxel });
  };
  const set = (patch: Partial<MaterialVoxel>): void => {
    if (own === undefined) return;
    const next: MaterialVoxel = { ...own, ...patch };
    for (const k of Object.keys(patch) as (keyof MaterialVoxel)[]) if (patch[k] === undefined) delete next[k];
    save(next);
  };
  /** The gas look with `patch` over it (a field set to undefined is left out; an empty look leaves the record). */
  const setGas = (patch: Partial<VoxelGasLook>): void => {
    const next: VoxelGasLook = { ...own?.gas, ...patch };
    for (const k of Object.keys(patch) as (keyof VoxelGasLook)[]) if (patch[k] === undefined) delete next[k];
    set({ gas: Object.keys(next).length > 0 ? next : undefined });
  };
  const use = own?.use;
  const shownUse: VoxelMaterialUse | undefined = own?.use ?? (own !== undefined ? inherited?.use : undefined);
  const surfaces = Object.keys(own?.surfaces ?? {}).length;
  return (
    <div className="tl-material-voxel" aria-label="voxel use">
      <div className="tl-subhead">Voxel use</div>
      <div className="tl-field">
        <span className="tl-field__label">badges</span>
        <MaterialBadges badges={materialBadges(p.resolved)} />
      </div>
      <label className="tl-field">
        <span className="tl-field__label">{instance ? 'voxel variant' : 'voxel use'}</span>
        <select
          className="tl-input"
          aria-label="voxel use"
          value={own === undefined ? '' : (use ?? 'inherit')}
          onChange={(e) => {
            const v = e.target.value;
            if (v === '') return save(undefined);
            void (async () => {
              const id = own?.id ?? freeVoxelId(p.materials, await held?.());
              if (id === null) return;
              if (v === 'inherit') {
                const { use: _u, ...rest } = own ?? { id };
                return save({ ...rest, id });
              }
              save({ ...(own ?? { id }), use: v as VoxelMaterialUse });
            })();
          }}
        >
          <option value="">{instance ? '— not a voxel variant (mesh only) —' : '— none (meshes only) —'}</option>
          {instance && <option value="inherit">{`a variant: the parent's use${inherited?.use !== undefined ? ` (${inherited.use})` : ''}`}</option>}
          {VOXEL_MATERIAL_USES.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      </label>
      {own !== undefined && (
        <>
          <label className="tl-field">
            <span className="tl-field__label">voxel id</span>
            <NumberField aria="voxel id" value={own.id} placeholder="" min={L.idMin} max={L.idMax} step={1} onCommit={(v) => v !== undefined && Number.isInteger(v) && set({ id: v })} />
          </label>
          {(shownUse === undefined || voxelUseTakesKit(shownUse)) && (
            <label className="tl-field">
              <span className="tl-field__label">kit</span>
              <RefPicker aria="voxel kit" kinds={['voxelkit']} value={own.kit ?? ''} none={instance && inherited?.kit !== undefined && own.kit === undefined ? `— the parent's (${inherited.kit}) —` : '— no kit (plain faces) —'} onPick={(id) => set({ kit: id === '' ? undefined : id })} />
            </label>
          )}
          <label className="tl-field">
            <span className="tl-field__label">tile metres</span>
            <NumberField aria="voxel tile metres" value={own.tileMetres} placeholder={String(inherited?.tileMetres ?? (shownUse !== undefined ? voxelTileMetresDefault(shownUse) : ''))} min={L.tileMetresMin} max={L.tileMetresMax} step={0.5} onCommit={(v) => set({ tileMetres: v })} />
          </label>
          <label className="tl-field">
            <span className="tl-field__label">height depth m</span>
            <NumberField aria="voxel height depth" value={own.heightDepth} placeholder={String(inherited?.heightDepth ?? L.heightDepthDefault)} min={0} max={L.heightDepthMax} step={0.005} onCommit={(v) => set({ heightDepth: v })} />
          </label>
          <label className="tl-field">
            <span className="tl-field__label">blend m</span>
            <NumberField aria="voxel blend metres" value={own.blendMetres} placeholder={inherited?.blendMetres !== undefined ? String(inherited.blendMetres) : 'world'} min={0} max={L.blendMetresMax} step={0.05} onCommit={(v) => set({ blendMetres: v })} />
          </label>
          {(shownUse === undefined || voxelUseTakesKit(shownUse)) && (
            <>
              <ClimbCard own={own.climb} inherited={inherited?.climb} onSet={(climb) => set({ climb })} />
              <DamageCard self={m.materialId} own={own.damage} inherited={inherited?.damage} materials={p.materials} onSet={(damage) => set({ damage })} />
            </>
          )}
          {shownUse === 'gas' && (
            <>
              <label className="tl-field">
                <span className="tl-field__label">gas colour</span>
                <input type="color" aria-label="voxel gas colour" value={own.gas?.color ?? voxelGasLook(inherited).color} onChange={(e) => setGas({ color: e.target.value.toLowerCase() })} />
              </label>
              <label className="tl-field">
                <span className="tl-field__label">full density /m</span>
                <NumberField aria="voxel gas density" value={own.gas?.density} placeholder={String(voxelGasLook(inherited).density)} min={0} max={L.gasDensityMax} step={0.01} onCommit={(v) => setGas({ density: v })} />
              </label>
              <label className="tl-field" title="0 the flat colour, 1 drawn wholly by the light that reaches it (dark at night)">
                <span className="tl-field__label">Lit</span>
                <NumberField aria="voxel gas lit" value={own.gas?.lit} placeholder={String(voxelGasLook(inherited).lit)} min={0} max={1} step={0.05} onCommit={(v) => setGas({ lit: v })} />
              </label>
              <label className="tl-field" title="light it gives off in its own colour, a multiple of the colour">
                <span className="tl-field__label">Glow</span>
                <NumberField aria="voxel gas glow" value={own.gas?.glow} placeholder={String(voxelGasLook(inherited).glow)} min={0} max={L.gasGlowMax} step={0.05} onCommit={(v) => setGas({ glow: v })} />
              </label>
              <label className="tl-field" title="metres: the size of the detail noise that breaks up its density (empty: smooth)">
                <span className="tl-field__label">Wisp size</span>
                <NumberField aria="voxel gas wisp size" value={own.gas?.noiseMetres} placeholder={String(voxelGasLook(inherited).noiseMetres ?? 'smooth')} min={L.gasNoiseMetresMin} max={L.gasNoiseMetresMax} step={0.5} onCommit={(v) => setGas({ noiseMetres: v })} />
              </label>
              <label className="tl-field" title="a subject's passage thins it">
                <span className="tl-field__label">Interactive</span>
                <input type="checkbox" aria-label="voxel gas interactive" checked={own.gas?.interactive ?? voxelGasLook(inherited).interactive} onChange={(e) => setGas({ interactive: e.target.checked })} />
              </label>
              <label className="tl-field" title="seconds a cleared spot takes to fill back (read while interactive)">
                <span className="tl-field__label">Regrow time</span>
                <NumberField aria="voxel gas regrow time" value={own.gas?.regrowSeconds} placeholder={String(voxelGasLook(inherited).regrowSeconds)} min={L.gasRegrowSecondsMin} max={L.gasRegrowSecondsMax} step={0.5} onCommit={(v) => setGas({ regrowSeconds: v })} />
              </label>
            </>
          )}
          {shownUse === 'liquid' && <FluidCard material={m} resolved={p.resolved} materials={p.materials} onSave={p.onSave} />}
          {(shownUse === undefined || voxelUseTakesDressing(shownUse)) && <DressingCard material={m} inherited={inherited?.dressing} materials={p.materials} onSave={p.onSave} />}
          <p className="tl-hint">
            {surfaces === 0 ? 'Wall, floor and ceiling draw with the material’s own look.' : `${surfaces} surface texture set${surfaces === 1 ? '' : 's'} named (wall, floor, ceiling).`} The colour above tints its voxels.
          </p>
        </>
      )}
    </div>
  );
}
