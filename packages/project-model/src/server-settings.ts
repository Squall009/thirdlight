/**
 * The settings of a game's server: the file `server.toml` an operator edits
 * (what is in it, what it may be, and the file as an export writes it), and
 * the same settings as the server program takes them.
 *
 * The file is written for the game it comes with: its players at most, its
 * scenes, its save slots and the options the project declares
 * (`content.online.options`) are named in the notes, so nobody has to look
 * anything up. Reading it is strict where a slip would open the server or
 * leave it unreachable (a misspelt `password`), and says the line.
 *
 * Pure: no I/O.
 */
import { closestText, parseToml, tomlText, type TomlValue } from '@thirdlight/shared';

import { gameOptionProblem, gameOptionValues, ONLINE_LIMITS, resolveOnline, type GameOption, type GameOptionValue, type OnlineConfig, type ResolvedOnline } from './online';
import { MAX_PLAYERS } from './players';

/** The settings file beside a dedicated server's start script. */
export const SERVER_SETTINGS_FILE = 'server.toml';

/** What the settings have to know of the game. */
export interface ServerGame {
  readonly projectId: string;
  /** The game's name as players know it. */
  readonly name: string;
  readonly maxPlayers: number;
  readonly online: ResolvedOnline;
  /** Its save slots (0: it keeps no saves). */
  readonly saveSlots: number;
  readonly scenes: readonly string[];
}

/** The parts of a build's manifest the settings are about. */
export interface ServerManifest {
  readonly projectId: string;
  readonly players?: { readonly max: number };
  readonly online?: OnlineConfig;
  readonly saveSchema?: { readonly slots: number };
  readonly scenes?: readonly { readonly sceneId: string }[];
}

export function serverGameOf(manifest: ServerManifest, name = manifest.projectId): ServerGame {
  return {
    projectId: manifest.projectId,
    name,
    maxPlayers: Math.min(MAX_PLAYERS, manifest.players?.max ?? 1),
    online: resolveOnline(manifest.online ?? {}),
    saveSlots: manifest.saveSchema?.slots ?? 0,
    scenes: (manifest.scenes ?? []).map((s) => s.sceneId),
  };
}

export interface ServerSettings {
  readonly name: string;
  readonly message: string;
  /** '' for none. */
  readonly password: string;
  readonly maxPlayers: number;
  /** While nobody is there the game stands still. */
  readonly pauseWhenEmpty: boolean;
  /** The scene it starts in (null: where the game starts). */
  readonly scene: string | null;
  readonly network: {
    /** 0: any free one (a game a player hosts). */
    readonly port: number;
    /** '' for all of the machine's. */
    readonly address: string;
    readonly announce: boolean;
    readonly web: boolean;
    /** PEM files ('' for none). */
    readonly certificate: string;
    readonly key: string;
  };
  readonly saves: {
    readonly continue: boolean;
    /** 0: only when the last player leaves and when the server stops. */
    readonly everyMinutes: number;
    readonly slot: number;
  };
  readonly options: Readonly<Record<string, GameOptionValue>>;
}

/** A setting of the file: what an option is, the section it stands in and the lines above it. */
interface Setting extends GameOption {
  readonly section: string;
  readonly notes: readonly string[];
}

const TEXT = ONLINE_LIMITS.text;
/** Sections in the file's order, with the notes under their heads. */
const SECTIONS: readonly (readonly [name: string, notes: readonly string[]])[] = [
  ['', []],
  ['network', []],
  ['saves', []],
  ['game', ['The game\'s own options.']],
];

/** Every setting of a game's server, in the file's order. */
function settingsOf(game: ServerGame): Setting[] {
  const text = (section: string, id: string, value: string, ...notes: string[]): Setting => ({ section, id, type: 'text', default: value, notes });
  const yes = (section: string, id: string, value: boolean, ...notes: string[]): Setting => ({ section, id, type: 'switch', default: value, notes });
  const count = (section: string, id: string, value: number, min: number, max: number, ...notes: string[]): Setting => ({ section, id, type: 'number', whole: true, default: value, min, max, notes });
  return [
    text('', 'name', game.name.slice(0, TEXT), 'What players see when they look for games.'),
    text('', 'message', '', 'Shown to everybody who joins. \\n begins a new line.'),
    text('', 'password', '', 'Players have to type this to join. Empty: everybody can.'),
    count('', 'max_players', game.maxPlayers, 1, game.maxPlayers, `How many can play at once: 1 to ${game.maxPlayers}.`),
    yes('', 'pause_when_empty', true, 'true: the game stands still while nobody plays. false: it goes on.'),
    ...(game.scenes.length > 1
      ? [text('', 'scene', game.online.scene ?? '', 'The scene it starts in, when it does not go on from a save. Empty: where the', `game starts. One of: ${game.scenes.join(', ')}`)]
      : []),
    count('network', 'port', game.online.port, 1, 65_535, 'The port players connect to (TCP). A server at home is reached from the', 'internet only when the router passes this port on to it.'),
    text('network', 'address', '', 'Listen at one of this machine\'s addresses only. Empty: at all of them.'),
    yes('network', 'announce', true, `Whoever looks for games on the local network finds this one (UDP port ${game.online.port}).`),
    yes('network', 'web', true, 'The game opens in a browser at this server\'s address, and joins it. Browsers', 'play only over a secure connection: it takes a certificate (below), or a web', 'server that has one in front.'),
    text('network', 'certificate', '', 'The files with the certificate and its key (PEM). Write a path with a \\ in it', 'between single quotes: \'C:\\certs\\server.pem\''),
    text('network', 'key', ''),
    ...(game.saveSlots > 0
      ? [
          yes('saves', 'continue', true, 'true: the game goes on from the last save. false: it starts afresh, and its', 'next save replaces the last one.'),
          count('saves', 'every_minutes', 5, 0, 1440, 'Save this often while somebody plays (minutes). It also saves when the last', 'player leaves and when the server stops; 0: only then.'),
          count('saves', 'slot', 1, 1, game.saveSlots, `Which of the game's ${game.saveSlots} save slots it uses.`),
        ]
      : []),
    ...game.online.options.map((o): Setting => ({ ...o, section: 'game', notes: optionNotes(o) })),
  ];
}

/** What an option is and what it may be, for the lines above it. */
function optionNotes(o: GameOption): string[] {
  const what = [o.label, o.help].filter((x) => x !== undefined).join(': ');
  const may = o.type === 'switch' ? 'true or false' : o.type === 'text' ? '' : gameOptionProblem(o, null)!.replace(/^it is /, '');
  return [what, may].filter((x) => x !== '');
}

const written = (v: GameOptionValue): string => (typeof v === 'string' ? tomlText(v) : String(v));

/** The settings file for a game, every setting at its default and explained. */
export function serverSettingsText(game: ServerGame): string {
  const settings = settingsOf(game);
  const lines = [
    `# Settings of the server of ${game.name.replace(/[\r\n]+/g, ' ')}.`,
    '#',
    '# A line that begins with # is a note. Change what you like, save the file and',
    '# start the server again: it reads the file when it starts.',
  ];
  for (const [section, notes] of SECTIONS) {
    const own = settings.filter((s) => s.section === section);
    if (own.length === 0) continue;
    if (section !== '') lines.push('', '', `[${section}]`, ...notes.map((n) => `# ${n}`));
    own.forEach((s, i) => {
      // The first under a head stands right below it, and a setting without notes below the one it goes with.
      if (section === 'game' || (s.notes.length > 0 && (i > 0 || section === ''))) lines.push('');
      lines.push(...s.notes.map((n) => `# ${n}`), `${s.id} = ${written(s.default)}`);
    });
  }
  return `${lines.join('\n')}\n`;
}

/** The settings with what was chosen in place of their defaults (`chosen`: by `section.name`, checked already). */
function settled(game: ServerGame, chosen: ReadonlyMap<string, TomlValue>): ServerSettings {
  const all = new Map(settingsOf(game).map((s) => [`${s.section}.${s.id}`, s.default]));
  const at = <T extends TomlValue>(name: string, other: T): T => (chosen.get(name) ?? all.get(name) ?? other) as T;
  const scene = at('.scene', '');
  return {
    name: at('.name', game.name),
    message: at('.message', ''),
    password: at('.password', ''),
    maxPlayers: at('.max_players', game.maxPlayers),
    pauseWhenEmpty: at('.pause_when_empty', true),
    scene: scene === '' ? game.online.scene : scene,
    network: {
      port: at('network.port', game.online.port),
      address: at('network.address', ''),
      announce: at('network.announce', true),
      web: at('network.web', true),
      certificate: at('network.certificate', ''),
      key: at('network.key', ''),
    },
    saves: { continue: at('saves.continue', true), everyMinutes: at('saves.every_minutes', 5), slot: at('saves.slot', 1) },
    options: gameOptionValues(game.online.options, Object.fromEntries(game.online.options.map((o) => [o.id, chosen.get(`game.${o.id}`)]))),
  };
}

/** A server's settings when nobody changed anything. */
export function defaultServerSettings(game: ServerGame): ServerSettings {
  return settled(game, new Map());
}

/** What the player who hosts a game chose for it (`ctx.online.host`, the join screen). */
export interface HostedSettings {
  readonly name?: string;
  readonly password?: string;
  readonly maxPlayers?: number;
  readonly port?: number;
  readonly continue?: boolean;
  readonly options?: Readonly<Record<string, unknown>>;
}

/** The settings of a game a player hosts: what they chose where it fits, else the defaults. Others come in by the game itself, so it is not handed out as a web page. */
export function hostedServerSettings(game: ServerGame, chosen: HostedSettings): ServerSettings {
  const known = new Map(settingsOf(game).map((s) => [`${s.section}.${s.id}`, s]));
  const rows: [string, unknown][] = [
    ['.name', chosen.name === '' ? undefined : chosen.name],
    ['.password', chosen.password],
    ['.max_players', chosen.maxPlayers],
    ['network.port', chosen.port],
    ['network.web', false],
    ['saves.continue', chosen.continue],
    ...Object.entries(chosen.options ?? {}).map(([id, v]): [string, unknown] => [`game.${id}`, v]),
  ];
  return settled(game, new Map(rows.filter(([name, v]) => known.has(name) && gameOptionProblem(known.get(name)!, v) === null) as [string, TomlValue][]));
}

export type ServerSettingsResult =
  /** `notes`: lines that were passed over. */
  | { readonly ok: true; readonly settings: ServerSettings; readonly notes: readonly string[] }
  | { readonly ok: false; readonly problems: readonly string[] };

/** Read a settings file for a game: what is missing is at its default; every line that cannot be is a problem. */
export function readServerSettings(text: string, game: ServerGame): ServerSettingsResult {
  const known = new Map(settingsOf(game).map((s) => [`${s.section}.${s.id}`, s]));
  const file = parseToml(text);
  const problems: { line: number; text: string }[] = file.problems.map((p) => ({ line: p.line, text: p.message }));
  const notes: string[] = [];
  const chosen = new Map<string, TomlValue>();
  for (const { section, key, value, line } of file.entries) {
    const setting = known.get(`${section}.${key}`);
    const where = section === '' ? '' : ` in [${section}]`;
    if (setting === undefined) {
      if (section === 'saves' && game.saveSlots === 0) notes.push(`line ${line}: this game keeps no saves; ${key} is passed over`);
      // An option of another version of the game: the rest of the file still holds.
      else if (section === 'game') notes.push(`line ${line}: this game has no option ${key}; it is passed over`);
      else {
        const meant = closestText(key, [...known.values()].filter((s) => s.section === section).map((s) => s.id));
        problems.push({ line, text: `there is no setting ${key}${where}${meant !== null ? `; ${meant} is one` : ''}` });
      }
      continue;
    }
    const problem = setting.id === 'scene' && section === '' && value !== '' && !game.scenes.includes(value as string) ? `it is one of ${game.scenes.join(', ')}` : gameOptionProblem(setting, value);
    if (problem !== null) problems.push({ line, text: `${key}: ${problem}` });
    else chosen.set(`${section}.${key}`, value);
  }
  if ((chosen.get('network.certificate') ?? '') === '' ? (chosen.get('network.key') ?? '') !== '' : (chosen.get('network.key') ?? '') === '') problems.push({ line: file.entries.find((e) => e.section === 'network' && (e.key === 'certificate' || e.key === 'key'))!.line, text: 'a certificate and its key go together: name both files, or none' });
  if (problems.length > 0) return { ok: false, problems: problems.sort((a, b) => a.line - b.line).map((p) => `line ${p.line}: ${p.text}`) };
  return { ok: true, settings: settled(game, chosen), notes };
}
