/**
 * What whoever runs a server types at it: one line, one order. The answers
 * are lines for them alone; what happens in the game is in the log.
 */
import type { GameServer, ServerSeat } from './server';

const HELP: readonly (readonly [words: string, what: string])[] = [
  ['players', 'who is here, with their numbers'],
  ['say <words>', 'show the words on everybody\'s screen'],
  ['kick <number or name> [why]', 'send a player away'],
  ['ban <number or name> [why]', 'send a player away and keep them out while the server runs'],
  ['save', 'save the game now'],
  ['restart', 'start the game over for everybody'],
  ['status', 'how the server is doing'],
  ['stop', 'save and stop the server'],
];

/** The first word of a line (or the words between quotes), and the rest. */
function firstWord(line: string): readonly [string, string] {
  const m = /^\s*(?:"([^"]*)"|(\S+))\s*([\s\S]*)$/.exec(line);
  return m === null ? ['', ''] : [m[1] ?? m[2] ?? '', m[3]!.trim()];
}

/** The player somebody means: by number, by name, or by how their name begins when only one does (else: why nobody is). */
function playerMeant(word: string, seats: readonly ServerSeat[]): ServerSeat | string {
  const name = word.toLowerCase();
  const exact = seats.find((s) => String(s.slot) === word) ?? seats.find((s) => s.name.toLowerCase() === name);
  if (exact !== undefined) return exact;
  const begins = name === '' ? [] : seats.filter((s) => s.name.toLowerCase().startsWith(name));
  if (begins.length === 1) return begins[0]!;
  return begins.length > 1 ? `More than one player's name begins with "${word}": use the number (type players).` : `There is no player "${word}" (type players to see who is here).`;
}

const minutes = (seconds: number): string => (seconds < 3600 ? `${Math.floor(seconds / 60)} min` : `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`);

/** Do what a line says. Returns the lines to answer with. */
export async function serverCommand(server: GameServer, line: string): Promise<readonly string[]> {
  const [word, rest] = firstWord(line);
  const seats = server.seats();
  switch (word.toLowerCase()) {
    case '':
      return [];
    case 'help':
    case '?': {
      const wide = Math.max(...HELP.map(([words]) => words.length));
      return HELP.map(([words, what]) => `  ${words.padEnd(wide)}  ${what}`);
    }
    case 'players':
      return seats.length === 0 ? ['Nobody is here.'] : seats.map((s) => `  ${String(s.slot).padStart(2)}  ${s.name}${s.playing ? (s.ping === null ? '' : `  ${Math.round(s.ping)} ms`) : '  (loading)'}  from ${s.address === '' ? 'this machine' : s.address}`);
    case 'say':
      if (rest === '') return ['say what? say <words>'];
      server.say(rest);
      return [seats.length === 0 ? 'Nobody is here to read it.' : 'Everybody sees it.'];
    case 'kick':
    case 'ban': {
      const [who, why] = firstWord(rest);
      if (who === '') return [`${word.toLowerCase()} whom? Type players to see who is here.`];
      const seat = playerMeant(who, seats);
      if (typeof seat === 'string') return [seat];
      return server.kick(seat.slot, why, word.toLowerCase() === 'ban') ? [] : [`${seat.name} is gone already.`];
    }
    case 'save': {
      const problem = await server.save();
      return problem === null ? ['The game is saved.'] : [];
    }
    case 'restart':
      server.restart();
      return ['The game starts over.'];
    case 'status': {
      const { frames, busyMs, longestMs, late } = server.load();
      const memory = process.memoryUsage().rss;
      return [
        `  ${seats.length} of ${server.settings.maxPlayers} players${server.resting ? '; the game stands still until somebody joins' : ''}`,
        `  running for ${minutes(process.uptime())}, ${Math.round(memory / 1024 / 1024)} MB of memory`,
        ...(frames === 0 ? [] : [`  a frame takes ${(busyMs / frames).toFixed(1)} ms of the ${(1000 / 60).toFixed(1)} ms it has (the longest since the last look: ${longestMs.toFixed(0)} ms${late > 0 ? `; the game fell behind ${late} times` : ''})`]),
      ];
    }
    case 'stop':
    case 'quit':
    case 'exit':
      void server.stop(rest === '' ? undefined : rest);
      return [];
    default:
      return [`There is no command "${word}". Type help for a list.`];
  }
}
