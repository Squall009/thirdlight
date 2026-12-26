/**
 * A project a newer version saved, told from a broken one. The load refuses
 * what it does not know instead of leaving it out, which the next save would
 * lose; so such a project stops at the first new thing in it, with a problem
 * that alone reads as if a file were damaged or had to be put right by hand.
 */
import { REMOVED_FROM_ENGINE, SCENE_CAMERA_GONE } from '@thirdlight/project-model';

import type { LoadDetail } from './errors';

/** The codes for a name the model does not have: the problem's path ends with it. */
const NAME_CODES: ReadonlySet<string> = new Set(['component_unknown', 'field_unexpected', 'setting_unknown']);
/** The same of a project file's own keys and its recorded commands, whose codes also stand for broken ones. */
const NAME_TEXT = /\bunknown (?:key|field)\b|\bis not a known (?:mutation op|change type)\b/;
/** Every format above the one this version writes is refused in these words. */
const NEWER_FORMAT = /([^:]+) is newer than this engine reads\b/;
/** What a field's choice looks like ("ledge"); a color or a sentence does not. */
const CHOICE = /^[A-Za-z][\w-]*$/;

/**
 * What `problem` says this version does not know, in words for a person: a
 * name the project holds (`"climbable"`) or a format (`project format 9`).
 * Null for anything else: a file that does not read, a value out of range,
 * or what an older version had and this one no longer does.
 */
export function unknownToThisVersion(problem: LoadDetail | undefined): string | null {
  if (problem === undefined) return null;
  const { code, found, message, path } = problem;
  if (message.includes(REMOVED_FROM_ENGINE) || message === SCENE_CAMERA_GONE) return null;
  const format = NEWER_FORMAT.exec(message)?.[1];
  if (format !== undefined) return format.trim();
  const last = path.slice(path.lastIndexOf('/') + 1);
  const quoted = (name: string): string => `"${name.slice(0, 64)}"`;
  if (NAME_CODES.has(code)) return quoted(last);
  if (NAME_TEXT.test(message)) return quoted(typeof found === 'string' ? found : last);
  return code === 'field_value' && typeof found === 'string' && CHOICE.test(found) ? quoted(found) : null;
}

/** What to do with a project that holds `unknown`, for whoever asked for it. */
export const newerProjectHint = (unknown: string): string =>
  `the project holds something this version does not know (${unknown}), so a newer version of Thirdlight probably saved it last; the files are left untouched: open it with that version, or go on with a copy from a backup made before it. Taking it out of the files by hand loses what was made with it`;
