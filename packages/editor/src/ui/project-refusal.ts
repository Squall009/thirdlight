/** What the project picker says of a project that does not open. */

/** What the server's list says of it. */
export interface RefusedProject {
  code?: string;
  /** Why, among what the server did about it. */
  note?: string;
  /** The first problem alone, which names the file. */
  problem?: string;
  /** What that problem says this version does not know: a name in quotes, or a format. */
  unknown?: string;
  backups?: { last: string | null };
}

/** The codes of a project with a file that does not read: its problem names the file. */
const DAMAGED_CODES: ReadonlySet<string> = new Set(['envelope_invalid', 'manifest_invalid', 'content_invalid', 'scene_invalid']);

/** The words beside the project's name, and the sentence under it: what keeps it from opening and the way on (null: nothing is known). */
export function refusal(p: RefusedProject): { label: string; why: string | null } {
  const backedUp = p.backups?.last != null;
  // Nothing is wrong with this one's files, so nothing is to be put right in them.
  if (p.unknown !== undefined) {
    return {
      label: 'needs a newer version',
      why: `It holds something this version of Thirdlight does not know: ${p.unknown}. A newer version probably saved it last. Nothing in the project was changed. Open it with that version${backedUp ? ', or go on here with a copy from its backups, one made before that' : ''}.`,
    };
  }
  if (p.problem !== undefined && DAMAGED_CODES.has(p.code ?? '')) {
    return {
      label: 'damaged file',
      why: `${p.problem.replace(/\.$/, '')}. Nothing in the project was changed. Put back a good copy of this file, or correct it, then reload this page${backedUp ? '; or go on with a copy of the project from its backups' : ''}.`,
    };
  }
  return { label: p.code === 'folder_unavailable' ? 'folder unavailable' : `not loadable (${p.code ?? 'unknown'})`, why: p.note ?? null };
}
