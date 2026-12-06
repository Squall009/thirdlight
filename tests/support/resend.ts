/**
 * Requests to a backend that runs on the test's own thread. Its long work (a far cache build, which tests run on that
 * thread, or a large import) can hold the event loop past the server's 5 s keep-alive timeout while fetch keeps idle
 * sockets for 4 s; when the loop comes back, fetch may write to an idle socket whose server timer fires before the
 * server reads it, and the server resets it before any answer (ECONNRESET, or undici's socket error). A browser sends
 * such a request again on a new socket; so do these, for a request a second send cannot apply twice. The pool may
 * hold several idle sockets that went stale in the same held loop, and a send again can take the next of them: each
 * reset socket leaves the pool, so a few sends reach a fresh one.
 */

/** Sends after the first while the socket was gone (more than the idle sockets one test's requests keep open). */
export const SOCKET_GONE_SENDS = 4;

/** A rejection of fetch for a socket the server reset or closed before answering. */
export function socketGone(e: unknown): boolean {
  return ['ECONNRESET', 'UND_ERR_SOCKET'].includes((e as { cause?: { code?: string } }).cause?.code ?? '');
}

/** A command body a second send cannot apply twice: a query, or a command whose request id the backend answers again. */
export function resendable(body: Record<string, unknown>): boolean {
  return typeof body['requestId'] === 'string' || String(body['op']).startsWith('query');
}

/** `send()`, and again (at most {@link SOCKET_GONE_SENDS} times) while its socket was gone, if `again`. */
export async function resendOnSocketGone<T>(send: () => Promise<T>, again = true): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await send();
    } catch (e) {
      if (!again || !socketGone(e) || tries >= SOCKET_GONE_SENDS) throw e;
    }
  }
}
