/**
 * The socket transport of `NetHost`: binary messages over the socket
 * constructor of the thread it runs in (a browser page or worker, Node).
 *
 * This file is the only engine code that names that constructor. The
 * export's scan refuses the name everywhere else in the shipped scripts and
 * allows it here in exactly one form (`globalThis.` and the name), so a
 * second way to reach the network cannot slip into a build.
 *
 * A text frame a server sends arrives as its UTF-8 bytes; everything the
 * engine sends is binary.
 */
import { NET_SEND_BUFFER_BYTES } from '@thirdlight/runtime';
import type { NetLink, NetLinkEvents, NetTransport } from './net-host';

/** The part of the socket the transport uses. */
interface SocketLike {
  binaryType: string;
  readonly bufferedAmount: number;
  readonly readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
}
type SocketCtor = new (url: string) => SocketLike;

/** The socket's open state. */
const OPEN = 1;

/** The transport over this thread's sockets, or null where the thread has none. */
export function socketTransport(): NetTransport | null {
  const Ctor = globalThis.WebSocket as unknown as SocketCtor | undefined;
  if (typeof Ctor !== 'function') return null;
  const encoder = new TextEncoder();
  return {
    connect(url: string, events: NetLinkEvents): NetLink {
      const s = new Ctor(url);
      s.binaryType = 'arraybuffer';
      s.onopen = () => events.open();
      s.onmessage = (ev) => {
        const d = ev.data;
        if (d instanceof ArrayBuffer) events.message(new Uint8Array(d));
        else if (ArrayBuffer.isView(d)) events.message(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
        else if (typeof d === 'string') events.message(encoder.encode(d));
      };
      s.onerror = () => events.error('the connection failed');
      s.onclose = (ev) => events.close(ev.code, ev.reason);
      return {
        send(data: Uint8Array): 'sent' | 'full' | 'closed' {
          if (s.readyState !== OPEN) return 'closed';
          if (s.bufferedAmount + data.byteLength > NET_SEND_BUFFER_BYTES) return 'full';
          s.send(data);
          return 'sent';
        },
        buffered: () => s.bufferedAmount,
        close(code?: number, reason?: string): void {
          s.close(code, reason);
        },
      };
    },
  };
}
