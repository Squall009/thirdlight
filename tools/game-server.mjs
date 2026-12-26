/**
 * The game server's program: `packages/game-server/src/main.ts` and its voxel
 * worker into two ES modules for Node, everything but Node's built-ins linked
 * in. Built with the pinned esbuild at `npm run build`; the packagers of
 * dedicated servers and desktop builds copy the folder.
 */
import esbuild from 'esbuild';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';

export const GAME_SERVER_OUT = 'dist/game-server';
const ENTRIES = { server: 'packages/game-server/src/main.ts', 'voxel-worker': 'packages/game-server/src/voxel-worker.ts' };
/** `ws` takes these when they are installed, and does without them. */
const OPTIONAL = ['bufferutil', 'utf-8-validate'];

/** Build the program into `outdir`. */
export function buildGameServer(root, outdir = join(root, GAME_SERVER_OUT)) {
  return esbuild.build({
    entryPoints: Object.fromEntries(Object.entries(ENTRIES).map(([name, entry]) => [name, join(root, entry)])),
    outdir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    // The Node a dedicated server ships, and that of the pinned Electron, are 24; a game's own machine may run 22.
    target: 'node22',
    external: OPTIONAL,
    // `ws` is a CommonJS package: linked into a module it still asks for Node's built-ins by `require`.
    banner: { js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
    treeShaking: true,
    sourcemap: false,
    minify: false,
    metafile: true,
    logLevel: 'silent',
  });
}

/** What the program leaves to its runtime that Node does not have. */
export function foreignServerImports(metafile) {
  const out = new Set();
  for (const o of Object.values(metafile.outputs)) {
    for (const i of o.imports) if (i.external && !OPTIONAL.includes(i.path) && !isBuiltin(i.path)) out.add(i.path);
  }
  return [...out];
}
