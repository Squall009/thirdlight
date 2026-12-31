/**
 * The frame profile capture as the page names it and the desktop shell recognises it: the file name (made from when
 * it was saved, so names sort by time) and the page query that asks a game to write one every so many seconds.
 * Shared here because the shell (which imports nothing else of the engine) saves only a file whose name is exactly
 * this pattern, and the page makes that name.
 */

/** The page's query field: `?capture=60` writes one capture a minute while the game runs. */
export const PROFILE_CAPTURE_QUERY = 'capture';

/** The shortest window (seconds): a shorter one would spend more of the page on writing captures than on the game. */
export const PROFILE_CAPTURE_MIN_SECONDS = 10;

/** A capture file's name and nothing else (no folder, no other characters). */
export const PROFILE_CAPTURE_FILE_PATTERN = /^thirdlight-profile-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.json$/;

/** The file name of a capture saved at `isoDate` (an ISO 8601 UTC time): its milliseconds dropped, colons made dashes. */
export function profileCaptureFileNameAt(isoDate: string): string {
  return `thirdlight-profile-${isoDate.replace(/\.\d+Z$/, 'Z').replace(/[:]/g, '-')}.json`;
}

/** A window length read from a flag or query value: whole seconds, at least {@link PROFILE_CAPTURE_MIN_SECONDS}; otherwise why not. */
export function profileCaptureSeconds(value: string): { ok: true; seconds: number } | { ok: false; problem: string } {
  if (!/^\d{1,6}$/.test(value)) return { ok: false, problem: `"${value}" is not a whole number of seconds; no capture` };
  const seconds = Number(value);
  if (seconds < PROFILE_CAPTURE_MIN_SECONDS) return { ok: false, problem: `${seconds} s is under ${PROFILE_CAPTURE_MIN_SECONDS} s; no capture` };
  return { ok: true, seconds };
}


/**
 * The page flags a desktop build may pass to the game (`--tl-page=<name>=<value>`), each with the values it takes:
 * diagnostic comparisons only, so an A/B runs from Steam's launch options without a build. Nothing free-form, nothing
 * that reaches the network, a save or code.
 */
export const SHELL_PAGE_FLAGS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  occlusion: Object.freeze(['off']),
  frameRateCap: Object.freeze(['30', '60', '120', 'none']),
  poseSkip: Object.freeze(['off']),
  springs: Object.freeze(['off']),
  lateCopies: Object.freeze(['same']),
  rowMerge: Object.freeze(['off']),
  staticShift: Object.freeze(['off']),
  turns: Object.freeze(['off']),
  shadowView: Object.freeze(['off']),
  textures: Object.freeze(['all']),
});

/** One `<name>=<value>` page flag checked against {@link SHELL_PAGE_FLAGS}, or why it is refused. */
export function shellPageFlag(text: string): { ok: true; name: string; value: string } | { ok: false; problem: string } {
  const m = /^([A-Za-z]+)=([A-Za-z0-9]+)$/.exec(text);
  if (m === null) return { ok: false, problem: `"${text}" is not a <name>=<value> page flag` };
  const values = Object.prototype.hasOwnProperty.call(SHELL_PAGE_FLAGS, m[1]!) ? SHELL_PAGE_FLAGS[m[1]!]! : null;
  if (values === null) return { ok: false, problem: `${m[1]} is not a page flag a desktop build passes (${Object.keys(SHELL_PAGE_FLAGS).join(', ')})` };
  if (!values.includes(m[2]!)) return { ok: false, problem: `${m[1]}=${m[2]}: ${m[1]} takes ${values.join(', ')}` };
  return { ok: true, name: m[1]!, value: m[2]! };
}

/** A CPU profile the desktop shell writes beside a capture (`--tl-cpu-profile`): the capture's time, its own suffix. */
export const CPU_PROFILE_FILE_PATTERN = /^thirdlight-cpu-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.cpuprofile$/;
/** The one trace window the desktop shell writes (`--tl-trace`). */
export const TRACE_FILE_PATTERN = /^thirdlight-trace-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.json$/;
