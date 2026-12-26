/**
 * A dedicated server: a folder that runs a published export's game for others
 * to join, on a machine with nothing installed. Beside the settings file and
 * the start script it holds the pinned Node, the game server's program and the
 * whole web export, byte for byte: the server reads what the simulation needs
 * of it and hands the rest out to browsers.
 */
import { join } from 'node:path';
import type { ServerPlatform } from '@thirdlight/protocol';
import { EXECUTABLE, textFile, type BuildFile } from './archive';
import { BuildRefused, checkExport, gameFiles, gameServerFiles, publishBuild, shellScanProblem, type ShellScanPatterns } from './assemble';
import { gameNames } from './texts';
import { serverReadmeText, startBatText, startShText } from './server-texts';

export interface ServerBuildInput {
  readonly platform: ServerPlatform;
  /** Node for the platform (`nodeRuntime`). */
  readonly runtime: readonly BuildFile[];
  readonly exportRoot: string;
  /** The published export folder's name in the export root. */
  readonly exportDir: string;
  readonly projectName: string;
  readonly engineRoot: string;
  /** How the game is played online: its port and the settings file (the export's answer has both). */
  readonly online: { readonly port: number; readonly settings: string };
  readonly scan: ShellScanPatterns;
}

export type ServerBuildResult = { ok: true; file: string; bytes: number } | { ok: false; code: string; message: string };

/** Make one platform's dedicated server of a published export into the folder of builds. */
export async function assembleServerBuild(input: ServerBuildInput): Promise<ServerBuildResult> {
  const { platform, exportRoot, projectName, online } = input;
  try {
    const exportDir = join(exportRoot, input.exportDir);
    const ex = await checkExport(exportDir);
    const names = gameNames(projectName, ex.projectId);
    const windows = platform === 'windows-x64';
    const program = await gameServerFiles(input.engineRoot, 'program');
    const texts = [
      windows ? { name: 'start.bat', text: startBatText(names) } : { name: 'start.sh', text: startShText(), mode: EXECUTABLE },
      { name: 'server.toml', text: online.settings },
      { name: 'README.txt', text: serverReadmeText(platform, names, ex.revision, online.port) },
      { name: 'program/game.json', text: `${JSON.stringify({ name: projectName, projectId: ex.projectId, revision: ex.revision, buildId: ex.buildId }, null, 2)}\n` },
      // The game's compiled scripts are ES modules, and Node asks the folder.
      { name: 'game/package.json', text: '{ "type": "module", "private": true }\n' },
    ];
    const problem = shellScanProblem([...texts, ...program.map((f) => ({ name: f.name, text: new TextDecoder().decode(f.from as Uint8Array), addresses: true }))], input.scan);
    if (problem !== null) throw new BuildRefused('server_forbidden_content', `the server's files may not ship: ${problem}`);
    const files = [...texts.map((f) => textFile(f.name, f.text, f.mode)), ...input.runtime, ...program, ...gameFiles(exportDir, ex, 'game')];
    return { ok: true, ...(await publishBuild(exportRoot, ex, 'server', platform, windows ? `${names.display} Server` : `${names.file}-server`, files)) };
  } catch (e) {
    return { ok: false, code: e instanceof BuildRefused ? e.code : 'server_build_failed', message: e instanceof Error ? e.message : String(e) };
  }
}
