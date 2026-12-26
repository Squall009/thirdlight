/** The pinned Node release a dedicated server runs on: from each platform's archive only the program and its licence are taken (`pinned-file.ts` has how it is trusted). */
import { join } from 'node:path';
import type { ServerPlatform } from '@thirdlight/protocol';
import { zipEntries, zipRaw } from '../zip-read';
import { EXECUTABLE, PLAIN, type BuildFile } from './archive';
import { pinnedFile, readReleasePin, releaseCacheRoot, type ReleasePin } from './pinned-file';
import { filesOfTarGz } from './tar-read';

/** Where Node publishes its releases (a version's folder is `v<version>`). */
export const NODE_RELEASE_BASE = 'https://nodejs.org/dist';
/** Where the pin sits in the engine's tree (the one place the version is written). */
export const NODE_PIN_PATH = 'packages/backend/src/desktop/node-pin.json';

const RELEASE_NAME: Record<ServerPlatform, string> = { 'windows-x64': 'win-x64', 'linux-x64': 'linux-x64', 'linux-arm64': 'linux-arm64' };

export const readNodePin = (engineRoot: string): Promise<ReleasePin> => readReleasePin(engineRoot, NODE_PIN_PATH);
export const defaultNodeCacheRoot = (env?: NodeJS.ProcessEnv): string => releaseCacheRoot('node', env);

/** The release archive of a platform, without its ending. */
const archiveOf = (version: string, platform: ServerPlatform): string => `node-v${version}-${RELEASE_NAME[platform]}`;
export const nodeArchiveName = (version: string, platform: ServerPlatform): string => `${archiveOf(version, platform)}${platform === 'windows-x64' ? '.zip' : '.tar.gz'}`;

export type NodeRuntimeResult = { ok: true; files: BuildFile[] } | { ok: false; code: 'server_node_checksum' | 'server_node_download' | 'server_node_unreadable'; message: string };

export interface NodeReleaseOptions {
  readonly cacheRoot: string;
  readonly platform: ServerPlatform;
  readonly pin: ReleasePin;
  readonly releaseBase?: string;
}

/** Node for a server's build, in its `runtime` folder. */
export async function nodeRuntime({ cacheRoot, platform, pin, releaseBase = NODE_RELEASE_BASE }: NodeReleaseOptions): Promise<NodeRuntimeResult> {
  const name = nodeArchiveName(pin.version, platform);
  const got = await pinnedFile(pin, name, `${releaseBase}/v${pin.version}/${name}`, join(cacheRoot, pin.version, name));
  if (!got.ok) return { ok: false, code: got.code === 'checksum' ? 'server_node_checksum' : 'server_node_download', message: got.message };
  const top = archiveOf(pin.version, platform);
  const wanted: [from: string, to: string, mode: number][] = [
    platform === 'windows-x64' ? [`${top}/node.exe`, 'runtime/node.exe', EXECUTABLE] : [`${top}/bin/node`, 'runtime/node', EXECUTABLE],
    [`${top}/LICENSE`, 'runtime/LICENSE', PLAIN],
  ];
  try {
    const from = platform === 'windows-x64' ? filesOfZip(got.bytes, wanted.map(([n]) => n)) : await filesOfTarGz(got.bytes, wanted.map(([n]) => n));
    return {
      ok: true,
      files: wanted.map(([n, to, mode]) => {
        const file = from.get(n);
        if (file === undefined) throw new Error(`it has no ${n}`);
        return { name: to, mode, from: file };
      }),
    };
  } catch (e) {
    return { ok: false, code: 'server_node_unreadable', message: `${name} cannot be read: ${e instanceof Error ? e.message : String(e)}` };
  }
}

function filesOfZip(zip: Uint8Array, names: readonly string[]): Map<string, BuildFile['from']> {
  const listed = zipEntries(zip);
  if (!listed.ok) throw new Error(listed.message);
  const out = new Map<string, BuildFile['from']>();
  for (const entry of listed.value) {
    if (!names.includes(entry.name)) continue;
    const raw = zipRaw(zip, entry);
    if (!raw.ok) throw new Error(raw.message);
    out.set(entry.name, { raw: raw.value, entry });
  }
  return out;
}
