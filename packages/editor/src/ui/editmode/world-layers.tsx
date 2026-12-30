/**
 * The world editor's Layers panel: the edited world's layer stack, top
 * first (a kind's glyph, the name, on or off), and what the brush writes
 * into. A row is clicked to select it as the brush's target (a manual layer;
 * the session model routes each tool to the selected layer of its kind, else
 * the Hand edits), renamed by a double-click, dragged onto another row (or
 * stepped with its arrows) to move it, switched, deleted. Add makes a manual
 * layer over the selected one. A 2D layer's mask is painted by the brush
 * while Mask is on; Erase makes a paint layer's or a mask's stroke take away.
 * A biome layer takes the Paint rail's stroke as the biome picked here.
 * The compile's progress is read while it runs.
 *
 * Every control is one command of the world (session/voxel-layers.ts), the
 * one MCP sends, one step on the project's undo line; the panel reads the
 * stack again after each, and after each stroke.
 *
 * Browser-only (React).
 */
import { useCallback, useEffect, useState, type DragEvent, type JSX } from 'react';

import type { MaterialDef } from '@thirdlight/project-model';
import type { VoxelBrushTools } from '../shell/useVoxelBrush';
import { addLayerArgs, ADDABLE_LAYER_KINDS, deleteArgs, dropArgs, groupsOf, LAYER_BRUSH_START, LAYER_KIND_INFO, layerRows, progressLine, renameArgs, stepArgs, switchArgs, targetLine, type BrushLayerTarget, type LayerBrushState, type LayerRail, type LayerStackRead } from '../../session/voxel-layers';
import { Section, Segmented } from './controls';
import { BiomePicker } from './world-biome';
import { MaterialGroupsEditor } from './world-groups';
import { Glyph } from './glyphs';

/** How often the panel reads the stack again while its compile runs (ms). */
const PROGRESS_POLL_MS = 1000;

/** What the panel remembers of each world for the page: the layer selected, Mask, Erase. */
const remembered = new Map<string, LayerBrushState>();

/** The edited world's stack (read again after each command and stroke, and while it compiles) and the panel's brush settings. */
export interface WorldLayers {
  readonly read: LayerStackRead | null;
  readonly state: LayerBrushState;
  set(patch: Partial<LayerBrushState>): void;
  /** Read the stack again now. */
  refresh(): void;
}

export function useWorldLayers(tools: VoxelBrushTools, world: string | null): WorldLayers {
  const [read, setRead] = useState<LayerStackRead | null>(null);
  const [state, setState] = useState<LayerBrushState>(() => (world === null ? LAYER_BRUSH_START : (remembered.get(world) ?? LAYER_BRUSH_START)));
  const [tick, setTick] = useState(0);
  const { layerStack, selectLayer, strokes } = tools;
  useEffect(() => {
    setState(world === null ? LAYER_BRUSH_START : (remembered.get(world) ?? LAYER_BRUSH_START));
  }, [world]);
  useEffect(() => {
    if (world === null) return setRead(null);
    let live = true;
    void layerStack(world).then((r) => {
      if (live && r !== null) setRead(r);
    });
    return () => {
      live = false;
    };
  }, [world, layerStack, strokes, tick]);
  // While it compiles, the progress is read again.
  const compiling = (read?.pending.columns ?? 0) > 0;
  useEffect(() => {
    if (!compiling) return;
    const t = setTimeout(() => setTick((n) => n + 1), PROGRESS_POLL_MS);
    return () => clearTimeout(t);
  }, [compiling, read]);
  const set = useCallback(
    (patch: Partial<LayerBrushState>): void => {
      if (world === null) return;
      const next = { ...(remembered.get(world) ?? LAYER_BRUSH_START), ...patch };
      remembered.set(world, next);
      setState(next);
      if (patch.selected !== undefined) selectLayer(world, patch.selected);
    },
    [world, selectLayer],
  );
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { read, state, set, refresh };
}

/** The panel: the rows, Add, the target line, Mask and Erase, the compile's progress. */
export function LayersSection({ tools, world, layers, rail, target, materials }: { materials: readonly MaterialDef[]; tools: VoxelBrushTools; world: string; layers: WorldLayers; rail: LayerRail; target: BrushLayerTarget | null }): JSX.Element {
  const { read, state, set, refresh } = layers;
  const [problem, setProblem] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [grouping, setGrouping] = useState(false);
  const stack = read?.layers ?? null;
  const run = async (op: string, args: Record<string, unknown> | null): Promise<boolean> => {
    if (args === null) return false;
    const r = await tools.layerCommand(op, args);
    setProblem(r.ok ? null : r.message);
    refresh();
    return r.ok;
  };
  const rows = stack === null ? [] : layerRows(stack);
  const selected = stack?.find((l) => l.id === state.selected) ?? null;
  const selectedRow = rows.find((r) => r.layer.id === state.selected) ?? null;
  const drop = (onto: number) => (e: DragEvent): void => {
    e.preventDefault();
    if (stack !== null && dragged !== null) void run('moveVoxelLayer', dropArgs(world, stack, dragged, onto));
    setDragged(null);
  };
  return (
    <Section title="Layers" aside={<span className="tl-sec__note">{read === null ? '' : progressLine(read.pending).split(';')[0]}</span>}>
      <ul className="tl-world-layers" aria-label="world layers" data-layers={stack === null ? '' : JSON.stringify(stack.map((l) => [l.id, l.kind, l.on ? 1 : 0]))} data-selected={state.selected ?? ''}>
        {rows.map(({ layer: l, manual, movable, deletable, switchable }) => (
          <li
            key={l.id}
            className={`tl-world-layers__row${l.id === state.selected ? ' is-active' : ''}${l.on ? '' : ' is-off'}${manual ? '' : ' is-generated'}`}
            draggable={movable}
            onDragStart={() => setDragged(l.id)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={drop(l.id)}
            title={`${LAYER_KIND_INFO[l.kind].label}: ${LAYER_KIND_INFO[l.kind].hint}`}
          >
            <button type="button" className="tl-world-layers__pick" aria-label={`select layer ${l.name}`} aria-pressed={l.id === state.selected} onClick={() => set({ selected: l.id === state.selected ? null : l.id })} onDoubleClick={() => manual && setRenaming(l.id)}>
              <Glyph name={LAYER_KIND_INFO[l.kind].glyph} size={16} />
              {renaming === l.id ? (
                <input
                  className="tl-input"
                  aria-label={`rename layer ${l.name}`}
                  defaultValue={l.name}
                  autoFocus
                  onBlur={(e) => {
                    setRenaming(null);
                    void run('setVoxelLayer', renameArgs(world, l, e.target.value));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <span>{l.name}</span>
              )}
            </button>
            <input type="checkbox" aria-label={`layer ${l.name} on`} title={switchable ? 'On: the layer is part of the world' : 'The base is always on'} checked={l.on} disabled={!switchable} onChange={() => void run('setVoxelLayer', switchArgs(world, l))} />
            {movable && (
              <>
                <button type="button" className="tl-btn tl-btn--small" aria-label={`move layer ${l.name} up`} disabled={stack === null || stepArgs(world, stack, l.id, 'up') === null} onClick={() => void run('moveVoxelLayer', stack === null ? null : stepArgs(world, stack, l.id, 'up'))}>
                  ↑
                </button>
                <button type="button" className="tl-btn tl-btn--small" aria-label={`move layer ${l.name} down`} disabled={stack === null || stepArgs(world, stack, l.id, 'down') === null} onClick={() => void run('moveVoxelLayer', stack === null ? null : stepArgs(world, stack, l.id, 'down'))}>
                  ↓
                </button>
              </>
            )}
            {deletable && (
              <button type="button" className="tl-btn tl-btn--small" aria-label={`delete layer ${l.name}`} title="Delete the layer (undo brings it back)" onClick={() => void run('deleteVoxelLayer', deleteArgs(world, l))}>
                <Glyph name="trash" size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="tl-assets__row" role="group" aria-label="add a layer">
        {ADDABLE_LAYER_KINDS.map((k) => (
          <button key={k} type="button" className="tl-btn tl-btn--small" aria-label={`add a ${k} layer`} title={`${LAYER_KIND_INFO[k].hint} Added over the selected layer.`} onClick={() => void run('addVoxelLayer', addLayerArgs(world, stack, k, state.selected))}>
            + {LAYER_KIND_INFO[k].label}
          </button>
        ))}
        <button type="button" className="tl-btn tl-btn--small" aria-label="edit the material groups" aria-pressed={grouping} title={LAYER_KIND_INFO.groups.hint} onClick={() => setGrouping((g) => !g)}>
          {LAYER_KIND_INFO.groups.label}
        </button>
      </div>
      {(grouping || selected?.kind === 'groups') && <MaterialGroupsEditor key={world} world={world} stack={stack} materials={materials} send={(args) => run('setMaterialGroups', args)} />}
      {selectedRow?.masked === true && (
        <Segmented
          aria="layer brush writes"
          small
          options={[{ id: 'layer', label: 'Layer', hint: 'The brush writes the layer itself' }, { id: 'mask', label: 'Mask', hint: 'The brush paints where the layer acts: its mask (Sculpt\'s Dig or Erase takes it away)' }]}
          value={state.mask ? 'mask' : 'layer'}
          onChange={(v) => set({ mask: v === 'mask' })}
        />
      )}
      {selected?.kind === 'biome' && !state.mask && <BiomePicker biomes={tools.biomes} value={state.biome} onChange={(biome) => set({ biome })} />}
      {(selected?.kind === 'paint' || (selectedRow?.masked === true && state.mask)) && (
        <Segmented aria="layer brush erase" small options={[{ id: 'paint', label: 'Paint', hint: 'A stroke adds' }, { id: 'erase', label: 'Erase', hint: 'A stroke takes away' }]} value={state.erase ? 'erase' : 'paint'} onChange={(v) => set({ erase: v === 'erase' })} />
      )}
      <p className="tl-hint" data-layer-target={target === null ? '' : JSON.stringify(target)}>
        {targetLine(stack, target, rail)}
      </p>
      {read !== null && read.pending.columns > 0 && <p className="tl-hint">{progressLine(read.pending)}</p>}
      {problem !== null && (
        <p className="tl-prop__error" role="alert">
          {problem}
        </p>
      )}
    </Section>
  );
}
