/**
 * The voxel brush's wiring, for the world edit mode and the structure
 * mode's hand edits: the Scene view's voxel brush tool armed by a mode, each
 * stroke sent as one `editVoxels` command (the command MCP sends; undo steps
 * it back on the project's one line), the tool's live readout and the last
 * refusal, and the project's voxel materials as the palettes show them (a
 * base material with its instances as its variants): ground and
 * construction for Add, those and the gases for Paint, the gases and the
 * liquids for the Fill rail. A fill's commands (a `flood` stroke, a water
 * body or a spline made by `createEntity`) go the same way, their answers
 * read for the leaks a refused flood names. The Rules rail's probe writes
 * nothing: what it reads under the pointer is kept here for its column. The
 * Plants rail's gesture sends the plant override commands the same way; the
 * plant it picked is kept here for its column, whose buttons act on it.
 * The Select rail's gesture sends its one `copy` command a paste the same
 * way; the boxes it holds are kept here for its column.
 *
 * A layered world's stroke lands on the layer the world mode's Layers panel
 * targets (`arm.layer`): a sculpt layer named on the voxel stroke, or a
 * column stroke (`editLayer`) on a height or paint layer or a mask, made
 * from the brush's stroke (session/voxel-layers.ts). A stroke's answer names
 * the layers over it that write where it landed; the panel's commands
 * (add, rename, switch, move, delete) and its reads go the same way.
 *
 * The editor never writes voxels itself: the view draws a stroke when the
 * change feed brings its chunks.
 *
 * Browser-only (React).
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import type { BiomeDef, DressingDef, MaterialDef } from '@thirdlight/project-model';
import type { BiomeProbeRead } from '../../session/biome-rules';
import type { FloodLeakPlace } from '../../session/envelope';
import { resolvedVoxelParts } from '@thirdlight/project-model/voxel-materials';

import { GAS_PALETTE_USES, LIQUID_PALETTE_USES, PAINT_PALETTE_USES, voxelPalette, type VoxelPaletteEntry } from '../../session/voxel-brush';
import type { WorldPalettes } from '../../session/world-mode';
import type { VoxelBrushArm, VoxelBrushCallbacks } from '../../viewport/voxel-brush-tool';
import type { RulesProbeRead } from '../../viewport/voxel-rules-probe';
import type { PlantsState } from '../../viewport/voxel-plants-gesture';
import type { SelectAction, SelectState } from '../../viewport/voxel-select-gesture';
import { biomeIdOf, biomeTableArgs, layerStrokeRequest, type BrushLayerTarget, type LayerStackRead } from '../../session/voxel-layers';
import type { ClientRef, ViewportRef } from './commands';

/** What a mode hears of its fills: the depth a gesture ended at, an object made. */
export type VoxelFillHandlers = Pick<VoxelBrushCallbacks, 'depth' | 'made'>;

export interface VoxelBrushTools {
  /** Arm the brush for a mode (null: off); `on`: what the mode hears of its fills. */
  arm(a: VoxelBrushArm | null, on?: VoxelFillHandlers): void;
  /** The voxel materials a brush on ground or construction offers, variants after their base. */
  readonly palette: readonly VoxelPaletteEntry[];
  /** Every palette of the world mode (`solid` is `palette`). */
  readonly palettes: WorldPalettes;
  /** Show fog in the Scene view by its density (the overlay) or as a game draws it. */
  gasOverlay(on: boolean): void;
  /** What the Rules rail's probe reads under the pointer, or where it was pinned (null: nothing). */
  readonly probe: RulesProbeRead | null;
  /** What the Plants rail's gesture has picked (null: off). */
  readonly plants: PlantsState | null;
  /** The Plants rail's buttons and fields on the picked plant: one plant command each (false: nothing picked to act on). */
  plantAction(act: 'erase' | 'restore' | { readonly yaw?: number; readonly scale?: number }): boolean;
  /** What the Select rail's gesture holds: the box laid, the box copied or cut, the paste in hand (null: off). */
  readonly select: SelectState | null;
  /** The Select rail's buttons, as its keys (false: nothing to do it to). */
  selectAction(act: SelectAction): boolean;
  /** The project's dressings (what the Rules rail answers from). */
  readonly dressings: readonly DressingDef[];
  /** The boxes of the props ground cover keeps clear of, as the view last read them (null: none). */
  coverClear(): Float32Array | null;
  /** What the stroke in flight holds, live (null: none). */
  readonly readout: string | null;
  /** Why the last stroke was not applied (null: none since the last one applied). */
  readonly refusal: string | null;
  /** What the last stroke should be known for (a world fog stroke in a structure's box; null: nothing). */
  readonly note: string | null;
  /** The layers the last stroke landed under that write where it landed (null: none), and its world. */
  readonly over: { readonly world: string; readonly layers: readonly number[] } | null;
  /** Counts the strokes answered (a panel reading the stack reads it again). */
  readonly strokes: number;
  /** A command of the Layers panel (`addVoxelLayer`, `setVoxelLayer`, `moveVoxelLayer`, `deleteVoxelLayer`): applied, or why not. */
  layerCommand(op: string, args: Record<string, unknown>): Promise<{ ok: true } | { ok: false; message: string }>;
  /** A world's stack and its compile's progress (null: not read). */
  layerStack(world: string): Promise<LayerStackRead | null>;
  /** The project's biomes (a biome layer's brush paints one; the Rules rail names them). */
  readonly biomes: readonly BiomeDef[];
  /** What a world's biome layer does at world column (x, z) and why (null: not read). */
  biomeProbe(world: string, x: number, z: number): Promise<BiomeProbeRead | null>;
  /** The layer the brush targets (the backend keeps the composite below it cached). */
  selectLayer(world: string, layer: number | null): void;
}

export function useVoxelBrush(deps: { clientRef: ClientRef; viewportRef: ViewportRef; materials: readonly MaterialDef[]; dressings: readonly DressingDef[]; biomes: readonly BiomeDef[] }): VoxelBrushTools {
  const { clientRef, viewportRef } = deps;
  const [readout, setReadout] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [probe, setProbe] = useState<RulesProbeRead | null>(null);
  const [plants, setPlants] = useState<PlantsState | null>(null);
  const [select, setSelect] = useState<SelectState | null>(null);
  const palettes = useMemo<WorldPalettes>(() => {
    const parts = resolvedVoxelParts(deps.materials);
    return { solid: voxelPalette(deps.materials, parts), paint: voxelPalette(deps.materials, parts, PAINT_PALETTE_USES), gas: voxelPalette(deps.materials, parts, GAS_PALETTE_USES), liquid: voxelPalette(deps.materials, parts, LIQUID_PALETTE_USES) };
  }, [deps.materials]);
  const palette = palettes.solid;
  const handlers = useRef<VoxelFillHandlers>({});
  /** Where the armed brush's strokes land (null: they name no layer). */
  const target = useRef<BrushLayerTarget | null>(null);
  const [over, setOver] = useState<VoxelBrushTools['over']>(null);
  const [strokes, setStrokes] = useState(0);

  const callbacks = useMemo<VoxelBrushCallbacks>(() => ({
    stroke: async (world, command) => {
      const c = clientRef.current;
      if (c === null) return;
      // A biome brush's biome missing from its layer's table goes into it first (its own step), then the stroke names its id.
      const t = target.current;
      if (t?.kind === 'biome' && t.id === null) {
        const read = await c.voxelLayers(world);
        const add = read?.layers == null ? null : biomeTableArgs(world, read.layers, t);
        if (add !== null) {
          const a = await c.command('setVoxelLayer', add, c.projection.revision);
          if (!a.ok) {
            const res = a.response as { code?: string; message?: string };
            setRefusal(`Biome: ${res.message ?? res.code ?? 'refused'}`);
            throw new Error(res.message ?? res.code ?? 'refused');
          }
        }
        const after = await c.voxelLayers(world);
        const l = after?.layers?.find((x) => x.id === t.layer);
        if (target.current === t) target.current = { ...t, id: l === undefined ? null : biomeIdOf(l, t.biome) };
      }
      const req = layerStrokeRequest(world, command, target.current);
      if (req === null) {
        setRefusal('This tool writes nothing into the selected layer: select a layer of its kind, or none for the Hand edits.');
        throw new Error('no layer for the tool');
      }
      const r = await c.command(req.op, req.args, c.projection.revision);
      setStrokes((n) => n + 1);
      if (r.ok) {
        setRefusal(null);
        const o = r.layers?.over;
        setOver(o !== undefined && o.length > 0 ? { world, layers: o } : null);
        return;
      }
      const res = r.response as { code?: string; message?: string };
      // A stroke over cells it does not change (a dig in the air) is no refusal worth saying.
      if (res.code === 'no_change') {
        setRefusal(null);
        return;
      }
      setRefusal(`Stroke: ${res.message ?? res.code ?? 'refused'}`);
      throw new Error(res.message ?? res.code ?? 'refused');
    },
    refused: (m) => setRefusal(m),
    readout: (t) => setReadout(t),
    noted: (t) => setNote(t),
    send: async (op, args) => {
      const c = clientRef.current;
      if (c === null) return { ok: false, code: 'network', message: 'not connected' };
      // A fill's or a paste's voxel stroke on the world's lattice lands on the targeted sculpt layer as a brush stroke does (a building's grid has no layers).
      const t = target.current;
      const command = (args as { command?: unknown }).command;
      const sent = op === 'editVoxels' && t?.kind === 'sculpt' && typeof command === 'object' && command !== null && (command as { grid?: unknown }).grid === 0 ? { ...args, command: { ...command, layer: t.layer } } : args;
      const r = await c.command(op, sent, c.projection.revision);
      if (r.ok) {
        setRefusal(null);
        return { ok: true, ...(r.createdId !== undefined ? { createdId: r.createdId } : {}) };
      }
      const res = r.response as { code?: string; message?: string; leaks?: FloodLeakPlace[] };
      return { ok: false, code: res.code ?? 'refused', message: res.message ?? res.code ?? 'refused', ...(res.leaks !== undefined ? { leaks: res.leaks } : {}) };
    },
    depth: (m) => handlers.current.depth?.(m),
    made: (what, id) => handlers.current.made?.(what, id),
    probe: (read) => setProbe(read),
    plants: (state) => setPlants(state),
    select: (state) => setSelect(state),
  }), [clientRef]);

  const arm = useCallback((a: VoxelBrushArm | null, on: VoxelFillHandlers = {}): void => {
    handlers.current = on;
    target.current = a?.layer ?? null;
    const v = viewportRef.current;
    if (v === null) return;
    if (a === null) {
      setReadout(null);
      setRefusal(null);
      setNote(null);
      setProbe(null);
      setPlants(null);
      setSelect(null);
      setOver(null);
    }
    v.voxelWorlds.brushTool(a, a === null ? null : callbacks);
  }, [viewportRef, callbacks]);

  const gasOverlay = useCallback((on: boolean): void => viewportRef.current?.voxelWorlds.gasOverlay(on), [viewportRef]);

  const coverClear = useCallback((): Float32Array | null => viewportRef.current?.voxelWorlds.coverClear() ?? null, [viewportRef]);
  const plantAction = useCallback((act: Parameters<VoxelBrushTools['plantAction']>[0]): boolean => viewportRef.current?.voxelWorlds.plantAction(act) ?? false, [viewportRef]);
  const selectAction = useCallback((act: SelectAction): boolean => viewportRef.current?.voxelWorlds.selectAction(act) ?? false, [viewportRef]);
  const { dressings } = deps;

  const layerCommand = useCallback(async (op: string, args: Record<string, unknown>): Promise<{ ok: true } | { ok: false; message: string }> => {
    const c = clientRef.current;
    if (c === null) return { ok: false, message: 'not connected' };
    const r = await c.command(op, args, c.projection.revision);
    if (r.ok) return { ok: true };
    const res = r.response as { code?: string; message?: string };
    return { ok: false, message: res.message ?? res.code ?? 'refused' };
  }, [clientRef]);
  const layerStack = useCallback((world: string): Promise<LayerStackRead | null> => clientRef.current?.voxelLayers(world) ?? Promise.resolve(null), [clientRef]);
  const biomeProbe = useCallback((world: string, x: number, z: number): Promise<BiomeProbeRead | null> => clientRef.current?.voxelBiomeProbe(world, x, z) ?? Promise.resolve(null), [clientRef]);
  const { biomes } = deps;
  const selectLayer = useCallback((world: string, layer: number | null): void => void clientRef.current?.selectVoxelLayer(world, layer), [clientRef]);

  return useMemo(() => ({ arm, gasOverlay, palette, palettes, readout, refusal, note, over, strokes, probe, plants, plantAction, select, selectAction, dressings, biomes, biomeProbe, coverClear, layerCommand, layerStack, selectLayer }), [arm, gasOverlay, palette, palettes, readout, refusal, note, over, strokes, probe, plants, plantAction, select, selectAction, dressings, biomes, biomeProbe, coverClear, layerCommand, layerStack, selectLayer]);
}
