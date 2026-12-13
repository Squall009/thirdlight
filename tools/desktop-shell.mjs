/**
 * The desktop shell's bundle: `packages/desktop-shell/src/main.ts` into one CommonJS file for Electron's main
 * process, `electron` left to the runtime and Node's built-ins external. Built with the pinned esbuild at
 * `npm run build`; the desktop packager reads the file (it never imports it).
 */
import esbuild from 'esbuild';
import { join } from 'node:path';

export const DESKTOP_SHELL_ENTRY = 'packages/desktop-shell/src/main.ts';
export const DESKTOP_SHELL_OUT = 'packages/desktop-shell/dist/shell/main.cjs';

/** Build the shell; with `write: false` nothing is written and the result (with its metafile) is returned. */
export function buildDesktopShell(root, { write = true } = {}) {
  return esbuild.build({
    entryPoints: [join(root, DESKTOP_SHELL_ENTRY)],
    outfile: join(root, DESKTOP_SHELL_OUT),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    // The Node of the pinned Electron's main process (24).
    target: 'node24',
    external: ['electron'],
    treeShaking: true,
    sourcemap: false,
    minify: false,
    metafile: true,
    write,
    logLevel: 'silent',
  });
}

/** The imports the bundle leaves to its runtime that are neither `electron` nor a `node:` built-in. */
export function foreignShellImports(metafile) {
  const out = [];
  for (const o of Object.values(metafile.outputs)) {
    for (const i of o.imports) if (i.external && i.path !== 'electron' && !i.path.startsWith('node:')) out.push(i.path);
  }
  return out;
}
