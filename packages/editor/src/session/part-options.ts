/**
 * A model asset marked as a part of a rig ("Part for"), as the asset panel
 * shows it: the command's refusal turned into the note beside the field. A
 * part whose bones the rig lacks is refused by the backend
 * (`part_bones_missing`, the bones named), so the panel shows the bones it
 * names and keeps the old value; any other refusal shows its message.
 */
import type { CommandResult } from './command-sender';

/** The note beside "Part for" after a change (null: it was accepted). */
export function partForNote(r: CommandResult | undefined): string | null {
  if (r === undefined || r.ok) return null;
  const e = r.response;
  if (e.ok) return null;
  if (e.code === 'part_bones_missing' && Array.isArray(e.found)) {
    const more = /and (\d+) more/.exec(e.message ?? '');
    return `refused: bones the rig lacks: ${(e.found as unknown[]).map(String).join(', ')}${more !== null ? ` and ${more[1]} more` : ''}`;
  }
  return `refused: ${e.message ?? e.code}`;
}
