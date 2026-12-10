/**
 * The link conditions a play's network connections run under — a test
 * setting of Play and playtests (never project data, never in an export):
 * a one-way delay, jitter on it, a bandwidth limit each way and a forced
 * disconnect, all from one seed, so a bad link is the same bad link twice.
 * The game host's link conditioner applies them over whichever transport
 * the play uses.
 *
 * Pure: no I/O.
 */

/** How a play's links are made worse. Every field is optional; absent: no change. */
export interface NetLinkConditions {
  /** Added to each message's trip each way (ms). */
  readonly delayMs?: number;
  /** A further random share of up to this much each way (ms); messages stay in order. */
  readonly jitterMs?: number;
  /** Bytes a second each way (a message waits behind the ones before it). */
  readonly bandwidthBytesPerSecond?: number;
  /** The link drops this long after it opened (s), as a lost connection does (close 1006). */
  readonly disconnectAfterS?: number;
  /** The seed of the jitter (absent: 1). */
  readonly seed?: number;
}

/** The longest delay or jitter a link takes (ms). */
export const NET_LINK_DELAY_MAX_MS = 10_000;
/** The lowest bandwidth a link takes (bytes a second): a little above a dial-up modem. */
export const NET_LINK_BANDWIDTH_MIN = 1024;
/** The latest forced disconnect (s): a day. */
export const NET_LINK_DISCONNECT_MAX_S = 86_400;
/** The seed used when none is given. */
export const NET_LINK_DEFAULT_SEED = 1;

const FIELDS = ['delayMs', 'jitterMs', 'bandwidthBytesPerSecond', 'disconnectAfterS', 'seed'] as const;

/** The conditions checked and rebuilt field by field, or why not (`path`: the field). */
export function netLinkConditionsOf(value: unknown): { ok: true; value: NetLinkConditions } | { ok: false; path: string; message: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, path: '', message: `link conditions are an object of ${FIELDS.join(', ')}` };
  const v = value as Record<string, unknown>;
  for (const k of Object.keys(v)) if (!(FIELDS as readonly string[]).includes(k)) return { ok: false, path: `/${k.slice(0, 40)}`, message: `unknown link condition "${k.slice(0, 40)}" (${FIELDS.join(', ')})` };
  const num = (k: string, min: number, max: number, integer: boolean): string | null => {
    const x = v[k];
    if (x === undefined) return null;
    return typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max && (!integer || Number.isInteger(x)) ? null : `${k} is ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}`;
  };
  const checks: [string, string | null][] = [
    ['delayMs', num('delayMs', 0, NET_LINK_DELAY_MAX_MS, false)],
    ['jitterMs', num('jitterMs', 0, NET_LINK_DELAY_MAX_MS, false)],
    ['bandwidthBytesPerSecond', num('bandwidthBytesPerSecond', NET_LINK_BANDWIDTH_MIN, Number.MAX_SAFE_INTEGER, true)],
    ['disconnectAfterS', num('disconnectAfterS', 0, NET_LINK_DISCONNECT_MAX_S, false)],
    ['seed', num('seed', 0, 0xffffffff, true)],
  ];
  for (const [k, problem] of checks) if (problem !== null) return { ok: false, path: `/${k}`, message: problem };
  const out: { -readonly [K in keyof NetLinkConditions]: NetLinkConditions[K] } = {};
  if (v['delayMs'] !== undefined) out.delayMs = v['delayMs'] as number;
  if (v['jitterMs'] !== undefined) out.jitterMs = v['jitterMs'] as number;
  if (v['bandwidthBytesPerSecond'] !== undefined) out.bandwidthBytesPerSecond = v['bandwidthBytesPerSecond'] as number;
  if (v['disconnectAfterS'] !== undefined) out.disconnectAfterS = v['disconnectAfterS'] as number;
  if (v['seed'] !== undefined) out.seed = v['seed'] as number;
  return { ok: true, value: Object.freeze(out) };
}
