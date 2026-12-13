/**
 * "part for rig of <asset>" on a model asset: a skinned mesh made on another
 * model's skeleton (a chest, boots), worn in a character's slot and moved by
 * its animator. The choice is one `setAssetOptions {partFor}` (one undo); a
 * part with bones the rig lacks is refused and the bones are named here.
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import { MODEL_KINDS, RefPicker } from './catalog/RefPicker';

interface Props {
  assetId: string;
  partFor: string | null;
  /** Send the change; resolves to the note to show (null: accepted). */
  onChange: (rig: string | null) => Promise<string | null>;
}

export function PartForField(p: Props): JSX.Element {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => setNote(null), [p.assetId]);
  return (
    <div className="tl-field" title="A part: a skinned mesh made on another model's skeleton, worn in a character's slot and moved by its animator">
      <span className="tl-field__label">part for rig of</span>
      <RefPicker
        aria="part for rig of"
        kinds={MODEL_KINDS}
        value={p.partFor ?? ''}
        none="— not a part —"
        onPick={(id) => {
          if (id === p.assetId) return;
          void p.onChange(id === '' ? null : id).then(setNote);
        }}
      />
      {note !== null && (
        <small className="tl-hint" aria-label="part for rig check">
          {note}
        </small>
      )}
    </div>
  );
}
