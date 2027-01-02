import type * as THREE from 'three';

/** What became of a texture's GPU texture: what holds that binds it again after a disposal. (Every material's maps are asked for theirs once a frame, so it is one record of one shape.) */
export interface TextureRecord {
  /** How often the texture was disposed. */
  count: number;
  /** How often its GPU texture was exchanged with every bind group that names it. */
  exchanges: number;
  /** Cached per-frame texture polling state (`material-looks.ts`). */
  look: object | undefined;
}

const RECORD = Symbol('record');
type Recorded = THREE.Texture & { [RECORD]?: TextureRecord };

let disposals = 0;

/**
 * How many textures with a record were disposed so far. Who does not look at its own in every frame (`frame-turns.ts`)
 * looks at once when this is another number: a draw that names a disposed texture takes the whole frame's commands with it.
 */
export const textureDisposals = (): number => disposals;

/** `t` has another version, and all who bind it have what came with it: its draws have nothing to do. */
export function exchanged(t: THREE.Texture): void {
  t.needsUpdate = true;
  textureRecord(t).exchanges += 1;
}

/** The version of `t` as its draws ask for it (`record`: its {@link textureRecord}): another one says they are to bind or send it again. (Who copies its picture asks for `version`.) */
export const boundVersion = (t: THREE.Texture, record: TextureRecord): number => t.version - record.exchanges;

/** The record of `t`: its disposals are its render target's where it is one's picture. */
export function textureRecord(t: THREE.Texture): TextureRecord {
  const held = (t as Recorded)[RECORD];
  if (held !== undefined) return held;
  const c: TextureRecord = { count: 0, exchanges: 0, look: undefined };
  (t as Recorded)[RECORD] = c;
  const target = (t as { renderTarget?: THREE.EventDispatcher<{ dispose: object }> | null }).renderTarget ?? null;
  const bump = (): void => {
    c.count += 1;
    disposals += 1;
  };
  if (target !== null) target.addEventListener('dispose', bump);
  else t.addEventListener('dispose', bump);
  return c;
}
