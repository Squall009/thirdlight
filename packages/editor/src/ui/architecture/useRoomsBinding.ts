/**
 * Deriving a project preset from an engine starter for a rooms object (the
 * Inspector's rooms section): the rooms that wore the starter wear the new
 * preset. Rooms bound to a block layer went with block layers.
 */
import type { ArchitectureComponent, GraphDocument } from '@thirdlight/project-model';
import { ARCHITECTURE_PRESET_KIND } from '@thirdlight/runtime';

import type { ClientRef, ReportFailure } from '../shell/commands';
import { withPresetSwapped } from '../../session/room-draw';
import type { PickOption } from './preset-choices';

/**
 * A project preset deriving from `base` (an engine starter: its sliders
 * read-only), worn in its place by every room of rooms object `roomsId`
 * (null: none yet). Two commands: callers run it as one undo step.
 * Resolves the new preset's id (null: refused).
 */
export async function derivePreset(clientRef: ClientRef, graphs: readonly GraphDocument[], presets: readonly PickOption[], base: string, roomsId: string | null, reportFailure: ReportFailure): Promise<string | null> {
  const c = clientRef.current;
  if (!c) return null;
  const ids = new Set(graphs.map((g) => g.graphId));
  let id = `${base}-1`;
  for (let i = 2; ids.has(id); i++) id = `${base}-${i}`;
  const name = `${presets.find(([p]) => p === base)?.[1] ?? base} (own)`;
  const made = await c.command('setGraph', { graph: { graphId: id, kind: ARCHITECTURE_PRESET_KIND, name, graph: { nodes: [{ id: 'preset', type: 'preset', position: [0, 0], data: { style: '', base, sheet: '' } }], edges: [] } } }, c.projection.revision);
  reportFailure('Derive a preset', made);
  if (!made.ok) return null;
  // The rooms that wore the starter wear the new preset (its sliders are the project's).
  const arch = roomsId === null ? undefined : (c.projection.getEntity(roomsId)?.components['architecture'] as ArchitectureComponent | undefined);
  const next = arch === undefined ? undefined : withPresetSwapped(arch, base, id);
  if (arch !== undefined && next !== undefined && roomsId !== null && JSON.stringify(next) !== JSON.stringify(arch)) {
    const r = await c.setComponent(roomsId, 'architecture', next, c.projection.revision);
    reportFailure('Derive a preset', r);
  }
  return id;
}
