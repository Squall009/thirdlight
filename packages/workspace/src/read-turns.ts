/**
 * Long reads in turns. A landscape of some kilometres is hundreds of megabytes of files, and each is read and hashed
 * on the backend's own thread as the world is opened: whoever reads them gives the thread back every so many bytes, so
 * other requests are answered in between. Counted in bytes, never timed, so the same files make the same turns; a
 * world smaller than one turn is read in one go.
 */

/** Bytes read and hashed in one turn: some ten milliseconds of the thread. */
export const READ_TURN_BYTES = 8 * 1024 * 1024;

export class ReadTurns {
  private bytes = 0;
  /** Turns ended (counted). */
  ended = 0;

  constructor(private readonly most: number = READ_TURN_BYTES) {}

  /** Counts `bytes` read: null while the turn goes on, else what to wait for before the next read. */
  after(bytes: number): Promise<void> | null {
    this.bytes += bytes;
    if (this.bytes < this.most) return null;
    this.bytes = 0;
    this.ended++;
    return new Promise((ok) => setImmediate(ok));
  }
}
