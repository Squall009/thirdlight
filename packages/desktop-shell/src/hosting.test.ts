import { describe, expect, it } from 'vitest';

import { desktopOnlineQuery, type DesktopOnlineState } from '@thirdlight/shared';

import { Hosting, type HostOrder, type HostProcess, type HostReport } from './hosting';
import type { LanFound } from './lan';

/** A server's process that does what the test says. */
class Process implements HostProcess {
  readonly told: HostOrder[] = [];
  killed = false;
  private readonly ears: { report: (r: HostReport) => void; gone: (code: number) => void }[] = [];
  tell = (o: HostOrder): void => void this.told.push(o);
  listen = (report: (r: HostReport) => void, gone: (code: number) => void): void => void this.ears.push({ report, gone });
  kill = (): void => void (this.killed = true);
  says(r: HostReport): void {
    for (const e of this.ears) e.report(r);
  }
  ends(code = 0): void {
    for (const e of this.ears) e.gone(code);
  }
}

function setUp(): { hosting: Hosting; started: Process[]; looks: { changed: (g: readonly LanFound[]) => void; stopped: boolean }[]; lines: string[]; ask: (q: string) => DesktopOnlineState } {
  const started: Process[] = [];
  const looks: { changed: (g: readonly LanFound[]) => void; stopped: boolean }[] = [];
  const lines: string[] = [];
  const hosting = new Hosting({
    start: () => {
      const p = new Process();
      started.push(p);
      return p;
    },
    look: (changed) => {
      const look = { changed, stopped: false };
      looks.push(look);
      return Promise.resolve(() => void (look.stopped = true));
    },
    addresses: () => ['192.168.1.4', '10.0.0.2'],
    name: 'Meadow',
    saves: '/saves',
    log: (l) => lines.push(l),
  });
  return { hosting, started, looks, lines, ask: (q) => hosting.ask(q) };
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const host = (settings: Record<string, unknown>): string => desktopOnlineQuery({ host: settings });

describe('hosting from a desktop build', () => {
  it('starts one server with what the player chose, says how it is, and stops it', async () => {
    const { started, ask, lines } = setUp();
    expect(ask('')).toEqual({ hosted: null, games: [] });
    expect(ask(host({ password: 'a&b' })).hosted).toEqual({ state: 'starting', port: 0, message: '', addresses: [] });
    await settle();
    // Asked twice, it is one server.
    ask(host({ password: 'again' }));
    await settle();
    expect(started.length).toBe(1);
    expect(started[0]!.told).toEqual([{ op: 'start', name: 'Meadow', saves: '/saves', settings: { password: 'a&b' } }]);
    started[0]!.says({ op: 'open', port: 27_751 });
    started[0]!.says({ op: 'log', line: 'Ann joined' });
    expect(ask('').hosted).toEqual({ state: 'open', port: 27_751, message: '', addresses: ['192.168.1.4:27751', '10.0.0.2:27751'] });
    expect(lines).toEqual(['server: Ann joined']);
    expect(ask('stop').hosted).toBeNull();
    expect(started[0]!.told.at(-1)).toEqual({ op: 'stop' });
    // The next one starts once this one has kept its game.
    ask(host({}));
    await settle();
    expect(started.length).toBe(1);
    started[0]!.ends();
    await settle();
    expect(started.length).toBe(2);
    expect(ask('').hosted!.state).toBe('starting');
  });

  it('says why a game could not be hosted, and that it is over when its server is gone', async () => {
    const { started, ask } = setUp();
    ask(host({}));
    await settle();
    started[0]!.says({ op: 'failed', message: 'port 27750 is taken' });
    started[0]!.ends(1);
    expect(ask('').hosted).toEqual({ state: 'failed', port: 0, message: 'port 27750 is taken', addresses: [] });
    ask(host({}));
    await settle();
    started[1]!.ends(3);
    expect(ask('').hosted!.message).toBe('The game could not be hosted: its server ended at once (3).');
    ask(host({}));
    await settle();
    started[2]!.says({ op: 'open', port: 5 });
    started[2]!.ends(1);
    expect(ask('').hosted).toBeNull();
    expect(ask('host=nonsense').hosted!.state).toBe('failed');
  });

  it('ends with the program: the game is kept first', async () => {
    const { hosting, started, ask } = setUp();
    ask(host({}));
    await settle();
    let over = false;
    void hosting.end().then(() => (over = true));
    await settle();
    expect([over, started[0]!.told.at(-1)]).toEqual([false, { op: 'stop' }]);
    started[0]!.ends();
    await settle();
    expect(over).toBe(true);
    await setUp().hosting.end();
  });

  it('looks for games while it is asked to, and tells which run the same build', async () => {
    const { looks, ask } = setUp();
    ask('look=b1');
    await settle();
    const game = { name: 'Ann', address: '192.168.1.4:27750', players: 1, maxPlayers: 4, locked: false, port: 27_750 };
    looks[0]!.changed([{ ...game, build: 'b1' }, { ...game, name: 'Old', build: 'b0' }]);
    expect(ask('look=b1').games.map((g) => [g.name, g.fits])).toEqual([['Ann', true], ['Old', false]]);
    expect(Object.keys(ask('').games[0]!)).toEqual(['name', 'address', 'players', 'maxPlayers', 'locked', 'fits']);
    expect(ask('look=').games).toEqual([]);
    await settle();
    expect([looks.length, looks[0]!.stopped]).toEqual([1, true]);
    // Asked for and called off at once: nobody looks.
    ask('look=b1');
    ask('look=');
    await settle();
    expect(looks.length).toBe(1);
  });
});
