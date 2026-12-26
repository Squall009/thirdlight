/** The pinned Electron release a desktop build is made from: one zip per platform (`pinned-file.ts` has how it is trusted). */
import { join } from 'node:path';
import type { DesktopPlatform } from '@thirdlight/protocol';
import { pinnedFile, readReleasePin, releaseCacheRoot, type ReleasePin } from './pinned-file';

export { DESKTOP_PLATFORMS, type DesktopPlatform } from '@thirdlight/protocol';

export type ElectronPin = ReleasePin;

/** Where Electron publishes its release zips (the version's folder is `v<version>`). */
export const ELECTRON_RELEASE_BASE = 'https://github.com/electron/electron/releases/download';

const PLATFORM_ZIP_SUFFIX: Record<DesktopPlatform, string> = { 'windows-x64': 'win32-x64', 'linux-x64': 'linux-x64' };

/** Where the pin sits in the engine's tree (the one place the version is written; check-deps reads it too). */
export const ELECTRON_PIN_PATH = 'packages/backend/src/desktop/electron-pin.json';

/** The engine's pin. */
export const readElectronPin = (engineRoot: string): Promise<ElectronPin> => readReleasePin(engineRoot, ELECTRON_PIN_PATH);

/** The release zip's file name for a platform. */
export function electronZipName(version: string, platform: DesktopPlatform): string {
  return `electron-v${version}-${PLATFORM_ZIP_SUFFIX[platform]}.zip`;
}

/** The cache folder when the backend config names none. */
export const defaultDesktopCacheRoot = (env?: NodeJS.ProcessEnv): string => releaseCacheRoot('electron', env);

export type CacheResult = { ok: true; path: string; bytes: Buffer; downloaded: boolean } | { ok: false; code: 'desktop_electron_checksum' | 'desktop_electron_download'; message: string };

export interface ElectronCacheOptions {
  readonly cacheRoot: string;
  readonly platform: DesktopPlatform;
  /** The pin to check against (the engine's, `readElectronPin`). */
  readonly pin: ElectronPin;
  /** Where the release folders are (the GitHub release by default). */
  readonly releaseBase?: string;
}

/** The platform's Electron zip, read whole and checked against the pin: downloaded first when the cache lacks it. */
export async function electronZip({ cacheRoot, platform, pin, releaseBase = ELECTRON_RELEASE_BASE }: ElectronCacheOptions): Promise<CacheResult> {
  const name = electronZipName(pin.version, platform);
  const got = await pinnedFile(pin, name, `${releaseBase}/v${pin.version}/${name}`, join(cacheRoot, pin.version, name));
  return got.ok ? got : { ok: false, code: got.code === 'checksum' ? 'desktop_electron_checksum' : 'desktop_electron_download', message: got.message };
}
