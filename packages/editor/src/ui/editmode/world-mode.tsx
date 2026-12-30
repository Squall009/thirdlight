/**
 * The world editor: the scene's edit mode for a voxel world's ground, on the
 * live Scene view in the shell every editor shares. The whole scene draws
 * (the world with its structures and the objects standing on it); the brush
 * acts on the world's own lattice only. Its rail:
 *
 * - **Sculpt**: Add, Dig, Smooth and Flatten with the shared brush (its
 *   size and spacing, a ball, a box or a cylinder, a soft or a hard rim).
 *   Add writes the palette's picked material.
 * - **Paint**: the material palette (the project's ground and construction
 *   voxel materials, a base material heading its variants, then its gases),
 *   a wetness level and the brush kit's noise mask. A painted cell keeps its
 *   role. With a gas picked the brush is the fog brush: Fog (into the open
 *   cells, at a density), Erase (fog only) and Smooth (its density).
 * - **Fill**: Fog to a level (click a point, drag the level; a fade, a
 *   reach; where a refused fill leaked is marked), Drain, and Water, which
 *   makes a water body at the click so the lake follows later ground edits.
 * - **Splines**: starts a road, a path or a river as a spline object whose
 *   voxels section is preset, and hands it to the spline's own handles.
 * - **Flow**: a drag over the water lays a flow guide (a spline with only
 *   a `flow` section: speed, width, falloff), and arrows over the liquid
 *   round the pointer show the flow as the flow function reads it now.
 * - **Rules**: what grows at the cursor and why not. The pointer reads the
 *   surface under it (its fields, from the view's worker); the column lists
 *   each species of that material's dressing with "grows" or the condition
 *   that fails and the value read, and the fields as numbers. It writes
 *   nothing; the rules are edited on the material's Scatter card.
 * - **Plants**: the large plants the rules grew (a generated set, never
 *   scene objects): pick one by its trunk or the ground under it, drag it
 *   over the ground, delete it, restore it, turn or size it, or add one of a
 *   species at the cursor; Grow and Clear brush a species in, or every plant
 *   out, round the click; each one plant override command.
 * - **Select**: a drag boxes cells of the world or of a building's grid;
 *   Copy (Ctrl+C) or Cut (Ctrl+X) holds the box, Paste (Ctrl+V) shows it
 *   under the cursor (R turns, M mirrors) and a click sends one `copy`
 *   edit command, the one MCP sends; a cut's paste moves the cells. The
 *   editor holds the box, never its cells.
 *
 * - **Layers** (on Sculpt, Paint, Fill and Select): the world's layer stack,
 *   where each tool's stroke lands (the selected manual layer of its kind,
 *   else the Hand edits), and the stack's commands (world-layers.tsx).
 *
 * It extends what the editors share and builds no tool of its own: the
 * voxel brush tool on the Scene view (`viewport/voxel-brush-tool.ts`, the
 * one the structure mode's hand edits use), the brush panel and noise mask
 * (`brush-panels.tsx`), the layer palette's tiles (`LayerPalette`), the
 * water bodies' level ring and leak markers. Every stroke is one
 * `editVoxels` command, the one MCP sends, on the project's one undo line;
 * a water body and a spline are one `createEntity`. The view draws a
 * change when the feed brings its chunks.
 *
 * Opened from a `voxelWorld` object (the Inspector's Edit world, a
 * double-click in the Hierarchy); that object's world is the one edited.
 *
 * Browser-only (React).
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { FLUID_PRESETS, type FluidPreset } from '@thirdlight/project-model/fluid-presets';
import { DRESSING_LIMITS, PLANT_BRUSH_LIMITS } from '@thirdlight/project-model/dressing';
import { SHAPE_FULL, VOXEL_SIZE_M, WETNESS_MAX, type BrushShape } from '@thirdlight/voxel';

import type { BrushStore } from '../../session/brush';
import type { ProjectedEntity } from '../../session/projection';
import type { VoxelPaletteEntry } from '../../session/voxel-brush';
import { FILL_LEVEL_STEP_M, floodReachBoundM } from '../../session/voxel-fill';
import { rulesAt } from '../../session/world-rules';
import { brushLayerTarget, overNote, type BrushLayerTarget, type LayerRail } from '../../session/voxel-layers';
import { densityPercent, FILL_TOOLS, FOG_TOOLS, gasOverlayShown, largeSpeciesOptions, FLOW_TOOLS, PAINT_TOOLS, paintsFog, paletteTiles, pickedEntry, PLANTS_TOOLS, RULES_TOOLS, SCULPT_TOOLS, SELECT_TOOLS, SPLINE_TOOLS, STARTER_GROUNDS, SURFACE_BRUSH_USES, WORLD_BRUSH_USES, starterGround, starterGroundsOffered, starterMedium, WORLD_BRUSH_START, worldBrushArming, worldBrushStore, type FillKind, type FogKind, type PlantsKind, type SculptKind, type StarterGround, type WorldBrushState, type WorldRail } from '../../session/world-mode';
import { SliderField } from '../brush/SliderField';
import { useBrush } from '../brush/useBrush';
import { MODEL_KINDS, useEntryName, useEntryNames } from '../catalog/RefPicker';
import { NumberField } from '../material/NumberField';
import { freeVoxelId } from '../material/MaterialVoxelSection';
import { LayerPalette } from '../palette/LayerPalette';
import { brushPanels } from './brush-panels';
import { Section, Segmented } from './controls';
import { EditPanels } from './docks';
import { useEditStatus } from './edit-status';
import { useToolArmed } from './edit-tool';
import type { SceneEditModeKind, SceneModeView } from './modes';
import { ToolGrid } from './ToolGrid';
import { BiomeHereSection } from './world-biome';
import { LayersSection, useWorldLayers, type WorldLayers } from './world-layers';

const worldNameOf = (e: ProjectedEntity | undefined): string | null => {
  const w = (e?.components['voxelWorld'] as { world?: unknown } | undefined)?.world;
  return typeof w === 'string' ? w : null;
};

/** The structure objects of a world, by their grid id: where a box laid on a building's grid is drawn. */
export function worldGrids(entities: readonly ProjectedEntity[], world: string | null): Record<number, string> {
  const out: Record<number, string> = {};
  for (const e of entities) {
    const s = e.components['voxelStructure'] as { world?: unknown; grid?: unknown } | undefined;
    if (s !== undefined && s.world === world && typeof s.grid === 'number') out[s.grid] = e.id;
  }
  return out;
}

/** The world the mode edits: the one of the object it was opened on, else the scene's first. */
export function editedWorld(view: Pick<SceneModeView, 'focus'> & { host: { entities: readonly ProjectedEntity[] } }): string | null {
  const focused = view.focus === null ? null : worldNameOf(view.host.entities.find((e) => e.id === view.focus));
  if (focused !== null) return focused;
  for (const e of view.host.entities) {
    const w = worldNameOf(e);
    if (w !== null) return w;
  }
  return null;
}

/** Remembered for the page (as each editor remembers its tools). */
let remembered: WorldBrushState = WORLD_BRUSH_START;

const SHAPES: readonly { id: BrushShape; label: string; hint: string }[] = [
  { id: 'sphere', label: 'Ball', hint: 'Cells within a ball' },
  { id: 'box', label: 'Box', hint: 'Whole cells in a cube' },
  { id: 'cylinder', label: 'Cylinder', hint: 'A disc as tall as it is wide' },
];

const STARTER_DRESSINGS: ReadonlySet<string> = new Set(STARTER_GROUNDS.map((g) => g.dressing));

const WHAT_NAVIGATE = 'A drag orbits; the ground is changed only with a tool.';
const NO_WORLD = 'No voxel world in the open scenes: add a voxel world object first.';
const NO_MATERIAL = 'No ground or construction voxel material in the project: give a material a voxel part (Project → a material → Voxel).';
const NO_GAS = 'No gas voxel material in the project (a material whose voxel use is gas).';
const NO_LIQUID = 'No liquid voxel material in the project (a material whose voxel use is liquid).';

/** The Layers panel's name for what a rail writes through (Paint with a gas picked is the fog brush). */
function layerRailOf(rail: WorldRail, fog: boolean): LayerRail {
  return rail === 'sculpt' || rail === 'fill' || rail === 'select' ? rail : rail === 'paint' ? (fog ? 'fog' : 'paint') : 'other';
}

/** The mode's state for a rail: what it remembers, the brush's store, the world's layers and where a stroke lands, and the brush armed in the Scene view while the column shows. */
function useWorldBrush(view: SceneModeView, rail: WorldRail): { state: WorldBrushState; set: (patch: Partial<WorldBrushState>) => void; store: BrushStore; world: string | null; note: string | null; layers: WorldLayers; target: BrushLayerTarget | null; layerRail: LayerRail } {
  const [state, setState] = useState(remembered);
  const [note, setNote] = useState<string | null>(null);
  const set = (patch: Partial<WorldBrushState>): void => {
    remembered = { ...remembered, ...patch };
    setState(remembered);
  };
  const armed = useToolArmed();
  const { arm, palettes } = view.host.voxelBrush;
  // The fog brush keeps a size of its own (the bounds are every voxel brush's).
  const fog = rail === 'paint' && paintsFog(state, palettes);
  const store = useMemo(() => worldBrushStore(rail, fog), [rail, fog]);
  const world = editedWorld(view);
  const layers = useWorldLayers(view.host.voxelBrush, world);
  const layerRail = layerRailOf(rail, fog);
  const target = brushLayerTarget(layers.read?.layers ?? null, layers.state, layerRail);
  const arming = { ...worldBrushArming(rail, state, palettes, view.host.scene?.sceneId ?? null, view.host.voxelBrush.dressings, rail === 'select' ? worldGrids(view.host.entities, world) : {}), layer: target };
  const key = JSON.stringify([world, armed, arming]);
  const handOver = view.host.handOver;
  useEffect(() => {
    arm(world === null ? null : { ...arming, navigate: !armed, world, grid: 0, entityId: null, store }, {
      // A dragged level is where the next click starts.
      depth: (m) => set({ depth: Math.max(FILL_LEVEL_STEP_M, Math.round(m / FILL_LEVEL_STEP_M) * FILL_LEVEL_STEP_M) }),
      made: (what, id) => {
        if (what === 'spline') handOver(id);
        else if (what === 'flow') setNote('Flow guide made: the water along it now flows its way (the arrows follow). Select it (after Done) for its points, speed, width and falloff.');
        else if (what === 'fogBody') setNote('Fog body made: it fills its box now and again when the ground changes. Select it (after Done) for its size, fog, density and fade.');
        else setNote('Water body made: it fills the basin now and again when the ground changes. Select it (after Done) for its level, liquid and reach.');
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- every value the arm reads is in `key` (its objects are made again each render)
  }, [key, arm, store, handOver]);
  useEffect(() => () => arm(null), [arm]);
  // Fog by its density while the switch is on and this rail has fog tools; as a game draws it otherwise and after.
  const { gasOverlay } = view.host.voxelBrush;
  const overlay = gasOverlayShown(rail, state, palettes);
  useEffect(() => {
    gasOverlay(overlay);
    return () => gasOverlay(false);
  }, [gasOverlay, overlay]);
  return { state, set, store, world, note, layers, target, layerRail };
}

/** The Layers panel of a rail's column (none while no world is edited). */
function LayersOf({ view, b }: { view: SceneModeView; b: ReturnType<typeof useWorldBrush> }): JSX.Element | null {
  return b.world === null ? null : <LayersSection tools={view.host.voxelBrush} world={b.world} layers={b.layers} rail={b.layerRail} target={b.target} materials={view.host.palette.materials} />;
}

/** The status line: a refusal first (what to change), then the stroke's readout, then what the last stroke should be known for (world fog in a structure's box), then the last thing made, then what the tool does. */
function useWorldStatus(view: SceneModeView, tool: string, hint: string, world: string | null, o: { brush?: boolean; note?: string | null; layers?: WorldLayers } = {}): void {
  const b = view.host.voxelBrush;
  // A stroke landed under layers that write where it landed: said until the next stroke.
  const over = b.over !== null && b.over.world === world ? overNote(o.layers?.read?.layers ?? null, b.over.layers) : null;
  useEditStatus({ tool, text: world === null ? NO_WORLD : (b.refusal ?? b.readout ?? over ?? b.note ?? o.note ?? hint), keys: o.brush === false ? [] : [{ keys: ['[', ']'], label: 'Size' }, { keys: ['F'], label: 'Resize in the view' }] });
}

function ShapeSection({ state, set, rim }: { state: WorldBrushState; set: (p: Partial<WorldBrushState>) => void; rim: boolean }): JSX.Element {
  return (
    <Section title="Shape">
      <Segmented aria="world brush shape" options={SHAPES} value={state.shape} onChange={(shape) => set({ shape })} />
      {rim && (
        <Segmented
          aria="world brush rim"
          small
          options={[{ id: 'soft', label: 'Soft rim', hint: 'The stroke fades over the brush\'s rim (ground meets it smoothly)' }, { id: 'hard', label: 'Hard rim', hint: 'Whole cells to the brush\'s edge' }]}
          value={state.soft ? 'soft' : 'hard'}
          onChange={(v) => set({ soft: v === 'soft' })}
        />
      )}
    </Section>
  );
}

/** A material palette: the picked tile is what the tool writes. `empty`: what to do when the project has no such material. */
function MaterialPalette({ view, palette, picked, onPick, title, aria = 'voxel materials', empty = <MakeGround view={view} empty /> }: { view: SceneModeView; palette: readonly VoxelPaletteEntry[]; picked: VoxelPaletteEntry | null; onPick: (id: number | null) => void; title: string; aria?: string; empty?: JSX.Element }): JSX.Element {
  return (
    <Section title={title} aside={<span className="tl-sec__note">{picked === null ? '' : `${picked.name} · ${picked.id}`}</span>}>
      {palette.length === 0 ? empty : <LayerPalette layers={paletteTiles(palette)} active={picked === null ? null : palette.indexOf(picked)} onPick={(i) => onPick(palette[i]?.id ?? null)} thumbnails={view.host.palette.thumbnails} keys aria={aria} />}
    </Section>
  );
}

/**
 * What a fill shows when the project has no gas or liquid material: why,
 * and a button that makes a plain mist, or for a liquid opens the fluid
 * presets (ocean, lake, river, swamp, lava, acid), one of which makes the
 * material (the engine ships no voxel material; a voxel id is the project's
 * own, so none can come with a kit).
 */
function MakeMedium({ view, use }: { view: SceneModeView; use: 'gas' | 'liquid' }): JSX.Element {
  const host = view.host.palette;
  const [problem, setProblem] = useState<string | null>(null);
  const [presets, setPresets] = useState(false);
  const make = async (preset?: FluidPreset): Promise<void> => {
    const id = freeVoxelId(host.materials, await host.heldVoxelIds?.());
    if (id === null) return setProblem('Every voxel material id of the project is taken.');
    const name = use === 'gas' ? 'Mist' : (preset?.label ?? 'Water');
    const ok = await host.run(`${name} material`, 'setMaterial', { material: starterMedium(use, await host.newMaterialId(name), id, preset) });
    setProblem(ok ? null : 'The material was refused (the reason is in the notice).');
  };
  return (
    <div className="tl-world-mode__make">
      <p className="tl-hint">{use === 'gas' ? NO_GAS : NO_LIQUID}</p>
      <button type="button" className="tl-btn" aria-label={use === 'gas' ? 'make a mist material' : 'make a water material'} aria-expanded={use === 'liquid' ? presets : undefined} onClick={() => void (use === 'gas' ? make() : setPresets(!presets))}>
        {use === 'gas' ? 'Make a mist material' : 'Make a water material'}
      </button>
      {use === 'liquid' && presets && (
        <div className="tl-world-mode__presets" role="group" aria-label="fluid presets">
          {FLUID_PRESETS.map((p) => (
            <button key={p.name} type="button" className="tl-btn tl-btn--small" aria-label={`make a ${p.name} material`} title={p.what} onClick={() => void make(p)}>
              {p.label}
            </button>
          ))}
          <p className="tl-hint">Each fills every field of the material's Fluid card (Project → the material → Voxel use → Fluid), where any of them can be changed.</p>
        </div>
      )}
      {problem !== null && <p className="tl-prop__error" role="alert">{problem}</p>}
    </div>
  );
}

const NO_KIT = 'The plants and the scatters Meadow, Shore and Gravel come with the Basic Kit (Create → Basic Kit); a ground made before it is added grows nothing until its material names a scatter.';

/**
 * The starter grounds: a button a ground material that can be made (plain
 * terrain materials naming the Basic Kit's dressings; the engine ships no
 * voxel material, whose id is the project's own). `empty`: shown in place of
 * an empty palette, where it offers the grass alone.
 */
function MakeGround({ view, empty }: { view: SceneModeView; empty?: boolean }): JSX.Element {
  const host = view.host.palette;
  const dressings = view.host.voxelBrush.dressings;
  const [problem, setProblem] = useState<string | null>(null);
  const offered = starterGroundsOffered(host.materials, dressings).filter((o) => (empty === true ? o.ground.id === 'grass' : o.dressing && !o.made));
  const kit = dressings.some((d) => STARTER_DRESSINGS.has(d.dressingId));
  const make = async (g: StarterGround): Promise<void> => {
    const id = freeVoxelId(host.materials, await host.heldVoxelIds?.());
    if (id === null) return setProblem('Every voxel material id of the project is taken.');
    const ok = await host.run(`${g.name} material`, 'setMaterial', { material: starterGround(g, await host.newMaterialId(g.name), id, dressings) });
    setProblem(ok ? null : 'The material was refused (the reason is in the notice).');
  };
  return (
    <div className="tl-world-mode__make">
      {empty === true && <p className="tl-hint">{NO_MATERIAL}</p>}
      {offered.map((o) => (
        <button key={o.ground.id} type="button" className="tl-btn" aria-label={`make a ${o.ground.name.toLowerCase()} material`} title={o.dressing ? `A plain ${o.ground.name.toLowerCase()} ground that grows ${o.ground.grows} (the scatter ${o.ground.dressing}).` : `A plain ${o.ground.name.toLowerCase()} ground.`} onClick={() => void make(o.ground)}>
          Make a {o.ground.name.toLowerCase()} material
        </button>
      ))}
      {!kit && <p className="tl-hint">{NO_KIT}</p>}
      {problem !== null && <p className="tl-prop__error" role="alert">{problem}</p>}
    </div>
  );
}

/** The switch between fog as a game draws it and fog by its density, where thin fog is found to erase. */
function FogViewSection({ state, set }: { state: WorldBrushState; set: (p: Partial<WorldBrushState>) => void }): JSX.Element {
  return (
    <Section title="Fog in the view">
      <Segmented
        aria="world fog view"
        small
        options={[{ id: 'look', label: 'As drawn', hint: 'Fog as a game draws it: see-through by how much of it lies behind each pixel' }, { id: 'density', label: 'Density', hint: 'Every fog face in a colour for its density (blue the thinnest, magenta half, yellow the full density), nearly opaque: thin fog shows' }]}
        value={state.overlay ? 'density' : 'look'}
        onChange={(v) => set({ overlay: v === 'density' })}
      />
    </Section>
  );
}

/** The water table a world's object sets (null: none). */
function waterTableOf(view: SceneModeView, world: string | null): { level: number; material: number } | null {
  for (const e of view.host.entities) {
    const c = e.components['voxelWorld'] as { world?: unknown; waterTable?: { level?: unknown; material?: unknown } } | undefined;
    if (c?.world === world && typeof c.waterTable?.level === 'number' && typeof c.waterTable.material === 'number') return { level: c.waterTable.level, material: c.waterTable.material };
  }
  return null;
}

/**
 * The water table's preview: off (the default), digs leave dry basins under the table's level, as an author lays a
 * dry lake bed or a cave; on, a dig, smooth or flatten fills what it opens under the level, as a game's dig does.
 */
function TablePreviewSection({ view, world, state, set }: { view: SceneModeView; world: string | null; state: WorldBrushState; set: (p: Partial<WorldBrushState>) => void }): JSX.Element {
  const table = waterTableOf(view, world);
  return (
    <Section title="Water table" aside={<span className="tl-sec__note">{table === null ? 'none set' : `level ${table.level} m`}</span>}>
      <label className="tl-field" title="On, a dig, smooth or flatten fills the ground it opens under the world's water table, as digging does while the game runs. Off, digs stay dry (a dry basin, a cave).">
        <span className="tl-field__label">Preview</span>
        <input type="checkbox" aria-label="world water table preview" disabled={table === null} checked={table !== null && state.tablePreview} onChange={(e) => set({ tablePreview: e.target.checked })} />
      </label>
      <p className="tl-hint">{table === null ? "The world has no water table: set one on the world object (Inspector → its water)." : state.tablePreview ? 'Digs fill with water under the table, as in a game.' : 'Digs under the table stay dry here; in a game they fill.'}</p>
    </Section>
  );
}

function SculptColumn(view: SceneModeView): JSX.Element {
  const wb = useWorldBrush(view, 'sculpt');
  const { state, set, store, world } = wb;
  const settings = useBrush(store);
  const t = SCULPT_TOOLS.find((x) => x.id === state.sculpt) ?? SCULPT_TOOLS[0];
  useWorldStatus(view, t.label, t.hint, world, { layers: wb.layers });
  const swaps = state.sculpt === 'add' || state.sculpt === 'dig';
  return (
    <div className="tl-world-mode" aria-label="world sculpt tools">
      <Section title="Tool">
        <ToolGrid tools={SCULPT_TOOLS} active={state.sculpt} onPick={(id) => set({ sculpt: id as SculptKind })} aria="world sculpt tool" cols={3} disabled={world === null} />
      </Section>
      <ShapeSection state={state} set={set} rim />
      {state.sculpt === 'add' && <MaterialPalette view={view} palette={view.host.voxelBrush.palettes.solid} picked={pickedEntry(view.host.voxelBrush.palettes.solid, state.material)} onPick={(material) => set({ material })} title="Adds" />}
      {state.sculpt === 'flatten' && <p className="tl-hint">The ground is brought to the height of the surface where the stroke starts.</p>}
      <TablePreviewSection view={view} world={world} state={state} set={set} />
      <LayersOf view={view} b={wb} />
      <EditPanels panels={brushPanels({ settings, store, uses: swaps ? WORLD_BRUSH_USES.sculpt : SURFACE_BRUSH_USES, ...(swaps ? { invert: state.sculpt === 'add' ? 'Dig' : 'Add' } : {}), title: 'Brush', badge: 'cells of the world' })} />
    </div>
  );
}

function PaintColumn(view: SceneModeView): JSX.Element {
  const wb = useWorldBrush(view, 'paint');
  const { state, set, store, world } = wb;
  const settings = useBrush(store);
  const palette = view.host.voxelBrush.palettes.paint;
  const picked = pickedEntry(palette, state.material);
  const fog = picked?.use === 'gas';
  const t = fog ? (FOG_TOOLS.find((x) => x.id === state.fog) ?? FOG_TOOLS[0]) : PAINT_TOOLS[0];
  useWorldStatus(view, t.label, t.hint, world, { layers: wb.layers });
  return (
    <div className="tl-world-mode" aria-label="world paint tools">
      <Section title="Tool">
        {fog ? (
          <ToolGrid tools={FOG_TOOLS} active={state.fog} onPick={(id) => set({ fog: id as FogKind })} aria="world fog tool" cols={3} disabled={world === null} />
        ) : (
          <ToolGrid tools={PAINT_TOOLS} active="paint" onPick={() => undefined} aria="world paint tool" cols={3} disabled={world === null} />
        )}
      </Section>
      <MaterialPalette view={view} palette={palette} picked={picked} onPick={(material) => set({ material })} title="Material" />
      {fog ? (
        state.fog !== 'fog-smooth' && (
          <Section title="Density" aside={<span className="tl-sec__note">{densityPercent(state.density)} %</span>}>
            <SliderField
              label="Density"
              aria="world fog density"
              value={state.density}
              min={1}
              max={SHAPE_FULL}
              step={1}
              hint={state.fog === 'fog' ? `How thick the painted fog is: 1 the thinnest a cell holds … ${SHAPE_FULL} the material's full density (less toward a soft rim; denser fog is never thinned).` : `How much fog a stroke takes out: 1 the least … ${SHAPE_FULL} all of it (less toward a soft rim).`}
              onChange={(density) => set({ density })}
            />
          </Section>
        )
      ) : (
        <Section title="Wetness">
          <SliderField label="Wetness" aria="world paint wetness" value={state.wetness} min={0} max={WETNESS_MAX} step={1} hint={`The wetness painted cells get: 0 dry … ${WETNESS_MAX} soaked (it darkens the surface and adds shine).`} onChange={(wetness) => set({ wetness })} />
        </Section>
      )}
      {fog && <p className="tl-hint">Fog is written into open cells only and erased from fog only: ground, walls, openings and water under the brush stay as they are.</p>}
      {fog && <FogViewSection state={state} set={set} />}
      <ShapeSection state={state} set={set} rim={fog} />
      <LayersOf view={view} b={wb} />
      <EditPanels panels={brushPanels(fog ? { settings, store, uses: state.fog === 'fog-smooth' ? ['size', 'spacing'] : ['size', 'spacing', 'invert'], ...(state.fog === 'fog-smooth' ? {} : { invert: state.fog === 'fog' ? 'Erase' : 'Paint' }), title: 'Brush', badge: 'the fog brush' } : { settings, store, uses: ['size', 'spacing', 'mask'], title: 'Brush', badge: 'cells of the world' })} />
    </div>
  );
}

/** One stroke's work bounds a flood's reach; asked of the command once. */
let reachBound: number | null = null;
const fillReachBoundM = (): number => (reachBound ??= floodReachBoundM());

function FillColumn(view: SceneModeView): JSX.Element {
  const wb = useWorldBrush(view, 'fill');
  const { state, set, world, note } = wb;
  const { gas, liquid } = view.host.voxelBrush.palettes;
  const t = FILL_TOOLS.find((x) => x.id === state.fill) ?? FILL_TOOLS[0];
  useWorldStatus(view, t.label, t.hint, world, { brush: false, note, layers: wb.layers });
  const bound = fillReachBoundM();
  const body = state.fill === 'fogBody';
  const gasPicked = state.fill === 'fog' || body;
  return (
    <div className="tl-world-mode" aria-label="world fill tools">
      <Section title="Tool">
        <ToolGrid tools={FILL_TOOLS} active={state.fill} onPick={(id) => set({ fill: id as FillKind })} aria="world fill tool" cols={3} disabled={world === null} />
      </Section>
      {gasPicked && <MaterialPalette view={view} palette={gas} picked={pickedEntry(gas, state.gas)} onPick={(id) => set({ gas: id })} title="Fog" aria="gas voxel materials" empty={<MakeMedium view={view} use="gas" />} />}
      {state.fill === 'water' && <MaterialPalette view={view} palette={liquid} picked={pickedEntry(liquid, state.liquid)} onPick={(id) => set({ liquid: id })} title="Liquid" aria="liquid voxel materials" empty={<MakeMedium view={view} use="liquid" />} />}
      {body ? (
        <Section title="Box" aside={<span className="tl-sec__note">{densityPercent(state.density)} %</span>}>
          <SliderField label="Height" aria="world fog body height" value={state.boxHeight} min={VOXEL_SIZE_M} max={64} step={VOXEL_SIZE_M} unit="m" decimals={1} hint="How high the box stands over the lower end of the drag; the drag lays its footprint." onChange={(boxHeight) => set({ boxHeight })} />
          <SliderField label="Density" aria="world fog body density" value={state.density} min={1} max={SHAPE_FULL} step={1} hint={`How thick the fog is inside the box: 1 the thinnest a cell holds … ${SHAPE_FULL} the material's full density.`} onChange={(density) => set({ density })} />
          <SliderField label="Fade" aria="world fill fade" value={state.fade} min={0} max={8} step={FILL_LEVEL_STEP_M} unit="m" decimals={2} hint="The metres over which the fog thins to nothing toward the box's sides and top (0: a hard box). The bottom is not faded: fog lies on the ground." onChange={(fade) => set({ fade })} />
        </Section>
      ) : (
        <Section title="Level">
          <SliderField label="Depth" aria="world fill depth" value={state.depth} min={FILL_LEVEL_STEP_M} max={32} step={FILL_LEVEL_STEP_M} unit="m" decimals={2} hint="The level a click gives, over the point clicked. Dragging up or down after the press changes it, and the ring in the view shows it." onChange={(depth) => set({ depth })} />
          {state.fill === 'fog' && <SliderField label="Fade" aria="world fill fade" value={state.fade} min={0} max={8} step={FILL_LEVEL_STEP_M} unit="m" decimals={2} hint="The metres under the level over which the fog thins to nothing at the level (0: full density up to the level)." onChange={(fade) => set({ fade })} />}
        </Section>
      )}
      {state.fill !== 'water' && <FogViewSection state={state} set={set} />}
      {state.fill === 'water' ? (
        <p className="tl-hint">A water body is an object at the point clicked: it fills the basin joined to it, and again whenever the ground there changes. Its level, liquid and reach are in the Inspector; where it leaks is marked in red.</p>
      ) : body ? (
        <p className="tl-hint">A fog body is an object whose box the drag lays: its fog fills the open cells in the box (never ground, walls, water or another fog), and again whenever the ground there changes. It has no reach and never leaks, so a bank of any width is one body. Its size, fog, density and fade are in the Inspector.</p>
      ) : (
        <Section title="Reach">
          <SliderField label="Reach" aria="world fill reach" value={Math.min(state.reach, bound)} min={1} max={bound} step={1} unit="m" hint="How far from the point clicked the fill may spread, and how deep under it." onChange={(reach) => set({ reach })} />
          <p className="tl-hint">
            A fill that would pass its reach, or leave the world, is a leak: nothing is written and the places are marked in red. One fill reaches at most {bound} m (the work one stroke may take): it is for small hollows. {state.fill === 'fog' ? 'For wide fog, a valley or a moor, lay a Fog body: it has no reach and follows later ground edits, which a fill does not.' : 'A drain in open ground leaks as a fill does; fog on open ground is erased with the fog brush (Paint, a gas picked).'}
          </p>
        </Section>
      )}
      <LayersOf view={view} b={wb} />
    </div>
  );
}

function SplineColumn(view: SceneModeView): JSX.Element {
  const { state, set, world } = useWorldBrush(view, 'spline');
  const { solid, liquid } = view.host.voxelBrush.palettes;
  const t = SPLINE_TOOLS.find((x) => x.id === state.spline) ?? SPLINE_TOOLS[0];
  useWorldStatus(view, t.label, t.hint, world, { brush: false });
  const river = state.spline === 'river';
  return (
    <div className="tl-world-mode" aria-label="world spline tools">
      <Section title="Start">
        <ToolGrid tools={SPLINE_TOOLS} active={state.spline} onPick={(id) => set({ spline: id as WorldBrushState['spline'] })} aria="world spline kind" cols={3} disabled={world === null} />
      </Section>
      {river ? (
        <MaterialPalette view={view} palette={liquid} picked={pickedEntry(liquid, state.liquid)} onPick={(id) => set({ liquid: id })} title="Liquid" aria="liquid voxel materials" empty={<MakeMedium view={view} use="liquid" />} />
      ) : (
        <MaterialPalette view={view} palette={solid} picked={pickedEntry(solid, state.material)} onPick={(material) => set({ material })} title="Surface" />
      )}
      <p className="tl-hint">
        Drag on the ground from where it starts to where its first stretch ends. It is made as a spline object that writes {river ? 'a river' : `a ${state.spline}`} into the world, and this editor closes with it selected: its points are moved, added and removed with its handles in the Scene view, its width, bed and shoulders set in the Inspector.
      </p>
    </div>
  );
}

const FLOW_HINT = FLOW_TOOLS[0].hint;

/** Flow guides: a drag lays one (one `createEntity` of a spline with a `flow` section), the arrows show the flow now. */
function FlowColumn(view: SceneModeView): JSX.Element {
  const { state, set, world, note } = useWorldBrush(view, 'flow');
  useWorldStatus(view, 'Guide', FLOW_HINT, world, { brush: false, note });
  return (
    <div className="tl-world-mode" aria-label="world flow tools">
      <Section title="Tool">
        <ToolGrid tools={FLOW_TOOLS} active="guide" onPick={() => undefined} aria="world flow tool" cols={3} disabled={world === null} />
      </Section>
      <Section title="Guide">
        <SliderField label="Speed" aria="world flow speed" value={state.flowSpeed} min={0} max={10} step={0.1} unit="m/s" decimals={1} hint="How fast the liquid along the guide flows, from its first point toward its last (a material's speed scale multiplies it)." onChange={(flowSpeed) => set({ flowSpeed })} />
        <SliderField label="Width" aria="world flow width" value={state.flowWidth} min={VOXEL_SIZE_M} max={64} step={VOXEL_SIZE_M} unit="m" decimals={1} hint="How wide the band it moves at full speed is (the guide spline's width)." onChange={(flowWidth) => set({ flowWidth })} />
        <SliderField label="Falloff" aria="world flow falloff" value={state.flowFalloff} min={0} max={32} step={VOXEL_SIZE_M} unit="m" decimals={1} hint="Metres past its width over which its flow blends out into the water round it." onChange={(flowFalloff) => set({ flowFalloff })} />
      </Section>
      <p className="tl-hint">
        A flow guide is a spline object that writes no voxel: the liquid along it flows its way (rivers are guides too). Its points are moved with its handles once selected (after Done), its speed, width and falloff in the Inspector. The arrows show where the liquid round the pointer moves and which way, read from the water and the guides as they are now; still water shows none.
      </p>
    </div>
  );
}

const RULES_HINT = RULES_TOOLS[0].hint;

/** The starter grounds on the Rules rail, while there is one to make or the kit is missing. */
function MakeGroundSection({ view }: { view: SceneModeView }): JSX.Element | null {
  const dressings = view.host.voxelBrush.dressings;
  const kit = dressings.some((d) => STARTER_DRESSINGS.has(d.dressingId));
  const left = starterGroundsOffered(view.host.palette.materials, dressings).some((o) => o.dressing && !o.made);
  if (kit && !left) return null;
  return (
    <Section title="Starter ground">
      <MakeGround view={view} />
    </Section>
  );
}

/** What grows at the cursor and why not, and the surface's fields there. Reads only: the rules are the material's Scatter card's. */
function RulesColumn(view: SceneModeView): JSX.Element {
  const { world } = useWorldBrush(view, 'rules');
  useWorldStatus(view, 'Rules', RULES_HINT, world, { brush: false });
  const b = view.host.voxelBrush;
  const probe = b.probe;
  const read = probe?.read ?? null;
  const materials = view.host.palette.materials;
  const answer = useMemo(
    () => (probe === null || read === null || read.state !== 'surface' ? null : rulesAt({ materials, dressings: b.dressings, point: read.point, x: probe.at[0], z: probe.at[2], clear: b.coverClear() })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `read` is the probe's own answer; the boxes are read when it changes
    [probe, read, materials, b.dressings],
  );
  const names = useEntryNames(answer?.species.map((s) => s.model) ?? [], MODEL_KINDS);
  return (
    <div className="tl-world-mode" aria-label="world rules" data-rules-probe={probe === null ? '' : JSON.stringify({ at: probe.at, pinned: probe.pinned, state: read?.state ?? 'unread', grows: answer?.species.map((s) => (s.grows ? 1 : 0)) ?? [] })}>
      <Section title="Tool">
        <ToolGrid tools={RULES_TOOLS} active="read" onPick={() => undefined} aria="world rules tool" cols={3} disabled={world === null} />
      </Section>
      <Section title="Here" aside={<span className="tl-sec__note">{probe === null ? '' : probe.pinned ? 'held' : 'under the pointer'}</span>}>
        {probe === null ? (
          <p className="tl-hint">{RULES_HINT}</p>
        ) : (
          <p className="tl-hint">
            ({probe.at[0].toFixed(2)}, {probe.at[1].toFixed(2)}, {probe.at[2].toFixed(2)}) m{probe.pinned ? ': held; click elsewhere to move it, Esc to let go.' : ': click to hold it.'}
          </p>
        )}
        {probe !== null && read === null && <p className="tl-hint">The view could not read the ground here.</p>}
        {read?.state === 'unloaded' && <p className="tl-hint">The ground here is not loaded in the view yet: wait for it to settle, or move closer.</p>}
        {read?.state === 'none' && <p className="tl-hint">No surface here (inside a building's own cells, or open air).</p>}
      </Section>
      <MakeGroundSection view={view} />
      <BiomeHereSection tools={b} world={world} at={probe?.at ?? null} held={probe?.pinned === true} materials={materials} />
      {answer !== null && (
        <>
          <Section title="What grows here" aside={<span className="tl-sec__note">{answer.dressing === null ? answer.material.name : `${answer.material.name} · ${answer.dressing.name}`}</span>}>
            {answer.note !== null && <p className="tl-hint">{answer.note}</p>}
            <ul className="tl-world-rules" aria-label="species at the cursor">
              {answer.species.map((s) => (
                <li key={s.index} className={`tl-world-rules__species${s.grows ? ' is-growing' : ''}`} data-grows={s.grows ? '1' : '0'} data-why={s.why ?? ''}>
                  <b>
                    {s.grows ? '✓' : '✗'} {s.index + 1}. {names.get(s.model) ?? s.model}
                  </b>{' '}
                  {s.text}
                </li>
              ))}
            </ul>
            {answer.dressing !== null && <p className="tl-hint">The rules are edited on the material's Scatter card (Project → {answer.material.name} → Voxel use → Scatter). Cover is drawn within about 40 m of the camera.</p>}
          </Section>
          <Section title="The ground here">
            <dl className="tl-world-rules__fields" aria-label="surface fields at the cursor">
              {answer.fields.map((f) => (
                <div key={f.name} className="tl-world-rules__field">
                  <dt>{f.label}</dt>
                  <dd>{f.value}</dd>
                </div>
              ))}
            </dl>
            <p className="tl-hint">These are the numbers a species' conditions are checked against at this point.</p>
          </Section>
        </>
      )}
    </div>
  );
}

/** The picked plant: what it is, where it stands, and the buttons and fields that act on it (one command each). */
function PickedPlantSection({ view }: { view: SceneModeView }): JSX.Element {
  const b = view.host.voxelBrush;
  const p = b.plants?.picked ?? null;
  const name = useEntryName(p === null ? '' : (b.dressings.find((d) => d.dressingId === p.dressing)?.species[p.species]?.model ?? ''), MODEL_KINDS);
  if (p === null) return <p className="tl-hint">Nothing picked. Click a tree, bush or rock the rules grew (its trunk, or the ground under its crown).</p>;
  const label = name === undefined ? '…' : (name?.name ?? 'a model the project lacks');
  return (
    <div className="tl-world-plants__picked" aria-label="picked plant" data-plant={p.id} data-erased={p.erased ? '1' : '0'} data-moved={p.moved ? '1' : '0'}>
      <p className="tl-hint">
        <b>{label}</b> · {p.dressing} species {p.species + 1} · {p.id.startsWith('+') ? 'added by hand' : p.erased ? 'erased: restore it to have it back' : p.moved ? 'moved by hand' : 'as the rules grew it'}
      </p>
      <p className="tl-hint">
        at ({p.at[0].toFixed(2)}, {p.at[1].toFixed(2)}, {p.at[2].toFixed(2)}) m{p.erased ? '' : `, turned ${Math.round(p.yaw)}°, size ${p.scale.toFixed(2)}`}
      </p>
      {!p.erased && (
        <>
          <label className="tl-field" title="Its turn about up, degrees: one move of the plant where it stands.">
            <span className="tl-field__label">turn °</span>
            <NumberField aria="picked plant turn" value={Math.round(p.yaw * 10) / 10} placeholder="0" min={0} max={DRESSING_LIMITS.yawMax} step={15} onCommit={(v) => v !== undefined && b.plantAction({ yaw: v })} />
          </label>
          <label className="tl-field" title="Its uniform size: one move of the plant where it stands.">
            <span className="tl-field__label">size</span>
            <NumberField aria="picked plant size" value={Math.round(p.scale * 100) / 100} placeholder="1" min={DRESSING_LIMITS.scale.min} max={DRESSING_LIMITS.scale.max} step={0.05} onCommit={(v) => v !== undefined && b.plantAction({ scale: v })} />
          </label>
        </>
      )}
      <div className="tl-assets__row">
        <button type="button" className="tl-btn" aria-label="delete the picked plant" disabled={p.erased} title="Take it out (Delete): an erase the rules keep through every later generation; undo or Restore brings it back." onClick={() => b.plantAction('erase')}>
          Delete
        </button>
        <button type="button" className="tl-btn" aria-label="restore the picked plant" disabled={p.id.startsWith('+') || (!p.erased && !p.moved)} title="Put it back as its rules make it: its own place, turn and size." onClick={() => b.plantAction('restore')}>
          Restore
        </button>
      </div>
    </div>
  );
}

/** The large plants the rules grew: pick, move, delete, restore and add, and the Grow and Clear brushes. They are a generated set, never scene objects. */
function PlantsColumn(view: SceneModeView): JSX.Element {
  const { state, set, world } = useWorldBrush(view, 'plants');
  const t = PLANTS_TOOLS.find((x) => x.id === state.plants) ?? PLANTS_TOOLS[0];
  useWorldStatus(view, t.label, t.hint, world, { brush: false });
  const options = largeSpeciesOptions(view.host.voxelBrush.dressings);
  const names = useEntryNames(options.map((o) => o.model), MODEL_KINDS);
  const picked = options.find((o) => o.key === state.plantSpecies) ?? options[0] ?? null;
  return (
    <div className="tl-world-mode" aria-label="world plants tools">
      <Section title="Tool">
        <ToolGrid tools={PLANTS_TOOLS} active={state.plants} onPick={(id) => set({ plants: id as PlantsKind })} aria="world plants tool" cols={3} disabled={world === null} />
      </Section>
      {options.length === 0 && <p className="tl-hint">No scatter holds a large species yet: give a ground material's scatter one (Project → the material → Scatter → a species of class large). Trees, bushes and rocks then grow where its rules say.</p>}
      {state.plants === 'pick' ? (
        <Section title="Picked">
          <PickedPlantSection view={view} />
        </Section>
      ) : state.plants === 'clear' ? (
        <Section title="Brush">
          <SliderField label="Radius" aria="plants brush radius" value={state.plantRadius} min={PLANT_BRUSH_LIMITS.radiusMin} max={PLANT_BRUSH_LIMITS.radiusMax} step={0.5} unit="m" hint="Every plant whose foot stands this far from the click, across the ground, is taken out." onChange={(plantRadius) => set({ plantRadius })} />
        </Section>
      ) : (
        <Section title={state.plants === 'grow' ? 'Grows' : 'Adds'} aside={<span className="tl-sec__note">{picked === null ? '' : picked.dressingName}</span>}>
          <label className="tl-field">
            <span className="tl-field__label">species</span>
            <select className="tl-input" aria-label="plants add species" value={picked?.key ?? ''} disabled={options.length === 0} onChange={(e) => set({ plantSpecies: e.target.value })}>
              {options.map((o) => (
                <option key={o.key} value={o.key}>
                  {names.get(o.model) ?? o.model} · {o.dressingName} {o.species + 1}
                </option>
              ))}
            </select>
          </label>
          {state.plants === 'grow' ? (
            <SliderField label="Radius" aria="plants brush radius" value={state.plantRadius} min={PLANT_BRUSH_LIMITS.radiusMin} max={PLANT_BRUSH_LIMITS.radiusMax} step={0.5} unit="m" hint="The species grows this far round the click, by its own density, spacing, size and turn, on ground whose material names its scatter." onChange={(plantRadius) => set({ plantRadius })} />
          ) : (
            <>
              <SliderField label="Turn" aria="plants add turn" value={state.plantYaw} min={0} max={360} step={15} unit="°" hint="The added plant's turn about up." onChange={(plantYaw) => set({ plantYaw })} />
              <SliderField label="Size" aria="plants add size" value={state.plantScale} min={0.25} max={4} step={0.05} decimals={2} hint="The added plant's uniform size." onChange={(plantScale) => set({ plantScale })} />
            </>
          )}
        </Section>
      )}
      <p className="tl-hint">These plants are grown by the rules of the scatters their ground's materials name, and made again where the ground or the rules change; a hand edit here (a delete, a move, an added plant, a brush's erases and added plants) is kept through that. Each is one step on the undo line. They are drawn within the world's detail reach, their cells beyond it.</p>
    </div>
  );
}

const SELECT_HINT = SELECT_TOOLS[0].hint;

/** Box, copy, cut, paste: each paste one `copy` command. The editor holds the box, never its cells. */
function SelectColumn(view: SceneModeView): JSX.Element {
  const wb = useWorldBrush(view, 'select');
  const { state, set, world } = wb;
  const b = view.host.voxelBrush;
  const sel = b.select;
  const where = (grid: number): string => (grid === 0 ? 'the world' : 'a building\'s grid');
  useEditStatus({
    tool: 'Box',
    text: world === null ? NO_WORLD : (b.refusal ?? b.readout ?? (sel?.paste != null ? 'Click to paste here; R turns it, M mirrors it, Esc puts it down.' : SELECT_HINT)),
    keys: [{ keys: ['Ctrl', 'C'], label: 'Copy' }, { keys: ['Ctrl', 'X'], label: 'Cut' }, { keys: ['Ctrl', 'V'], label: 'Paste' }, ...(sel?.paste != null ? [{ keys: ['R'], label: 'Turn' }, { keys: ['M'], label: 'Mirror' }] : [])],
  });
  const act = (a: Parameters<typeof b.selectAction>[0]) => () => void b.selectAction(a);
  return (
    <div className="tl-world-mode" aria-label="world select tools" data-voxel-select={sel === null ? '' : JSON.stringify(sel)}>
      <Section title="Tool">
        <ToolGrid tools={SELECT_TOOLS} active="box" onPick={() => undefined} aria="world select tool" cols={3} disabled={world === null} />
      </Section>
      <Section title="Box" aside={<span className="tl-sec__note">{sel?.box == null ? '' : `${sel.box.size} · ${where(sel.box.grid)}`}</span>}>
        <SliderField label="Under" aria="world select depth" value={state.selectDepth} min={0} max={32} step={VOXEL_SIZE_M} unit="m" decimals={1} hint="How far the box reaches under the cells dragged over (the ground under a surface goes with it)." onChange={(selectDepth) => set({ selectDepth })} />
        <SliderField label="Over" aria="world select height" value={state.selectHeight} min={0} max={64} step={VOXEL_SIZE_M} unit="m" decimals={1} hint="How far the box reaches over the cells dragged over." onChange={(selectHeight) => set({ selectHeight })} />
        <div className="tl-assets__row">
          <button type="button" className="tl-btn" aria-label="copy the box" disabled={sel?.box == null} title="Hold the box to paste copies of it (Ctrl+C)." onClick={act('copy')}>
            Copy
          </button>
          <button type="button" className="tl-btn" aria-label="cut the box" disabled={sel?.box == null} title="Hold the box to move it: its paste leaves the cells where they were as air (Ctrl+X)." onClick={act('cut')}>
            Cut
          </button>
          <button type="button" className="tl-btn" aria-label="paste the box" disabled={sel?.held == null} title="Show the held box under the cursor; a click pastes it (Ctrl+V)." onClick={act('paste')}>
            Paste
          </button>
        </div>
      </Section>
      <Section title="Paste" aside={<span className="tl-sec__note">{sel?.held == null ? 'nothing held' : `${sel.held.move ? 'moving' : 'copying'} ${sel.held.size}`}</span>}>
        <div className="tl-assets__row">
          <button type="button" className="tl-btn" aria-label="turn the paste" disabled={sel?.paste == null} title="A quarter turn more, counter-clockwise seen from above (R)." onClick={act('turn')}>
            Turn {sel?.paste == null ? '' : `${sel.paste.turn * 90}°`}
          </button>
          <button type="button" className="tl-btn" aria-label="mirror the paste" disabled={sel?.paste == null} title="Mirror it across its middle (M)." onClick={act('mirror')}>
            Mirror {sel?.paste?.mirror == null ? '' : 'on'}
          </button>
        </div>
        <Segmented
          aria="world paste air"
          small
          options={[{ id: 'all', label: 'Air too', hint: 'The box\'s air is pasted as air: what stood there goes' }, { id: 'skip', label: 'Skip air', hint: 'Only the box\'s solid, liquid and fog cells are pasted: what stood there stays where the box held air' }]}
          value={state.skipAir ? 'skip' : 'all'}
          onChange={(v) => set({ skipAir: v === 'skip' })}
        />
      </Section>
      <p className="tl-hint">A copy stays in one grid: a box laid on the world pastes on the world, one laid on a building pastes on that building. Each paste is one step on the undo line; nothing is kept between sessions. Plants and stamped props are not copied: they follow their own rules and objects.</p>
      <LayersOf view={view} b={wb} />
    </div>
  );
}

const COLUMNS: Readonly<Record<string, (v: SceneModeView) => JSX.Element>> = { sculpt: SculptColumn, paint: PaintColumn, fill: FillColumn, spline: SplineColumn, flow: FlowColumn, rules: RulesColumn, plants: PlantsColumn, select: SelectColumn };

export const worldMode: SceneEditModeKind = {
  scope: 'scene',
  kind: 'world',
  label: 'World editor',
  action: 'Edit world',
  icon: 'terrain',
  component: 'voxelWorld',
  applies: (e) => worldNameOf(e) !== null,
  meta: (view) => {
    const world = editedWorld(view);
    return world === null ? 'no voxel world' : `Whole scene · voxel world ${world}`;
  },
  note: 'The brush edits the world\'s ground',
  chip: (
    <>
      Whole scene · <b>the world's ground is edited</b>
    </>
  ),
  rail: [
    { id: 'sculpt', label: 'Sculpt', glyph: 'sculpt', hint: 'Add, dig, smooth or flatten the ground with the brush.', navigate: WHAT_NAVIGATE },
    { id: 'paint', label: 'Paint', glyph: 'paint', hint: 'Paint a material and a wetness on the ground; with a gas picked, paint, erase and smooth fog.', navigate: WHAT_NAVIGATE },
    { id: 'fill', label: 'Fill', glyph: 'fill', hint: 'Fill a hollow with fog to a level, drain it, or make a water body in a basin.', navigate: WHAT_NAVIGATE },
    { id: 'spline', label: 'Splines', glyph: 'ramp', hint: 'Start a road, a path or a river as a spline that writes voxels.', navigate: WHAT_NAVIGATE },
    { id: 'flow', label: 'Flow', glyph: 'ramp', hint: 'Lay flow guides the water follows, and see which way it flows.', navigate: WHAT_NAVIGATE },
    { id: 'rules', label: 'Rules', glyph: 'rules', hint: 'Read what grows at a point of the ground and why not: the conditions at the cursor.', navigate: WHAT_NAVIGATE },
    { id: 'plants', label: 'Plants', glyph: 'scatter', hint: 'Pick, move, delete, restore or add the trees, bushes and rocks the rules grew, or grow and clear them with a brush.', navigate: WHAT_NAVIGATE },
    { id: 'select', label: 'Select', glyph: 'select', hint: 'Box cells of the world or a building, then copy or cut them and paste them elsewhere, turned or mirrored.', navigate: WHAT_NAVIGATE },
  ],
  tools: ['voxel-brush'],
  voxelWorld: ({ focus, entities }) => editedWorld({ focus, host: { entities } }),
  column: (view) => {
    const Column = COLUMNS[view.mode] ?? SculptColumn;
    return <Column key={view.mode} {...view} />;
  },
};
