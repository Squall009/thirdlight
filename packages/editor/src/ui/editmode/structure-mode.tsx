/**
 * The structure editor: a `voxelStructure` object's edit mode, on the live
 * Scene view in the shell every editor shares. Its rail:
 *
 * - **Shape**: the handles on the structure's own grid (corners, edges, the
 *   storey arrow over the roof, the turn knob), Extend (draw a wing as
 *   another polygon), and the structure's settings (`StructureFields`: the
 *   numbers, the roof, a material a part, what it holds and the edits the
 *   last regenerate could not keep).
 * - **Hand edits**: Dig, Add and Paint with the voxel brush every voxel
 *   editor uses (`viewport/voxel-brush-tool.ts`; its size, a box or a ball)
 *   on the structure's own cells; Add writes the role and material picked,
 *   Paint a material, each cell keeping its role. The fog brush (Fog at a
 *   density, Erase, Smooth) and Fill (fog flooded from a room's floor to a
 *   level) write the structure's own fog into its open cells: world fog
 *   does not draw inside a structure (`session/structure-hand.ts`).
 * - **Openings**: a door or window size (or cells), a ghost of it on the
 *   wall under the pointer and a click to place it; a click on an opening
 *   selects it (its handle moves it along its wall, Delete removes it); the
 *   openings listed with their props, the selected one's size, prop (the
 *   project's models that fit it) and glass flag (`OpeningsPanel`).
 * - **Stairs**: on a storey's floor, a drag from a flight's foot toward its
 *   head draws it (its ghost red where the generator refuses it); a click
 *   on a flight selects it, a drag moves it, Delete removes it; the flights
 *   listed (`StairsPanel`).
 *
 * Every edit is an existing command (the structure tool, `useStructureTools`;
 * the voxel brush, `useVoxelBrush`).
 * The view draws the structure with its world's ground round it (voxel
 * worlds are not objects the isolation hides; other objects are), its own
 * grid faint under it; a misfit picked in the list is framed and marked.
 *
 * Browser-only (React).
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { BUILDING_GENERATOR, GridFrame, SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M } from '@thirdlight/voxel';

import { brushStore, type BrushStore } from '../../session/brush';
import type { ProjectedEntity } from '../../session/projection';
import { ADD_ROLES, definitionOf, misfitSummary, type StructureValue } from '../../session/structure-shape';
import { handWritesFog, structureHandArming, type StructureHandKind } from '../../session/structure-hand';
import { VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS } from '../../session/voxel-brush';
import { densityPercent, pickedEntry } from '../../session/world-mode';
import { FILL_LEVEL_STEP_M } from '../../session/voxel-fill';
import { SliderField } from '../brush/SliderField';
import type { StructureToolKind } from '../../viewport/structure-tool';
import { useBrush } from '../brush/useBrush';
import { StructureFields } from '../structure/StructureFields';
import { OpeningSizePicker, OpeningsList, shapeOf, type OpeningSizeChoice } from '../structure/OpeningsPanel';
import { StairStoreyPicker, StairsList } from '../structure/StairsPanel';
import type { OpeningShape } from '../../session/structure-openings';
import { brushPanels } from './brush-panels';
import { Section, Segmented } from './controls';
import { EditPanels } from './docks';
import { useEditStatus } from './edit-status';
import { useToolArmed } from './edit-tool';
import type { EditModeView, ObjectEditModeKind } from './modes';
import { ToolGrid } from './ToolGrid';
import { Toast } from './Banner';

const valueOf = (e: ProjectedEntity): StructureValue | undefined => e.components['voxelStructure'] as StructureValue | undefined;

const SHAPE_TOOLS = [
  { id: 'shape', label: 'Shape', glyph: 'select', key: 'S', hint: 'Drag a corner or an edge (0.5 m steps), the arrow over the roof (storeys) or the knob on the ring (turn, 15° steps; Shift: free).' },
  { id: 'extend', label: 'Extend', glyph: 'plus', key: 'E', hint: 'Drag a rectangle on the floor: a wing (another polygon) joined to the building.' },
] as const;

const HAND_TOOLS = [
  { id: 'dig', label: 'Dig', glyph: 'erase', key: 'D', hint: 'Drag over the structure to take its cells out (a window, a hole).' },
  { id: 'add', label: 'Add', glyph: 'plus', key: 'A', hint: 'Drag over the structure to add cells of the role and material picked, in front of the face under the pointer.' },
  { id: 'paint', label: 'Paint', glyph: 'paint', key: 'P', hint: 'Drag over the structure to give its cells the material picked (each keeps its role).' },
  { id: 'fog', label: 'Fog', glyph: 'paint', key: 'G', hint: 'Drag over a room\'s floor or walls to paint the picked fog into the structure\'s open cells in front of them, at the density set (walls, floors and openings are left as they are). World fog does not show inside a structure: this is its own.' },
  { id: 'fog-erase', label: 'Erase fog', glyph: 'erase', key: 'E', hint: 'Drag to take fog out of the structure\'s cells under the brush (fog only, of any kind).' },
  { id: 'fog-smooth', label: 'Smooth fog', glyph: 'smooth', key: 'S', hint: 'Drag to even out the picked fog\'s density in the structure\'s cells under the brush.' },
  { id: 'fill', label: 'Fill', glyph: 'fill', key: 'L', hint: 'Click on a room\'s floor and drag up or down to set the level: the picked fog fills the structure\'s open space joined to that point, up to the level (a refused fill marks where it leaked).' },
] as const;

const OPENING_TOOLS = [
  { id: 'openings', label: 'Place', glyph: 'plus', key: 'O', hint: 'Over a wall: the ghost of the opening (red where it cannot go); click to place it. Click an opening to select it: drag its handle along the wall; Delete removes it.' },
] as const;

const STAIR_TOOLS = [
  { id: 'stairs', label: 'Draw', glyph: 'ramp', key: 'T', hint: 'On the storey\'s floor, drag from the foot of the stairs toward where they climb (red where they cannot go). Click a flight to select it, drag it to move it; Delete removes it.' },
] as const;

/** The hand-edit brush: one cell across to start (a voxel is the unit a hand edit means); size only. */
const HAND_BRUSH = { ...VOXEL_BRUSH, size: VOXEL_SIZE_M };
const HAND_BOUNDS = { ...VOXEL_BRUSH_BOUNDS, size: [VOXEL_SIZE_M, 8] as const };
const handStore = (): BrushStore => brushStore('structure', 'hand', HAND_BRUSH, HAND_BOUNDS);
type HandKind = StructureHandKind;

/** Remembered for the page: the tool of each column, the brush's shape, Add's role and the materials picked. */
const remembered = { shape: 'shape' as StructureToolKind, hand: 'dig' as HandKind, brushShape: 'box' as 'box' | 'sphere', role: VOXEL_ROLE.wall as number, material: null as number | null, gas: null as number | null, density: 8, depth: 1, reach: 16, fade: 0.5, opening: { pick: 0, custom: { kind: 'window', width: 2, height: 2, sill: 2 } } as OpeningSizeChoice, storey: 0 };

/** The marker of the picked misfit, when it is this structure's. */
function markerOf(view: EditModeView): readonly [number, number, number] | null {
  const p = view.host.structure.picked;
  return p !== null && p.entityId === view.entity.id ? [p.misfit.x, p.misfit.y, p.misfit.z] : null;
}

/** How many structures of the open scenes an older generator wrote (Regenerate all is offered then). */
function outdatedCount(entities: readonly ProjectedEntity[]): number {
  return entities.filter((e) => (valueOf(e)?.generator ?? BUILDING_GENERATOR.version) < BUILDING_GENERATOR.version).length;
}

/** Arms the structure tool for a column while it shows (off when it goes); `idle`: only its grid, outline and marker draw (another tool has the pointer). */
function useArm(view: EditModeView, tool: StructureToolKind, extra: { idle?: boolean; opening?: { shape: OpeningShape; selected: string | null }; stairs?: { storey: number; selected: string | null } }): boolean {
  const armed = useToolArmed();
  const value = valueOf(view.entity) ?? null;
  const marker = markerOf(view);
  const arm = view.host.structure.arm;
  const entityId = view.entity.id;
  const idle = extra.idle === true;
  const key = JSON.stringify([tool, armed, idle, value, marker, extra.opening ?? null, extra.stairs ?? null]);
  useEffect(() => {
    arm({ tool, navigate: idle || !armed, entityId, value, marker, ...(extra.opening !== undefined ? { opening: extra.opening } : {}), ...(extra.stairs !== undefined ? { stairs: extra.stairs } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- every value the arm reads is in `key` (its objects are made again each render)
  }, [key, arm, entityId]);
  useEffect(() => () => arm(null), [arm]);
  return armed;
}

/** The status line: a refusal first (what to change), then a drag's readout, then what the tool does. */
function useStructureStatus(view: EditModeView, tool: string, hint: string): void {
  const s = view.host.structure;
  useEditStatus({ tool, text: s.refusal ?? s.readout ?? hint, keys: [] });
}

function ShapeColumn(view: EditModeView): JSX.Element {
  const [tool, setTool] = useState<StructureToolKind>(remembered.shape);
  useArm(view, tool, {});
  const value = valueOf(view.entity)!;
  const t = SHAPE_TOOLS.find((x) => x.id === tool) ?? SHAPE_TOOLS[0];
  useStructureStatus(view, t.label, t.hint);
  const s = view.host.structure;
  return (
    <div className="tl-structure-mode" aria-label="structure shape tools">
      <Section title="Tool">
        <ToolGrid
          tools={SHAPE_TOOLS}
          active={tool}
          onPick={(id) => {
            remembered.shape = id as StructureToolKind;
            setTool(id as StructureToolKind);
          }}
          aria="structure shape tool"
          cols={3}
        />
      </Section>
      <Section title="Structure">
        <StructureFields
          entityId={view.entity.id}
          value={value}
          tools={s}
          picked={s.picked?.entityId === view.entity.id ? s.picked.misfit : null}
          onMisfit={(m) => {
            s.pick(m === null ? null : { entityId: view.entity.id, misfit: m });
            if (m !== null) frameCell(view, [m.x, m.y, m.z]);
          }}
          outdated={outdatedCount(view.host.entities)}
        />
      </Section>
    </div>
  );
}

/** Frames a cell of the structure's grid (a misfit's place) with a few metres round it. */
function frameCell(view: EditModeView, cell: readonly [number, number, number]): void {
  const t = view.entity.components['transform'] as { position?: number[]; rotation?: number[] } | undefined;
  const q = t?.rotation ?? [0, 0, 0, 1];
  const f = new GridFrame({ gridId: valueOf(view.entity)!.grid, position: [t?.position?.[0] ?? 0, t?.position?.[1] ?? 0, t?.position?.[2] ?? 0], yawRad: 2 * Math.atan2(q[1]!, q[3]!) });
  const w = f.toWorld((cell[0] + 0.5) * VOXEL_SIZE_M, (cell[1] + 0.5) * VOXEL_SIZE_M, (cell[2] + 0.5) * VOXEL_SIZE_M);
  const r = 6;
  view.host.frameBox({ min: [w[0] - r, w[1] - r, w[2] - r], max: [w[0] + r, w[1] + r, w[2] + r] });
}

function HandColumn(view: EditModeView): JSX.Element {
  const [tool, setTool] = useState<HandKind>(remembered.hand);
  const [shape, setShape] = useState(remembered.brushShape);
  const [role, setRole] = useState(remembered.role);
  const value = valueOf(view.entity)!;
  const s = view.host.structure;
  const [material, setMaterial] = useState<number>(remembered.material ?? value.materials.wall);
  const [fog, setFog] = useState({ gas: remembered.gas, density: remembered.density, depth: remembered.depth, reach: remembered.reach, fade: remembered.fade });
  const setFogField = (patch: Partial<typeof fog>): void => {
    Object.assign(remembered, patch);
    setFog({ ...fog, ...patch });
  };
  const store = useMemo(handStore, []);
  const settings = useBrush(store);
  // The structure tool keeps drawing the grid and outline; the pointer is the voxel brush's, on the structure's own grid.
  const armed = useArm(view, 'shape', { idle: true });
  const brush = view.host.voxelBrush;
  const gases = brush.palettes.gas;
  const arming = structureHandArming(tool, { role, material, ...fog }, gases);
  const key = JSON.stringify([tool, armed, value.world, value.grid, shape, arming]);
  const arm = brush.arm;
  const entityId = view.entity.id;
  useEffect(() => {
    arm({ ...arming, navigate: !armed, world: value.world, grid: value.grid, entityId, store, uses: tool === 'fill' ? [] : ['size'], shape });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- every value the arm reads is in `key` (its objects are made again each render)
  }, [key, arm, entityId, store]);
  useEffect(() => () => arm(null), [arm]);
  const t = HAND_TOOLS.find((x) => x.id === tool) ?? HAND_TOOLS[0];
  useEditStatus({ tool: t.label, text: brush.refusal ?? brush.readout ?? t.hint, keys: [] });
  // The hand-edit count is the world's route's: read when the column opens, then after each change the feed brings.
  const refresh = s.refresh;
  useEffect(() => refresh(value.world), [refresh, value.world]);
  const grid = s.grids(value.world)?.get(value.grid);
  return (
    <div className="tl-structure-mode" aria-label="structure hand edit tools">
      <Section title="Tool" aside={<span className="tl-sec__note">{grid === undefined ? '' : `${grid.overrides} hand edits kept`}</span>}>
        <ToolGrid
          tools={HAND_TOOLS}
          active={tool}
          onPick={(id) => {
            remembered.hand = id as HandKind;
            setTool(id as HandKind);
          }}
          aria="structure hand edit tool"
          cols={4}
        />
      </Section>
      <Section title="Brush">
        <Segmented
          aria="structure brush shape"
          options={[{ id: 'box', label: 'Box', hint: 'Whole cells in a cube' }, { id: 'sphere', label: 'Ball', hint: 'Cells within a ball' }]}
          value={shape}
          onChange={(v) => {
            remembered.brushShape = v;
            setShape(v);
          }}
        />
      </Section>
      {tool === 'add' && (
        <Section title="Adds">
          <Segmented
            aria="structure add role"
            small
            options={ADD_ROLES.map((r) => ({ id: r.role, label: r.label }))}
            value={role}
            onChange={(v) => {
              remembered.role = v;
              setRole(v);
            }}
          />
        </Section>
      )}
      {handWritesFog(tool) && (
        <Section title="Fog" aside={<span className="tl-sec__note">{tool === 'fog-erase' || tool === 'fill' ? '' : `${densityPercent(fog.density)} %`}</span>}>
          {gases.length === 0 ? (
            <p className="tl-hint">No gas voxel material in the project (a material whose voxel use is gas): make one in the world editor's Fill rail or the Project window.</p>
          ) : (
            tool !== 'fog-erase' && (
              <select className="tl-input" aria-label="structure fog material" value={pickedEntry(gases, fog.gas)?.id ?? ''} onChange={(e) => setFogField({ gas: Number(e.target.value) })}>
                {gases.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {m.id}
                  </option>
                ))}
              </select>
            )
          )}
          {(tool === 'fog' || tool === 'fog-erase') && (
            <SliderField label="Density" aria="structure fog density" value={fog.density} min={1} max={SHAPE_FULL} step={1} hint={tool === 'fog' ? `How thick the painted fog is: 1 the thinnest a cell holds … ${SHAPE_FULL} the material's full density (less toward the brush's soft rim).` : `How much fog a stroke takes out: 1 the least … ${SHAPE_FULL} all of it.`} onChange={(density) => setFogField({ density })} />
          )}
          {tool === 'fill' && (
            <>
              <SliderField label="Depth" aria="structure fill depth" value={fog.depth} min={FILL_LEVEL_STEP_M} max={16} step={FILL_LEVEL_STEP_M} unit="m" decimals={2} hint="The level a click gives, over the point clicked; dragging up or down after the press changes it (the ring shows it)." onChange={(depth) => setFogField({ depth })} />
              <SliderField label="Fade" aria="structure fill fade" value={fog.fade} min={0} max={8} step={FILL_LEVEL_STEP_M} unit="m" decimals={2} hint="The metres under the level over which the fog thins to nothing at the level (0: full density up to the level)." onChange={(fade) => setFogField({ fade })} />
              <SliderField label="Reach" aria="structure fill reach" value={fog.reach} min={1} max={32} step={1} unit="m" hint="How far from the point clicked the fill may spread. A room whose door or window is open leaks into the open air past its reach: nothing is written and the places are marked." onChange={(reach) => setFogField({ reach })} />
            </>
          )}
          <p className="tl-hint">The structure's own fog: it is written into the building's open cells and moves with it. Fog painted in the world does not show inside a structure.</p>
        </Section>
      )}
      {(tool === 'add' || tool === 'paint') && (
        <Section title="Material">
          <select
            className="tl-input"
            aria-label="structure hand edit material"
            value={material}
            onChange={(e) => {
              remembered.material = Number(e.target.value);
              setMaterial(Number(e.target.value));
            }}
          >
            {s.materials.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {m.id}
              </option>
            ))}
          </select>
          <p className="tl-hint">Paint gives a cell the material; each cell keeps its role.</p>
        </Section>
      )}
      {tool !== 'fill' && <EditPanels panels={brushPanels({ settings, store, uses: ['size'], title: 'Brush', badge: 'cells of the structure' })} />}
    </div>
  );
}

function OpeningsColumn(view: EditModeView): JSX.Element {
  const [choice, setChoice] = useState(remembered.opening);
  const s = view.host.structure;
  const value = valueOf(view.entity)!;
  const selected = s.opening?.entityId === view.entity.id ? s.opening.id : null;
  const shape = shapeOf(choice);
  useArm(view, 'openings', { opening: { shape, selected } });
  useStructureStatus(view, 'Openings', OPENING_TOOLS[0].hint);
  return (
    <div className="tl-structure-mode" aria-label="structure openings tools">
      <Section title="Tool">
        <ToolGrid tools={OPENING_TOOLS} active="openings" onPick={() => undefined} aria="structure openings tool" cols={3} />
      </Section>
      <Section title="Size">
        <OpeningSizePicker
          choice={choice}
          onChange={(c) => {
            remembered.opening = c;
            setChoice(c);
          }}
        />
      </Section>
      <OpeningsList entityId={view.entity.id} value={value} tools={s} selected={selected} onSelect={(id) => s.selectOpening(id === null ? null : { entityId: view.entity.id, id })} />
    </div>
  );
}

function StairsColumn(view: EditModeView): JSX.Element {
  const value = valueOf(view.entity)!;
  const [storey, setStorey] = useState(Math.max(0, Math.min(remembered.storey, value.storeys - 2)));
  const s = view.host.structure;
  const selected = s.stair?.entityId === view.entity.id ? s.stair.id : null;
  useArm(view, 'stairs', { stairs: { storey, selected } });
  useStructureStatus(view, 'Stairs', STAIR_TOOLS[0].hint);
  return (
    <div className="tl-structure-mode" aria-label="structure stairs tools">
      <Section title="Tool">
        <ToolGrid tools={STAIR_TOOLS} active="stairs" onPick={() => undefined} aria="structure stairs tool" cols={3} />
      </Section>
      <Section title="From storey">
        <StairStoreyPicker
          storeys={value.storeys}
          storey={storey}
          onChange={(v) => {
            remembered.storey = v;
            setStorey(v);
          }}
        />
      </Section>
      <StairsList entityId={view.entity.id} value={value} tools={s} selected={selected} onSelect={(id) => s.selectStair(id === null ? null : { entityId: view.entity.id, id })} />
    </div>
  );
}

const COLUMNS: Readonly<Record<string, (v: EditModeView) => JSX.Element>> = { shape: ShapeColumn, hand: HandColumn, openings: OpeningsColumn, stairs: StairsColumn };

export const structureMode: ObjectEditModeKind = {
  kind: 'structure',
  label: 'Structure editor',
  action: 'Edit structure',
  applies: (e) => valueOf(e) !== undefined,
  framesOnEnter: true,
  meta: (e) => {
    const v = valueOf(e)!;
    const n = v.footprint.length;
    return `${v.storeys} storey${v.storeys === 1 ? '' : 's'} · ${n} polygon${n === 1 ? '' : 's'} · ${v.roof.shape} roof · grid ${v.grid} of ${v.world}`;
  },
  rail: [
    { id: 'shape', label: 'Shape', glyph: 'select', hint: 'Drag the handles to reshape the building; Extend draws a wing.', navigate: 'A drag orbits; pick Shape (S) or Extend (E) to edit.' },
    { id: 'hand', label: 'Hand edits', glyph: 'paint', hint: 'Dig, add or paint cells of the structure (kept over what the definition makes), or fog its rooms: the structure\'s own fog.', navigate: 'A drag orbits; pick Dig (D), Add (A), Paint (P), Fog (G), Erase fog (E), Smooth fog (S) or Fill (L).' },
    { id: 'openings', label: 'Openings', glyph: 'place', hint: 'Place doors and windows on the walls; give each a prop that fits it.', keys: [{ keys: ['Del'], label: 'Delete the selected opening' }], navigate: 'A drag orbits; pick Place (O) to put openings in the walls.' },
    { id: 'stairs', label: 'Stairs', glyph: 'ramp', hint: 'Draw flights of stairs between storeys on a storey\'s floor.', keys: [{ keys: ['Del'], label: 'Delete the selected flight' }], navigate: 'A drag orbits; pick Draw (T) to draw stairs on the storey\'s floor.' },
  ],
  tools: ['structure', 'voxel-brush'],
  voxelWorld: ({ entity }) => (entity === undefined ? undefined : valueOf(entity)?.world) ?? null,
  bounds: (e) => {
    const v = valueOf(e)!;
    try {
      const b = BUILDING_GENERATOR.box(definitionOf(v));
      return { min: [b.minX * VOXEL_SIZE_M, b.minY * VOXEL_SIZE_M, b.minZ * VOXEL_SIZE_M], max: [(b.maxX + 1) * VOXEL_SIZE_M, (b.maxY + 1) * VOXEL_SIZE_M, (b.maxZ + 1) * VOXEL_SIZE_M] };
    } catch {
      return null;
    }
  },
  column: (view) => {
    const Column = COLUMNS[view.mode] ?? ShapeColumn;
    return <Column key={view.mode} {...view} />;
  },
  viewExtra: (view) => {
    const v = valueOf(view.entity);
    const misfits = v === undefined ? 0 : (view.host.structure.grids(v.world)?.get(v.grid)?.lastRegenerate?.misfits.length ?? 0);
    const outdated = outdatedCount(view.host.entities);
    if (misfits > 0) return <Toast aria="structure misfits banner">{misfitSummary(misfits)}: Shape → Structure lists them.</Toast>;
    if (outdated > 0) return <Toast aria="structures outdated" action={{ label: 'Regenerate all', onClick: () => void view.host.structure.regenerateAll() }}>{outdated} structure{outdated === 1 ? '' : 's'} written by an older generator.</Toast>;
    return null;
  },
};
