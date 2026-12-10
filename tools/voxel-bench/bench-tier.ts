/**
 * A bench that names a quality tier sets it on the project for its run and puts the project's own value back after.
 * The page draws at the project's `environment.quality`, so a bench that only named its tier in its result measured
 * whatever tier the last bench had left. The tier is set with the project's own levels and presets kept (the
 * project's `setEnvironment` replaces the whole block); a project already at the tier is not written at all, so a
 * cached bench world's files stay as they were.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The project's environment block as stored (`content.json`), absent: none. */
export function projectEnvironment(projectDir: string): Record<string, unknown> | undefined {
  const c = JSON.parse(readFileSync(join(projectDir, 'content.json'), 'utf8')) as { content?: { environment?: Record<string, unknown> } };
  return c.content?.environment;
}

/**
 * Sets `quality` on the project in `projectDir` through its commands (`command`: one `setEnvironment`), unless it is
 * there already. Returns what puts the project's own environment back (nothing to do when nothing was set) and the
 * tier the project had.
 */
export async function setBenchTier(projectDir: string, quality: string, command: (op: string, args: Record<string, unknown>) => Promise<unknown>): Promise<{ had: string | null; restore: () => Promise<void> }> {
  const env = projectEnvironment(projectDir);
  const had = typeof env?.['quality'] === 'string' ? (env['quality'] as string) : null;
  if (had === quality) return { had, restore: async () => undefined };
  await command('setEnvironment', { environment: { ...(env ?? {}), quality } });
  return {
    had,
    restore: async () => {
      // The project's block as it was: with no block of its own, its levels and presets as the set left them, no tier.
      const back = env ?? Object.fromEntries(Object.entries(projectEnvironment(projectDir) ?? {}).filter(([k]) => k !== 'quality'));
      await command('setEnvironment', { environment: back });
    },
  };
}
