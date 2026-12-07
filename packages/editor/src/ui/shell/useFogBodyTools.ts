/**
 * Fog bodies in the editor: the Inspector's fog body section sends its
 * fields as one `setComponent` of the `fogBody` (the backend writes the gas
 * with it, one undo step). The world mode's Fill rail makes one by a drag.
 *
 * The editor never writes the fog itself: MCP sends the same commands.
 *
 * Browser-only (React).
 */
import { useCallback, useMemo, useState } from 'react';

import type { StructureMaterialChoice } from '../../session/structure-shape';
import type { ClientRef } from './commands';

/** A fog body as the component holds it. */
export interface FogBodyValue {
  readonly world: string;
  readonly size: readonly [number, number, number];
  readonly material: number;
  readonly density: number;
  readonly fade: number;
  readonly patchiness?: number;
  readonly patchMetres?: number;
}

export interface FogBodyTools {
  /** The project's gas voxel materials (by id). */
  readonly gases: readonly StructureMaterialChoice[];
  /** One `setComponent` of a body's whole value. */
  set(entityId: string, value: FogBodyValue): Promise<boolean>;
  /** Why the last change was refused (null: none since one was applied). */
  readonly refusal: string | null;
}

export function useFogBodyTools(deps: { clientRef: ClientRef; materials: readonly StructureMaterialChoice[] }): FogBodyTools {
  const { clientRef } = deps;
  const [refusal, setRefusal] = useState<string | null>(null);
  const gases = useMemo(() => deps.materials.filter((m) => m.use === 'gas').sort((a, b) => a.id - b.id), [deps.materials]);
  const set = useCallback(async (entityId: string, value: FogBodyValue): Promise<boolean> => {
    const c = clientRef.current;
    if (c === null) return false;
    const r = await c.command('setComponent', { entityId, component: 'fogBody', value }, c.projection.revision);
    if (r.ok) {
      setRefusal(null);
      return true;
    }
    const res = r.response as { code?: string; message?: string };
    if (res.code === 'no_change') return true;
    setRefusal(`Fog: ${res.message ?? res.code ?? 'refused'}`);
    return false;
  }, [clientRef]);
  return { gases, set, refusal };
}
