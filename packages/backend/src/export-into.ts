/** One export of a project, into any folder: the admin route's, and the draft the list of shaders is made from. */
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { EXPORT_BOOTSTRAP, EXPORT_ENGINE_DIR, exportProject, type ClosureTextureSlots, type ExportFs, type ExportVoxelWorlds } from '@thirdlight/exporter';
import { SHADER_LIST_FILE, TEXTURE_LEVELS_FILE } from '@thirdlight/shared';
import type { WorkspaceService } from '@thirdlight/workspace';

import type { BackendConfig } from './config';
import type { createBehaviorCompilerPort } from './content';
import { nodeGzip } from './gzip-port';

export interface ExportIntoDeps {
  readonly config: BackendConfig;
  readonly behaviorCompiler: ReturnType<typeof createBehaviorCompilerPort>;
  readonly service: WorkspaceService;
  readonly textureSlots?: ClosureTextureSlots;
  readonly voxelWorlds?: ExportVoxelWorlds;
}

/**
 * The export IO facade (dependency injection — the exporter
 * package's own edge set has no Node builtins; the backend, which is
 * allowed `node:fs`/`node:path`, supplies the facade).
 */
const exportFs: ExportFs = {
  join: (...parts) => join(...parts),
  realpath: (p) => realpathSync(p),
  isDirectory: (p) => existsSync(p) && statSync(p).isDirectory(),
  exists: (p) => existsSync(p),
  mkdir: (p) => mkdirSync(p, { recursive: true }),
  write: (p, data) => writeFileSync(p, data),
  openWrite: (p) => {
    const fd = openSync(p, 'w');
    let open = true;
    return {
      write: (data) => {
        for (let at = 0; at < data.length; ) at += writeSync(fd, data, at, data.length - at);
      },
      close: () => {
        if (open) closeSync(fd);
        open = false;
      },
    };
  },
  rename: (from, to) => renameSync(from, to),
  rm: (p) => rmSync(p, { recursive: true, force: true }),
  mkdtemp: (prefix) => mkdtempSync(prefix),
  read: (p) => readFileSync(p),
};

/**
 * The engine an export bundles is the one `npm run build` froze beside Play's bundles, never the
 * working tree: sources being edited under packages/ must not reach a user's export.
 */
export const exportBootstrapOf = (engineRoot: string): string => join(engineRoot, EXPORT_ENGINE_DIR, EXPORT_BOOTSTRAP);

export const projectNameOf = (service: WorkspaceService, projectId: string): string => service.scan().entries.find((e) => e.kind === 'project' && e.projectId === projectId)?.name ?? projectId;

export type ExportInto = ReturnType<typeof makeExportInto>;

/** What exports a project into a folder of `exportRoot`. `link`: as a draft whose files on disk are put there by it. */
export function makeExportInto({ config, behaviorCompiler, service, textureSlots, voxelWorlds }: ExportIntoDeps) {
  return (projectId: string, engineRoot: string, exportRoot: string, link?: (from: string, to: string) => void) => {
    /** A file at the top of the project's folder (null: there is none). */
    const recorded = (name: string): Uint8Array | null => {
      const file = join(service.gameDir(projectId) ?? '', name);
      return existsSync(file) ? readFileSync(file) : null;
    };
    return exportProject({
      projectId,
      title: projectNameOf(service, projectId),
      service,
      fs: exportFs,
      exportRoot,
      repoRoot: engineRoot,
      // The authoring tree is the projects directory; exports may live elsewhere under the data root.
      authoringRoot: join(config.dataRoot, 'projects'),
      authoringOrigin: config.authoringOrigin,
      previewOrigin: config.previewOrigin,
      tokenValues: config.tokens.map((t) => t.token),
      // The frozen export bundle entry + the SAME behavior compiler instance the play build uses.
      m3BootstrapEntry: exportBootstrapOf(engineRoot),
      compiler: behaviorCompiler,
      ...(textureSlots !== undefined ? { textureSlots } : {}),
      // Block-layer cells ship as gzip-compressed chunk data.
      gzip: nodeGzip,
      ...(link !== undefined ? { link } : {}),
      shaderList: () => recorded(SHADER_LIST_FILE),
      textureLevels: () => recorded(TEXTURE_LEVELS_FILE),
      ...(voxelWorlds !== undefined ? { voxelWorlds } : {}),
      threePackageJson: join(engineRoot, 'node_modules/three/package.json'),
      typescriptPackageJson: join(engineRoot, 'node_modules/typescript/package.json'),
      lockfile: join(engineRoot, 'package-lock.json'),
    });
  };
}
