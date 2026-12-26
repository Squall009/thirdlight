import { describe, expect, it } from 'vitest';
import { serverAddresses } from './online-address';

const desktop = { port: 27_750, secureOnly: false };
const page = { port: 27_750, secureOnly: true };
const urls = (text: string, o = desktop): readonly string[] | string => {
  const a = serverAddresses(text, o);
  return a.ok ? a.urls : a.message;
};

describe('the address of a server as a player types it', () => {
  it('tries a near one without a certificate first, any other with one', () => {
    expect(urls('192.168.1.20')).toEqual(['ws://192.168.1.20:27750/play', 'wss://192.168.1.20:27750/play']);
    expect(urls('  games-pc:4000 ')).toEqual(['ws://games-pc:4000/play', 'wss://games-pc:4000/play']);
    expect(urls('play.example.com')).toEqual(['wss://play.example.com:27750/play', 'ws://play.example.com:27750/play']);
    expect(urls('203.0.113.7:80')).toEqual(['wss://203.0.113.7:80/play', 'ws://203.0.113.7:80/play']);
  });

  it('reads IPv6 addresses with and without brackets', () => {
    expect(urls('fd12::20')).toEqual(['ws://[fd12::20]:27750/play', 'wss://[fd12::20]:27750/play']);
    expect(urls('[2001:db8::1]:4000')).toEqual(['wss://[2001:db8::1]:4000/play', 'ws://[2001:db8::1]:4000/play']);
  });

  it('takes an address with a scheme at its word, ports and paths too', () => {
    expect(urls('wss://play.example.com')).toEqual(['wss://play.example.com/play']);
    expect(urls('ws://play.example.com:80')).toEqual(['ws://play.example.com:80/play']);
    expect(urls('wss://example.com/games/meadow')).toEqual(['wss://example.com/games/meadow']);
    expect(urls('example.com/games/meadow')).toEqual(['wss://example.com:27750/games/meadow', 'ws://example.com:27750/games/meadow']);
  });

  it('finds the server beside the page a link leads to, or the one the link names', () => {
    expect(urls('https://play.example.com/?join')).toEqual(['wss://play.example.com/play']);
    expect(urls('http://192.168.1.20:27750/index.html?join')).toEqual(['ws://192.168.1.20:27750/play']);
    expect(urls('https://example.com/meadow/')).toEqual(['wss://example.com/meadow/play']);
    expect(urls('https://games.example.com/meadow/?join=192.168.1.20')).toEqual(['ws://192.168.1.20:27750/play', 'wss://192.168.1.20:27750/play']);
    // A link that names a link is not followed round and round.
    expect(urls('https://a.example.com/?join=https://b.example.com/?join=x')).toEqual(['wss://a.example.com/play']);
  });

  it('keeps to secure connections on a secure page, but for this machine', () => {
    expect(urls('192.168.1.20', page)).toEqual(['wss://192.168.1.20:27750/play']);
    expect(urls('play.example.com', page)).toEqual(['wss://play.example.com:27750/play']);
    expect(urls('localhost', page)).toEqual(['ws://localhost:27750/play', 'wss://localhost:27750/play']);
    expect(urls('ws://192.168.1.20', page)).toBe('A game in the browser can only join servers with a secure address (https:// or wss://).');
  });

  it('says what is no address', () => {
    expect(urls('  ')).toBe('Type the address of a server.');
    for (const text of ['ftp://example.com', 'my server', 'host:port', 'example.com:99999', 'me:secret@example.com', '1:2:3', '[::1', 'http://', '/play']) expect(urls(text), text).toBe(`"${text}" is no address of a server.`);
    expect(urls('x'.repeat(200).concat(' y'))).toBe(`"${'x'.repeat(80)}…" is no address of a server.`);
  });
});
