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

