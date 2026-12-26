/**
 * The header's note while a voxel world's distant view waits for the edits:
 * it follows them on Done, or now at the press of a button.
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';

import type { HeldFarView } from '../shell/useHeldFarView';

export function DistantViewNote({ held }: { held: HeldFarView }): JSX.Element | null {
  if (held.view === 'current') return null;
  return (
    <span className="tl-emh__note" role="status" aria-label="distant view">
      {held.view === 'updating' ? (
        'Updating the distant view\u2026'
      ) : (
        <>
          The distant view updates on Done
          <button type="button" className="tl-btn tl-btn--small" title="The ground far from the camera is drawn from a coarser copy, made again when you press Done. Make it now and go on editing." onClick={held.update}>
            Update now
          </button>
        </>
      )}
    </span>
  );
}
