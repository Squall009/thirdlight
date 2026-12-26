import { describe, expect, it } from 'vitest';
import { isNearHost, isOwnHost } from './near-host';

describe('where a host leads', () => {
  it('tells this machine', () => {
    for (const h of ['localhost', 'LOCALHOST', 'game.localhost', '127.0.0.1', '127.8.9.10', '::1', '[::1]', '::ffff:127.0.0.1']) expect(isOwnHost(h), h).toBe(true);
    for (const h of ['', '192.168.1.20', '1127.0.0.1', '127.example.com', 'localhost.example.com', '::2']) expect(isOwnHost(h), h).toBe(false);
  });

  it('tells the networks this machine is in from the internet', () => {
    const near = ['localhost', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.20', '169.254.7.7', '100.64.0.1', '100.127.1.1', '[fd12:3456::1]', 'fe80::1%eth0', 'febf::1', '::ffff:192.168.0.4', 'games-pc', 'games-pc.', 'Games-PC.local', 'pc.lan', 'pc.home.arpa'];
    for (const h of near) expect(isNearHost(h), h).toBe(true);
    const far = ['', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '100.63.0.1', '100.128.0.1', '169.253.0.1', '2001:db8::1', 'fec0::1', 'play.example.com', 'local.example.com', '::ffff:8.8.8.8'];
    for (const h of far) expect(isNearHost(h), h).toBe(false);
  });
});
