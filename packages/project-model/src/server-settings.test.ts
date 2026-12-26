/**
 * The settings file of a game's server: written for the game it comes with,
 * read back the same, and every slip in it named with its line.
 */
import { describe, expect, it } from 'vitest';

import { defaultServerSettings, hostedServerSettings, readServerSettings, serverGameOf, serverSettingsText, type ServerGame, type ServerSettings } from './server-settings';

const GAME: ServerGame = serverGameOf(
  {
    projectId: 'cave-dive',
    players: { max: 8 },
    saveSchema: { slots: 3 },
    scenes: [{ sceneId: 'title' }, { sceneId: 'cave' }],
    online: {
      scene: 'cave',
      options: [
        { id: 'friendly_fire', type: 'switch', default: false, label: 'Friendly fire', help: 'Players can hurt each other.' },
        { id: 'rounds', type: 'number', default: 3, min: 1, max: 9, whole: true },
        { id: 'level', type: 'choice', default: 'hard', choices: ['easy', 'hard'], label: 'Difficulty' },
        { id: 'motto', type: 'text', default: 'say "hi"' },
      ],
    },
  },
  'Cave Dive',
);
const read = (text: string, game = GAME): ServerSettings => {
  const r = readServerSettings(text, game);
  expect(r).toMatchObject({ ok: true, notes: [] });
  return (r as { settings: ServerSettings }).settings;
};
const problems = (text: string, game = GAME): readonly string[] => {
  const r = readServerSettings(text, game);
  return r.ok ? [] : r.problems;
};

describe('server.toml', () => {
  it('is written for its game, and says the same when nobody changed it', () => {
    const text = serverSettingsText(GAME);
    expect(text.split('\n\n\n')).toEqual([
      `# Settings of the server of Cave Dive.
#
# A line that begins with # is a note. Change what you like, save the file and
# start the server again: it reads the file when it starts.

# What players see when they look for games.
name = "Cave Dive"

# Shown to everybody who joins. \\n begins a new line.
message = ""

# Players have to type this to join. Empty: everybody can.
password = ""

# How many can play at once: 1 to 8.
max_players = 8

# true: the game stands still while nobody plays. false: it goes on.
pause_when_empty = true

# The scene it starts in, when it does not go on from a save. Empty: where the
# game starts. One of: title, cave
scene = "cave"`,
      `[network]
# The port players connect to (TCP). A server at home is reached from the
# internet only when the router passes this port on to it.
port = 27750

# Listen at one of this machine's addresses only. Empty: at all of them.
address = ""

# Whoever looks for games on the local network finds this one (UDP port 27750).
announce = true

# The game opens in a browser at this server's address, and joins it. Browsers
# play only over a secure connection: it takes a certificate (below), or a web
# server that has one in front.
web = true

# The files with the certificate and its key (PEM). Write a path with a \\ in it
# between single quotes: 'C:\\certs\\server.pem'
certificate = ""
key = ""`,
      `[saves]
# true: the game goes on from the last save. false: it starts afresh, and its
# next save replaces the last one.
continue = true

# Save this often while somebody plays (minutes). It also saves when the last
# player leaves and when the server stops; 0: only then.
every_minutes = 5

# Which of the game's 3 save slots it uses.
slot = 1`,
      `[game]
# The game's own options.

# Friendly fire: Players can hurt each other.
# true or false
friendly_fire = false

# a whole number from 1 to 9
rounds = 3

# Difficulty
# one of easy, hard
level = "hard"

motto = "say \\"hi\\""
`,
    ]);
    expect(read(text)).toEqual(defaultServerSettings(GAME));
    expect(defaultServerSettings(GAME)).toEqual({
      name: 'Cave Dive',
      message: '',
      password: '',
      maxPlayers: 8,
      pauseWhenEmpty: true,
      scene: 'cave',
      network: { port: 27750, address: '', announce: true, web: true, certificate: '', key: '' },
      saves: { continue: true, everyMinutes: 5, slot: 1 },
      options: { friendly_fire: false, rounds: 3, level: 'hard', motto: 'say "hi"' },
    });
  });

  it('leaves out what its game has not', () => {
    const plain = serverGameOf({ projectId: 'plain', players: { max: 2 }, online: {} });
    const text = serverSettingsText(plain);
    expect(text).not.toMatch(/\[saves\]|\[game\]|scene/);
    expect(read(text, plain)).toMatchObject({ name: 'plain', maxPlayers: 2, scene: null, options: {} });
    // What another version of the game had is passed over, and said.
    expect(readServerSettings('[saves]\nslot = 1\n[game]\nrounds = 3\n', plain)).toMatchObject({ ok: true, notes: ['line 2: this game keeps no saves; slot is passed over', 'line 4: this game has no option rounds; it is passed over'] });
  });

  it('takes what was changed, the default elsewhere', () => {
    expect(read('name = "Ours"\nmax_players = 4\nscene = "title"\n[network]\nport = 443\ncertificate = \'C:\\a.pem\'\nkey = "b.pem"\n[saves]\nevery_minutes = 0\n[game]\nlevel = "easy"\n')).toMatchObject({
      name: 'Ours',
      maxPlayers: 4,
      scene: 'title',
      network: { port: 443, certificate: 'C:\\a.pem', key: 'b.pem', announce: true },
      saves: { everyMinutes: 0, slot: 1 },
      options: { level: 'easy', rounds: 3 },
    });
    expect(read('')).toEqual(defaultServerSettings(GAME));
  });

  it('names every slip with its line, and what was meant', () => {
    expect(problems('pasword = "x"\nmax_players = 9\nport = 3\nscene = "attic"\n[network]\nport = "x"\nkey = "b.pem"\n[game]\nrounds = 2.5\nlevel = "medium"\nname = Ours\n[other]\na = 1\n')).toEqual([
      'line 1: there is no setting pasword; password is one',
      'line 2: max_players: it is a whole number from 1 to 8',
      'line 3: there is no setting port',
      'line 4: scene: it is one of title, cave',
      'line 6: port: it is a whole number from 1 to 65535',
      'line 7: a certificate and its key go together: name both files, or none',
      'line 9: rounds: it is a whole number from 1 to 9',
      'line 10: level: it is one of easy, hard',
      'line 11: name: a text is written between quotes: "Ours"',
      'line 13: there is no setting a in [other]',
    ]);
  });

  it('of a game a player hosts: what they chose where it fits, no web page, the default elsewhere', () => {
    const defaults = defaultServerSettings(GAME);
    expect(hostedServerSettings(GAME, {})).toEqual({ ...defaults, network: { ...defaults.network, web: false } });
    expect(hostedServerSettings(GAME, { name: 'Ann', password: 'sesame', maxPlayers: 3, port: 4000, continue: false, options: { rounds: 5, level: 'easy' } })).toMatchObject({
      name: 'Ann',
      password: 'sesame',
      maxPlayers: 3,
      network: { port: 4000, web: false },
      saves: { continue: false },
      options: { rounds: 5, level: 'easy', motto: 'say "hi"' },
    });
    // What a script or another version of the game asks for and this one does not have.
    expect(hostedServerSettings(GAME, { name: '', maxPlayers: 99, port: 0, options: { rounds: 'many', gone: 1 } })).toEqual(hostedServerSettings(GAME, {}));
  });
});
