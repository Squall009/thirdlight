/**
 * A world's baked far light as the backend serves it (`GET <world>/light`: its bakes and the one running, `…/light/<file>`:
 * a tile), read by the Scene view (with its token) and by Play (under its locator).
 */
import { reach, readAgain, utf8Decode } from '@thirdlight/shared';
import type { FarLightManifest, FarLightSource } from '@thirdlight/voxel';

export function routeFarLight(world: string, url: string, headers: Readonly<Record<string, string>> = {}): FarLightSource {
  const read = async (path: string): Promise<Uint8Array> => new Uint8Array((await readAgain(() => reach(`the far light of ${world}`, () => fetch(`${url}/light${path}`, { headers })))).bytes);
  return {
    manifest: async () => (JSON.parse(utf8Decode(await read(''))) as { manifest?: FarLightManifest | null }).manifest ?? null,
    file: (name) => read(`/${encodeURIComponent(name)}`),
  };
}
