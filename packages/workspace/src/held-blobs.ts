/**
 * Blobs a command makes (terrain tiles, a spline's made mesh), held until
 * the command is accepted and then published to the project's store, so a
 * refused command leaves none behind.
 */
import type { CommandError } from '@thirdlight/commands';

import { publishBlob } from './content-store';
import { contentCtx } from './service-content';
import type { Core, ProjectSession } from './session';

/** A blob made by a command, held until it is accepted. */
export interface HeldBlob {
  readonly digest: string;
  readonly bytes: Uint8Array;
}

/** Publish the blobs a passed command made (null: all stored). */
export function publishHeldBlobs(core: Core, s: ProjectSession, blobs: readonly HeldBlob[]): CommandError | null {
  for (const b of blobs) {
    const put = publishBlob(core, contentCtx(s), { digest: b.digest, byteLength: b.bytes.byteLength, source: { kind: 'bytes', bytes: b.bytes } });
    if (!put.ok) return put.error;
  }
  return null;
}
