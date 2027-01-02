/**
 * The characters drawn from the palette pool (skin-palettes.ts): every placed model with bones, whether it wears parts
 * or not.
 *
 * A model's skinned meshes share one skeleton (model-parts.ts), which is on the pool from the model's arrival to its
 * going, with the weights of the meshes' morph targets, so each of its meshes can be drawn in one draw with the same
 * mesh of every other copy of the model (batching.ts). A mesh the batcher takes into no batch (`batchRefusal`: a
 * transparent material, a look of its own) is drawn by itself, its bones brought up to date by three.
 */
import type * as THREE from 'three';

import { morphTableOf, type MorphWeights } from './batch-morphs';
import { batchRefusal } from './batching';
import { drawsOf } from './character-lod';
import { noteGroupBind, SKIN_POOL_KEY, type SkinPalettes } from './skin-palettes';

interface PooledCharacter {
  readonly id: string;
  readonly skeleton: THREE.Skeleton;
  /** Its skinned meshes, every level of detail's. */
  readonly meshes: readonly THREE.SkinnedMesh[];
  /** Posed since its bones were last written: nothing drew it then. */
  owed: boolean;
  index: number;
}

/** How the placed models with bones are drawn (before the view's frustum culling). */
export interface PooledCharacterCounts {
  /** Models with bones placed, and those of them with something to draw now. */
  readonly characters: number;
  readonly drawn: number;
  /** Their skinned meshes drawn now, and the batches those go through (one draw a batch a pass). */
  readonly meshes: number;
  readonly batches: number;
  /** Draws a pass of the meshes drawn by themselves, by why (`batchRefusal`'s reason). */
  readonly alone: number;
  readonly aloneBy: Readonly<Record<string, number>>;
  /** Characters whose bones the last frame wrote to the pool, and the bytes of them that changed (uploaded). */
  readonly posesWritten: number;
  readonly uploadedBytes: number;
}

export class PooledCharacters {
  private readonly characters = new Map<string, PooledCharacter>();
  /** Flat mirror of {@link characters} for allocation-free iteration in {@link frame}. */
  private readonly list: PooledCharacter[] = [];
  /** The skeletons a batch draws from this frame. */
  private readonly drawn = new Set<THREE.Skeleton>();
  private readonly isDrawn = (s: THREE.Skeleton): boolean => this.drawn.has(s);

  /**
   * `drawOf`: the batch a mesh is drawn through now (null: by itself, or not at all); `draws`: whether one is in the
   * scene now (its level of detail is the one drawn, nothing hides it; counted by it alone).
   */
  constructor(
    readonly pool: SkinPalettes,
    private readonly drawOf: (mesh: THREE.Mesh) => THREE.Object3D | null,
    private readonly draws: (mesh: THREE.Mesh) => boolean = () => true,
  ) {}

  /** Object `id` draws the skinned meshes under `root`, all on `skeleton` (null: a model without bones): told again when they are others. */
  put(id: string, skeleton: THREE.Skeleton | null, root: THREE.Object3D): void {
    if (this.characters.get(id)?.skeleton !== skeleton) this.drop(id);
    if (skeleton === null) return;
    const meshes: THREE.SkinnedMesh[] = [];
    const weights = new Set<MorphWeights>();
    root.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (mesh.isSkinnedMesh !== true || mesh.skeleton !== skeleton) return;
      mesh.userData[SKIN_POOL_KEY] = this.pool;
      noteGroupBind(mesh);
      meshes.push(mesh);
      if (mesh.morphTargetInfluences === undefined || mesh.morphTargetInfluences.length === 0) return;
      weights.add(mesh.morphTargetInfluences);
      // Made now, as the model arrives, rather than in the frame that first draws it: a detailed face is a million numbers.
      morphTableOf(mesh.geometry);
    });
    // A skeleton file nothing is worn on yet draws nothing.
    if (meshes.length === 0) return this.drop(id);
    this.pool.attach(skeleton, weights);
    const prev = this.characters.get(id);
    const entry: PooledCharacter = { id, skeleton, meshes, owed: false, index: prev !== undefined ? prev.index : this.list.length };
    if (prev !== undefined) this.list[prev.index] = entry;
    else this.list.push(entry);
    this.characters.set(id, entry);
  }

  /** Object `id` left the scene, or draws another model. */
  drop(id: string): void {
    const c = this.characters.get(id);
    if (c === undefined) return;
    this.characters.delete(id);
    const last = this.list.pop()!;
    if (c.index < this.list.length) {
      last.index = c.index;
      this.list[c.index] = last;
    }
    this.pool.detach(c.skeleton);
  }

  /**
   * The pool's frame, after the animators and the world matrices and after the batches were grouped: the palettes of
   * the characters a batch draws, but those in `skip` (not posed this frame: nothing draws them, or as they were).
   */
  frame(skip?: Pick<ReadonlySet<string>, 'has'>): void {
    const { list, drawn, drawOf } = this;
    drawn.clear();
    const hasSkip = skip !== undefined;
    for (let i = 0, len = list.length; i < len; i += 1) {
      const c = list[i]!;
      if (!hasSkip || !skip.has(c.id)) c.owed = true;
      if (!c.owed) continue;
      const meshes = c.meshes;
      let anyDrawn = false;
      for (let m = 0, mLen = meshes.length; m < mLen; m += 1) {
        if (drawOf(meshes[m]!) !== null) {
          anyDrawn = true;
          break;
        }
      }
      if (!anyDrawn) continue;
      c.owed = false;
      drawn.add(c.skeleton);
    }
    this.pool.write(this.isDrawn);
  }

  counts(): PooledCharacterCounts {
    const batches = new Set<THREE.Object3D>();
    const aloneBy: Record<string, number> = {};
    let [drawn, meshes, alone] = [0, 0, 0];
    for (const c of this.characters.values()) {
      const before = meshes;
      for (const m of c.meshes) {
        const batch = this.drawOf(m);
        if (batch !== null) batches.add(batch);
        else if (this.draws(m)) {
          const n = drawsOf(m);
          const why = batchRefusal(m) ?? 'no partner';
          alone += n;
          aloneBy[why] = (aloneBy[why] ?? 0) + n;
        } else continue;
        meshes += 1;
      }
      if (meshes > before) drawn += 1;
    }
    const { written, uploadedFloats } = this.pool.counts();
    return { characters: this.characters.size, drawn, meshes, batches: batches.size, alone, aloneBy, posesWritten: written, uploadedBytes: uploadedFloats * Float32Array.BYTES_PER_ELEMENT };
  }

  dispose(): void {
    for (let i = this.list.length - 1; i >= 0; i -= 1) this.drop(this.list[i]!.id);
  }
}
