/**
 * A recording as text: the input frames a run's steps ran on
 * (`ActionSource.record`), written to a file and read back for
 * `createRecordedActionSource`, with the run's start arguments in its header
 * (`recordingFileParts`: the player's browser and system families, and who
 * was in the game), so a replay starts from the values the run had. Frames are plain data except for
 * byte arrays (network messages), which are written as hex under one tagged
 * key (`bytesJsonText`), so a recording is ordinary JSON any tool can read.
 *
 * Nothing secret is in it by construction: a secret send is recorded as its
 * length (`ActionFrame.netSent`), never its bytes; the header holds family
 * names, never a user-agent string.
 */
import { recordingFileParts, type RecordingStart } from '@thirdlight/project-model';
import { bytesJsonText, parseBytesJson } from '@thirdlight/shared';

import type { ActionFrame } from './actions';

/** The frames as recording text, with the run's start arguments (absent: a bare list, whose replay takes the defaults). */
export function recordingText(frames: readonly ActionFrame[], start?: RecordingStart): string {
  return bytesJsonText(start !== undefined ? { start: { system: { browser: start.system.browser, os: start.system.os }, ...(start.players !== undefined ? { players: start.players } : {}) }, frames } : frames);
}

/** A recording's start arguments (null: none recorded) and its frames, byte arrays restored (validated when the replay source is built). */
export function parseRecording(text: string): { start: RecordingStart | null; frames: unknown[] } {
  const parts = recordingFileParts(parseBytesJson(text));
  if (!Array.isArray(parts.frames)) throw new Error('a recording is a list of input frames');
  return { start: parts.start, frames: parts.frames };
}

/** The frames of recording text, byte arrays restored (validated when the replay source is built). */
export function parseRecordingText(text: string): unknown[] {
  return parseRecording(text).frames;
}
