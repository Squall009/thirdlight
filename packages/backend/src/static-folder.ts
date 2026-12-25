/**
 * A folder of built files as the server sends it: the editor's page with its
 * scripts, workers, decoders and icons, and the preview origin's own.
 *
 * A file is known by its SHA-256, read again only when it changed on disk
 * (size and modification time). All of them together are one build, whose
 * digest is part of the editor page's base address
 * (`/editor-build/<digest>/`): what that address holds never changes, so the
 * browser keeps it, compiled, and asks for nothing on a reload, and a new
 * build has a new address.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, normalize, relative, resolve, sep } from 'node:path';

import { DIGEST_RE } from '@thirdlight/project-model/content-helpers';

import { sha256HexBytes } from './play-content';
import { MIME } from './util';

/** The address prefix of an editor build's files (authoring origin). */
export const EDITOR_BUILD_PREFIX = '/editor-build/';

export interface StaticFile {
  /** Where it is on disk. */
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  /** SHA-256 of its bytes (lowercase hex). */
  readonly digest: string;
  readonly contentType: string;
}

export interface StaticFolder {
  /** The file at a decoded request path (`/`: the page) as it is on disk now, or why there is none. */
  file(path: string): StaticFile | 'missing' | 'outside';
  /** The digest of the build the files on disk are now. */
  build(): string;
  /** Whether this file is the one that build has at this path (the build on disk now, or one lately asked for). */
  holds(build: string, path: string, file: StaticFile): boolean;
}

const below = (path: string): string => (path === '/' ? 'index.html' : normalize(path).replace(/^\/+/, ''));

/** The page is made for each request and only a debugger reads a source map: neither makes a new build. */
const ofBuild = (rel: string): boolean => rel !== 'index.html' && !rel.endsWith('.map');

export function createStaticFolder(dir: string): StaticFolder {
  const root = resolve(dir);
  const seen = new Map<string, StaticFile>();
  /** The build last asked for and the one before it (a page that is open over a rebuild), each file's digest by its path. */
  let builds: { readonly digest: string; readonly files: ReadonlyMap<string, string> }[] = [];

  const file = (path: string): StaticFile | 'missing' | 'outside' => {
    const full = resolve(root, below(path));
    if (!full.startsWith(root + sep)) return 'outside';
    const st = statSync(full, { throwIfNoEntry: false });
    if (st === undefined || !st.isFile()) return 'missing';
    if (!realpathSync(full).startsWith(realpathSync(root) + sep)) return 'outside';
    const known = seen.get(full);
    if (known !== undefined && known.size === st.size && known.mtimeMs === st.mtimeMs) return known;
    const read: StaticFile = { path: full, size: st.size, mtimeMs: st.mtimeMs, digest: sha256HexBytes(readFileSync(full)), contentType: MIME[extname(full)] ?? 'application/octet-stream' };
    seen.set(full, read);
    return read;
  };

  const build = (): string => {
    const files = new Map<string, string>();
    for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const rel = relative(root, join(e.parentPath, e.name)).split(sep).join('/');
      const f = ofBuild(rel) ? file(`/${rel}`) : 'missing';
      if (typeof f !== 'string') files.set(rel, f.digest);
    }
    const listing = [...files].map(([rel, digest]) => `${rel}:${digest}\n`).sort().join('');
    const digest = sha256HexBytes(Buffer.from(listing));
    if (builds[0]?.digest !== digest) builds = [{ digest, files }, ...builds.slice(0, 1)];
    return digest;
  };

  return {
    file,
    build,
    holds: (digest, path, f) => {
      if (!builds.some((b) => b.digest === digest)) build();
      return builds.find((b) => b.digest === digest)?.files.get(below(path)) === f.digest;
    },
  };
}

/** `/editor-build/<64 hex>/<path>` → the build and the path in it, else null. */
export function parseEditorBuildPath(path: string): { build: string; path: string } | null {
  if (!path.startsWith(EDITOR_BUILD_PREFIX)) return null;
  const [build = '', ...rest] = path.slice(EDITOR_BUILD_PREFIX.length).split('/');
  return DIGEST_RE.test(build) && rest.length > 0 ? { build, path: `/${rest.join('/')}` } : null;
}
