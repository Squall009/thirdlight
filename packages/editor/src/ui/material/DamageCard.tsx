/**
 * What a voxel material shows as it breaks, in the Inspector
 * (`voxel.damage`): the materials its cells are drawn in, from the first look
 * to the last before they are gone, each with the integrity it is worn from;
 * the cracks before them, a hole after them, how what is left ends round it
 * and what shows inside, and the rubble a broken cell leaves. A material that
 * names no look shows its kit's cracks and holes. A field left empty takes
 * the parent's (an instance) or the default, shown in its place. The edits
 * are damage-edits.ts.
 *
 * Browser-only (React).
 */
import { Fragment, type JSX } from 'react';
import type { MaterialDef } from '@thirdlight/project-model';
import { DAMAGE_EDGES, VOXEL_DAMAGE_LIMITS, type DamageEdge, type VoxelDamage } from '@thirdlight/project-model/voxel-damage';

import { damageMaterials, edgeShown, lookFits, lookRange, withCracks, withEdge, withHole, withInside, withLook, withLookFrom, withRubble, withRubbleShare } from '../../session/damage-edits';
import { NumberField } from './NumberField';

const L = VOXEL_DAMAGE_LIMITS;
const INTEGRITY = 'a built voxel’s integrity: 15 whole, 0 gone';
const whole = (v: number | undefined): number | undefined => (v === undefined ? undefined : Math.round(v));
const EDGES: Readonly<Record<DamageEdge, string>> = { square: 'square cells', ragged: 'ragged chunks', rebar: 'ragged chunks with steel bars', sheet: 'torn thin sheets' };

/** A choice among the voxel materials (one that is not among them any more is still named). */
function MaterialSelect(p: { aria: string; value: string; none: string; materials: readonly MaterialDef[]; onPick: (materialId: string) => void }): JSX.Element {
  return (
    <select className="tl-input" aria-label={p.aria} value={p.value} onChange={(e) => p.onPick(e.target.value)}>
      <option value="">{p.none}</option>
      {p.value !== '' && !p.materials.some((m) => m.materialId === p.value) && <option value={p.value}>{`${p.value} (not a voxel material)`}</option>}
      {p.materials.map((m) => (
        <option key={m.materialId} value={m.materialId}>
          {m.name}
        </option>
      ))}
    </select>
  );
}

export function DamageCard(p: { self: string; own: VoxelDamage | undefined; inherited: VoxelDamage | undefined; materials: readonly MaterialDef[]; onSet: (damage: VoxelDamage | undefined) => void }): JSX.Element {
  const { own, inherited, onSet } = p;
  const choices = damageMaterials(p.materials, p.self);
  const nameOf = (id: string): string => p.materials.find((m) => m.materialId === id)?.name ?? id;
  const looks = own?.looks ?? [];
  // Cracks and a hole are read with the looks it shows, its own or its parent's.
  const shown = own?.looks ?? inherited?.looks ?? [];
  const edge = edgeShown(own, inherited);
  const inside = inherited?.inside !== undefined ? `the parent's (${nameOf(inherited.inside)})` : shown.length > 0 ? `its first look (${nameOf(shown[0]!.material)})` : 'itself';
  const noLook = inherited?.looks !== undefined ? `— the parent's (${inherited.looks.map((l) => nameOf(l.material)).join(', ')}) —` : '— its kit’s cracks and holes —';
  return (
    <div className="tl-breaking" aria-label="breaking">
      <div className="tl-subhead">Breaking: what hits turn it into</div>
      {looks.map((l, i) => {
        const range = lookRange(own, inherited, i);
        return (
          <Fragment key={i}>
            <label className="tl-field" title="the voxel material it is drawn in from that integrity down, blended into its neighbours">
              <span className="tl-field__label">{i === 0 ? 'breaks into' : 'then into'}</span>
              <MaterialSelect aria={`voxel damage look ${i + 1}`} value={l.material} none={looks.length === 1 ? noLook : '— take this one out —'} materials={choices} onPick={(id) => onSet(withLook(own, inherited, i, id))} />
            </label>
            <label className="tl-field" title={INTEGRITY}>
              <span className="tl-field__label">from integrity</span>
              <NumberField aria={`voxel damage look ${i + 1} from integrity`} value={l.from} placeholder="" min={range.min} max={range.max} step={1} onCommit={(v) => v !== undefined && onSet(withLookFrom(own, i, Math.round(v)))} />
            </label>
          </Fragment>
        );
      })}
      {lookFits(own, inherited) && (
        <label className="tl-field" title="a voxel material it is drawn in once it is damaged, blended into its neighbours: broken concrete with its steel bare, then worse">
          <span className="tl-field__label">{looks.length === 0 ? 'breaks into' : 'then into'}</span>
          <MaterialSelect aria={`voxel damage look ${looks.length + 1}`} value="" none={looks.length === 0 ? noLook : '— nothing worse —'} materials={choices} onPick={(id) => onSet(withLook(own, inherited, looks.length, id))} />
        </label>
      )}
      {shown.length > 0 && (
        <>
          <label className="tl-field" title={`cracks show on it from that integrity down to the first of those, 0: none (${INTEGRITY})`}>
            <span className="tl-field__label">cracks from integrity</span>
            <NumberField aria="voxel damage cracks from integrity" value={own?.cracks} placeholder={String(inherited?.cracks ?? L.cracksDefault)} min={0} max={L.integrityMax} step={1} onCommit={(v) => onSet(withCracks(own, inherited, whole(v)))} />
          </label>
          <label className="tl-field" title={`${edge === 'square' ? 'it is not drawn' : 'hardly anything is left of it'} from that integrity down, though it still stands, 0: never (${INTEGRITY})`}>
            <span className="tl-field__label">hole from integrity</span>
            <NumberField aria="voxel damage hole from integrity" value={own?.hole} placeholder={String(inherited?.hole ?? 0)} min={0} max={shown.at(-1)!.from - 1} step={1} onCommit={(v) => onSet(withHole(own, whole(v)))} />
          </label>
        </>
      )}
      <label className="tl-field" title="how what is left of it ends round a hole: as whole cells, cut along ragged chunks with or without its steel, or as torn thin sheets with a hollow between them (sheet metal)">
        <span className="tl-field__label">broken edge</span>
        <select className="tl-input" aria-label="voxel damage edge" value={own?.edge ?? ''} onChange={(e) => onSet(withEdge(own, DAMAGE_EDGES.find((k) => k === e.target.value)))}>
          <option value="">{`— ${EDGES[edgeShown(own?.looks === undefined ? undefined : { looks: own.looks }, inherited)]}${inherited?.edge !== undefined ? " (the parent's)" : ''} —`}</option>
          {DAMAGE_EDGES.map((k) => (
            <option key={k} value={k}>
              {EDGES[k]}
            </option>
          ))}
        </select>
      </label>
      {edge !== 'square' && (
        <label className="tl-field" title="the voxel material its broken faces, or the backs of its torn sheets, show: what it is made of">
          <span className="tl-field__label">inside</span>
          <MaterialSelect aria="voxel damage inside" value={own?.inside ?? ''} none={`— ${inside} —`} materials={choices} onPick={(id) => onSet(withInside(own, id))} />
        </label>
      )}
      <label className="tl-field" title="the ground that lies there once a hit has broken it">
        <span className="tl-field__label">rubble</span>
        <MaterialSelect aria="voxel damage rubble" value={own?.rubble?.material ?? ''} none={inherited?.rubble !== undefined ? `— the parent's (${nameOf(inherited.rubble.material)}) —` : '— none —'} materials={choices} onPick={(id) => onSet(withRubble(own, id))} />
      </label>
      {own?.rubble !== undefined && (
        <label className="tl-field" title="how much of what breaks lies as rubble, 0 to 1">
          <span className="tl-field__label">rubble share</span>
          <NumberField aria="voxel damage rubble share" value={own.rubble.share} placeholder={String(L.rubbleShareDefault)} min={0} max={1} step={0.05} onCommit={(v) => onSet(withRubbleShare(own, v))} />
        </label>
      )}
    </div>
  );
}
