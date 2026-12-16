/**
 * A recording file's shape: the input frames a run's steps ran on, with the run's start arguments the frames do not
 * carry (the player's browser and system families, read once at the start and outside the step digest) in a header,
 * so a replay starts from the same values. `{ start: { system }, frames: [...] }`; a bare list of frames (a recording
 * from before the header) has no start arguments, and its replay takes the defaults. Pure: no I/O.
 */
import { isPlainObject, isSystemFamilies, type SystemFamilies } from '@thirdlight/shared';

/** The start arguments a recording's run began with. */
export interface RecordingStart {
  /** The player's browser and system families scripts read (`ctx.system`). */
  readonly system: SystemFamilies;
}

/** A parsed recording file's value: its start arguments (null: none recorded, or not readable) and its frames value (unchecked). */
export function recordingFileParts(parsed: unknown): { readonly start: RecordingStart | null; readonly frames: unknown } {
  if (Array.isArray(parsed)) return { start: null, frames: parsed };
  if (!isPlainObject(parsed)) return { start: null, frames: parsed };
  const start = parsed['start'];
  const system = isPlainObject(start) ? start['system'] : undefined;
  return { start: isSystemFamilies(system) ? { system: Object.freeze({ browser: system.browser, os: system.os }) } : null, frames: parsed['frames'] };
}
