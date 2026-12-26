/**
 * What a character may do with a voxel material's cells, in the Inspector:
 * whether they are marked climbable, and then whether it hangs from their
 * edges, climbs their sides and jumps over them (`voxel.climb`). An instance
 * shows what its parent says until it says something itself.
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';
import { CLIMB_MARK_FIELDS, climbMarkOf, type ClimbMark } from '@thirdlight/project-model/climb-marks';

const ROWS: Readonly<Record<(typeof CLIMB_MARK_FIELDS)[number], { label: string; title: string }>> = {
  ledges: { label: 'ledges', title: 'a character hangs from the edges along its top' },
  walls: { label: 'walls', title: 'a character climbs its sides' },
  vault: { label: 'vault', title: 'a character jumps over it where it is low enough' },
};

export function ClimbCard(p: { own: ClimbMark | undefined; inherited: ClimbMark | undefined; onSet: (climb: ClimbMark | undefined) => void }): JSX.Element {
  const marked = p.own !== undefined || p.inherited !== undefined;
  const says = climbMarkOf({ ...p.inherited, ...p.own });
  // Turned off, a variant of a marked material says so itself: it would take its parent's mark otherwise.
  const none = p.inherited === undefined ? undefined : { ledges: false, walls: false, vault: false };
  const on = marked && CLIMB_MARK_FIELDS.some((k) => says[k]);
  return (
    <>
      <label className="tl-field tl-field--inline" title="a character can hold its cells, in the ground and in structures (what it takes is its player controller's)">
        <input type="checkbox" aria-label="voxel climbable" checked={on} onChange={(e) => p.onSet(e.target.checked ? {} : none)} />
        <span className="tl-field__label">climbable</span>
      </label>
      {on &&
        CLIMB_MARK_FIELDS.map((k) => (
          <label key={k} className="tl-field tl-field--inline" title={ROWS[k].title}>
            <input type="checkbox" aria-label={`voxel climb ${k}`} checked={says[k]} onChange={(e) => p.onSet({ ...p.own, [k]: e.target.checked })} />
            <span className="tl-field__label">{ROWS[k].label}</span>
          </label>
        ))}
    </>
  );
}
