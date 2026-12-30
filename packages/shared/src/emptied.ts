/**
 * Emptying a `Map` or `Set` that is filled again and again (every picture, every step).
 *
 * The browser keeps its entries in a table which `clear()` and each growth replace by a new one, made among the lasting
 * memory once the `Map` has been there for a while. Only a clean-up of all memory takes the tables left behind there,
 * and that holds the game up for several pictures, the sooner the more there are. A new `Map` costs the same to fill
 * and is gone with the next small clean-up, which nobody notices.
 */

/** `held` if nothing is in it, else a new one of its kind to use in its place (whoever keeps `held` keeps what is in it). */
export function emptied<K, V>(held: Map<K, V>): Map<K, V>;
export function emptied<T>(held: Set<T>): Set<T>;
export function emptied(held: Map<unknown, unknown> | Set<unknown>): Map<unknown, unknown> | Set<unknown> {
  if (held.size === 0) return held;
  return held instanceof Map ? new Map() : new Set();
}
