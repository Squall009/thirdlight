/** What a project copied from a backup is called. */
import { NAME_MAX } from '@thirdlight/project-model/limits';

import { stamp } from '../session/format-when';

/** The project's own name, and which day the copy is of. */
export function copyName(name: string, iso: string, locale?: string): string {
  const tail = ` (backup of ${stamp(iso, locale)})`;
  return `${name.slice(0, NAME_MAX - tail.length)}${tail}`;
}
