/** A server's settings as its folder has them: the file read, with the certificate it names. */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { readServerSettings, type ServerGame, type ServerSettings } from '@thirdlight/project-model';

import type { ListenerOptions } from './listener';

export interface ReadSettings {
  readonly settings: ServerSettings;
  readonly tls?: NonNullable<ListenerOptions['tls']>;
  /** Lines of the file that were passed over. */
  readonly notes: readonly string[];
}

const whyOf = (e: unknown): string => ((e as { code?: unknown }).code === 'ENOENT' ? 'there is no such file' : e instanceof Error ? e.message : String(e));

/** Read a server's settings file. Throws, with lines for whoever runs the server, when it is not in order. */
export async function readSettingsFile(file: string, game: ServerGame): Promise<ReadSettings> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new Error(`The settings cannot be read from ${file}: ${whyOf(e)}.`);
  }
  const read = readServerSettings(text, game);
  if (!read.ok) throw new Error([`${file} is not in order:`, ...read.problems.map((p) => `  ${p}`)].join('\n'));
  const { settings, notes } = read;
  const { certificate, key } = settings.network;
  if (certificate === '') return { settings, notes };
  // Paths are from the settings file on, as whoever writes them sees them.
  const pem = async (path: string, what: string): Promise<Buffer> => {
    const at = resolve(dirname(file), path);
    try {
      return await readFile(at);
    } catch (e) {
      throw new Error(`The ${what} cannot be read from ${at}: ${whyOf(e)}.`);
    }
  };
  return { settings, notes, tls: { cert: await pem(certificate, 'certificate'), key: await pem(key, 'certificate\'s key') } };
}
