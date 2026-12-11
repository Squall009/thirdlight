/**
 * The last network messages a play's simulation saw, for tools (a game
 * observation's `netMessages`, the playtest CLI's file): a ring of the
 * newest `NET_MESSAGE_LOG_SIZE`, each with its step's local time, its
 * endpoint, its direction, its length and its first bytes.
 *
 * A secret send (a password) keeps its length only: no byte of it enters
 * the ring, and no decoder is shown it.
 *
 * A game names its own messages: the decoder it registers
 * (`ctx.net.decoder`) is asked once as each message enters the ring and its
 * answer is kept beside it. The protocol is the game's; the engine only
 * stores the name. A decoder that throws names nothing (said once in the
 * play log).
 *
 * The ring is a diagnostic: nothing in it feeds the simulation, the run
 * digest or a recording.
 */
import { bytesToHex } from '@thirdlight/shared';

/** How many messages the ring keeps (both directions, every endpoint). */
export const NET_MESSAGE_LOG_SIZE = 256;
/** How many of a message's first bytes the ring keeps. */
export const NET_MESSAGE_HEAD_BYTES = 16;
/** The longest name a decoder's answer is kept as (characters). */
export const NET_MESSAGE_NAME_MAX = 64;

export type NetMessageDirection = 'in' | 'out';

/** A game's namer of its messages: a short name, or null when it does not know the message. */
export type NetMessageDecoder = (data: Uint8Array, direction: NetMessageDirection) => string | null | undefined;

/** One message as the ring keeps it. */
export interface NetMessageEntry {
  /** Its place in the play's messages (1 for the first; grows by one a message, both directions). */
  readonly seq: number;
  /** The local time (ms) of the step that received or sent it; null before the clock's first reading. */
  readonly time: number | null;
  readonly endpoint: string;
  readonly direction: NetMessageDirection;
  /** Its length (bytes). */
  readonly length: number;
  /** Its first bytes as hex ('' for a secret send). */
  readonly head: string;
  /** A secret send: its length only. */
  readonly secret?: true;
  /** The game's decoder's name for it. */
  readonly name?: string;
}

/** The ring as tools read it. */
export interface NetMessageLogView {
  /** Messages seen in all (the newest's `seq`). */
  readonly total: number;
  /** The newest messages, oldest first (at most `NET_MESSAGE_LOG_SIZE`). */
  readonly messages: readonly NetMessageEntry[];
}

/** The ring and the decoders of a play. */
export class NetMessageLog {
  private readonly ring: (NetMessageEntry | undefined)[] = new Array<NetMessageEntry | undefined>(NET_MESSAGE_LOG_SIZE);
  private total = 0;
  private readonly decoders = new Map<string, NetMessageDecoder>();
  private readonly failed = new Set<string>();

  constructor(private readonly log: (message: string) => void) {}

  /** Register (or with null remove) an endpoint's decoder. */
  setDecoder(endpoint: string, decoder: NetMessageDecoder | null): void {
    this.failed.delete(endpoint);
    if (decoder === null) this.decoders.delete(endpoint);
    else this.decoders.set(endpoint, decoder);
  }

  /** A message the simulation received or sent (`data` null: a secret send of `length` bytes). */
  add(time: number | null, endpoint: string, direction: NetMessageDirection, data: Uint8Array | null, length: number): void {
    this.total += 1;
    const name = data === null ? undefined : this.nameOf(endpoint, data, direction);
    const entry: NetMessageEntry = Object.freeze({
      seq: this.total,
      time,
      endpoint,
      direction,
      length,
      head: data === null ? '' : bytesToHex(data.subarray(0, NET_MESSAGE_HEAD_BYTES)),
      ...(data === null ? { secret: true as const } : {}),
      ...(name !== undefined ? { name } : {}),
    });
    this.ring[(this.total - 1) % NET_MESSAGE_LOG_SIZE] = entry;
  }

  /** The newest `limit` messages (all the ring holds by default), oldest first. */
  view(limit = NET_MESSAGE_LOG_SIZE): NetMessageLogView {
    const n = Math.max(0, Math.min(limit, this.total, NET_MESSAGE_LOG_SIZE));
    const messages: NetMessageEntry[] = [];
    for (let s = this.total - n; s < this.total; s += 1) messages.push(this.ring[s % NET_MESSAGE_LOG_SIZE]!);
    return { total: this.total, messages };
  }

  private nameOf(endpoint: string, data: Uint8Array, direction: NetMessageDirection): string | undefined {
    const decode = this.decoders.get(endpoint);
    if (decode === undefined) return undefined;
    try {
      const name = decode(data, direction);
      return typeof name === 'string' && name.length > 0 ? name.slice(0, NET_MESSAGE_NAME_MAX) : undefined;
    } catch (e) {
      if (!this.failed.has(endpoint)) {
        this.failed.add(endpoint);
        this.log(`ctx.net.decoder("${endpoint.slice(0, 40)}") threw: ${e instanceof Error ? e.message : String(e)}`.slice(0, 256));
      }
      return undefined;
    }
  }
}
