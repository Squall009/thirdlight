/**
 * What materials read of the surface cache until others took its place: a new
 * live light's textures, or saved light's once the light is live.
 *
 * An object given a material for the new ones is drawn with the one it had
 * until that one's program is there (`first-draws.ts`), and the light it had
 * is only in these textures. They go once nothing was drawn with them for a
 * while.
 */
import type { SurfaceCacheTextures } from './surface-cache-read';

/** Frames in a row that drew nothing with them, until they go. */
const UNUSED_FRAMES = 30;

export class WornTextures {
  private worn: { readonly textures: SurfaceCacheTextures; readonly letGo: () => void; unused: number }[] = [];

  /** Nothing new is to read `textures`: `letGo` once nothing is drawn with them any more. */
  keep(textures: SurfaceCacheTextures, letGo: () => void = () => textures.dispose()): void {
    this.worn.push({ textures, letGo, unused: 0 });
  }

  /** Once a frame. */
  frame(): void {
    if (this.worn.length === 0) return;
    this.worn = this.worn.filter((w) => {
      w.unused = w.textures.takeDrawn() ? 0 : w.unused + 1;
      if (w.unused <= UNUSED_FRAMES) return true;
      w.letGo();
      return false;
    });
  }

  dispose(): void {
    for (const w of this.worn.splice(0)) w.letGo();
  }
}
