/**
 * A recording as text: the input frames a run's steps ran on
 * (`ActionSource.record`), written to a file and read back for
 * `createRecordedActionSource`. Frames are plain data except for byte
 * arrays (network messages), which are written as hex under one tagged key
 * (`bytesJsonText`), so a recording is ordinary JSON any tool can read.
 *
 * Nothing secret is in it by construction: a secret send is recorded as its
 * length (`ActionFrame.netSent`), never its bytes.
 */
import { bytesJsonText, parseBytesJson } from '@thirdlight/shared';

import type { ActionFrame } from './actions';

/** The frames as recording text (one JSON array). */
export function recordingText(frames: readonly ActionFrame[]): string {
  return bytesJsonText(frames);
}

/** The frames of recording text, byte arrays restored (validated when the replay source is built). */
export function parseRecordingText(text: string): unknown[] {
  const parsed = parseBytesJson(text);
  if (!Array.isArray(parsed)) throw new Error('a recording is a list of input frames');
  return parsed;
}
