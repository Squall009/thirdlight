/**
 * Where a host name or an address leads, by how it is written: to this
 * machine, into a network it is in, or out into the internet. Nothing is
 * looked up, so a name can only be told by its form.
 */

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
/** The endings of names a home's or an office's own network gives out. */
const NEAR_NAMES = /\.(?:local|lan|home|internal|home\.arpa)$/;

/** A host without what an address wraps it in: brackets, an IPv6 zone, an IPv4 address inside an IPv6 one, a last dot. */
const plain = (host: string): string => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.)/, '').replace(/\.$/, '');

/** Whether a host is this machine. */
export function isOwnHost(host: string): boolean {
  const h = plain(host);
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || (V4.test(h) && h.startsWith('127.'));
}

/**
 * Whether a host is this machine or one of its own networks: a private or
 * link-local address, one of a carrier's or a virtual private network
 * (100.64.0.0/10), a name without a domain or one only such a network knows.
 */
export function isNearHost(host: string): boolean {
  if (isOwnHost(host)) return true;
  const h = plain(host);
  const v4 = V4.exec(h);
  if (v4 !== null) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  // Unique local (fc00::/7) and link-local (fe80::/10) addresses.
  if (h.includes(':')) return /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(h);
  return h !== '' && (!h.includes('.') || NEAR_NAMES.test(h));
}
