/**
 * What a quality change that changed programs builds, and in what order
 * (precompile-gate.ts, program-warmer.ts): first the voxel worlds' draws
 * (their surfaces in every pass and kit pieces, through the draws made for
 * their programs, the chunks, mip nodes and seams, the far draws) and the
 * environment's sky and fog domes, holding the present, so none of them is
 * ever skipped or built in a frame; then the
 * rest of the scene (props, cover, effects), hidden and built in the
 * background a group a frame.
 *
 * One object a program three keys apart is compiled (the copies' rule,
 * `programKeyOf`, with what three keys a draw's object by: skinned,
 * instanced, batched, points, lines, sprites); every drawn object of the rest
 * is hidden meanwhile, an LOD's level by its LOD (three's LOD update would
 * show the level again inside the draw).
 */
import type * as THREE from 'three';

import { WARM_GROUP_DRAWS, groupsOf, hiddenWarmDraw, oneByProgramKey, type WarmDraw } from './program-warmer';

/**
 * `object.userData[HELD_DRAW_KEY]`: everything below is built before the present after a quality change and never
 * hidden for it: a voxel world's draws, the environment's sky and fog domes.
 */
export const HELD_DRAW_KEY = '__tlHeldDraw';

/** `o` marked as a held draw (see {@link HELD_DRAW_KEY}), returned. */
export function heldDraw<T extends THREE.Object3D>(o: T): T {
  o.userData[HELD_DRAW_KEY] = true;
  return o;
}

/** What a quality change compiles: the held draws in groups (the present waits), the rest in groups and what to hide meanwhile. */
export interface QualityGroups {
  readonly world: THREE.Object3D[][];
  readonly rest: THREE.Object3D[][];
  readonly hide: THREE.Object3D[];
}

type Drawable = THREE.Object3D & { material?: THREE.Material | THREE.Material[]; geometry?: THREE.BufferGeometry; isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean; isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean; isLOD?: boolean };

const drawable = (o: Drawable): boolean => (o.isMesh === true || o.isPoints === true || o.isLine === true || o.isSprite === true) && o.material !== undefined && o.geometry !== undefined;

/** What three keys a draw's program by besides the scene: its materials, its geometry's layout and its object's kind. */
export function drawProgramKey(o: THREE.Object3D): string {
  const d = o as Drawable;
  const materials = Array.isArray(d.material) ? d.material : [d.material!];
  const g = d.geometry!;
  const kind = [d.isSkinnedMesh, d.isInstancedMesh, d.isBatchedMesh, d.isPoints, d.isLine, d.isSprite].map((f) => (f === true ? 1 : 0)).join('');
  return `${materials.map((m) => m.uuid).join('+')}|${Object.keys(g.attributes).sort().join(',')}|${g.index !== null}|${Object.keys(g.morphAttributes).length > 0}|${o.castShadow}|${o.receiveShadow}|${kind}`;
}

/**
 * The scene's draws split for a quality change: below a {@link HELD_DRAW_KEY} root every draw, shown or hidden (the
 * draws made only for their programs are hidden), one a program; elsewhere the draws shown now, one a program, and
 * each shown draw (or its LOD) to hide while the rest builds. Groups of at most `size` objects.
 */
export function qualityGroups(scene: THREE.Object3D, size: number = WARM_GROUP_DRAWS): QualityGroups {
  const world: THREE.Object3D[] = [];
  const rest: THREE.Object3D[] = [];
  const hide = new Set<THREE.Object3D>();
  const walk = (o: THREE.Object3D, inWorld: boolean, shown: boolean, lod: THREE.Object3D | null): void => {
    const w = inWorld || o.userData[HELD_DRAW_KEY] === true;
    const s = shown && o.visible;
    const d = o as Drawable;
    if (drawable(d)) {
      if (w) world.push(o);
      else if (s) {
        rest.push(o);
        hide.add(lod ?? o);
      }
    }
    // A hidden subtree outside the worlds draws nothing now: built when it is shown, as any draw made later.
    if (!w && !s) return;
    for (const c of o.children) walk(c, w, s, d.isLOD === true ? o : lod);
  };
  walk(scene, false, true, null);
  return { world: groupsOf(oneByProgramKey(world, drawProgramKey, new Set()), size), rest: groupsOf(oneByProgramKey(rest, drawProgramKey, new Set()), size), hide: [...hide] };
}

/**
 * A quality change changed the programs: the scene's held draws asked of the precompile (the present waits for them),
 * the rest handed to the warmer hidden, built in the background. What an earlier change still hides is in it too: its
 * programs so far are for a look that is gone. The split made.
 */
export function rebuildPrograms(scene: THREE.Object3D, gate: { wantQuality(world: readonly (readonly THREE.Object3D[])[]): void }, warmer: { add(d: WarmDraw): void; endRebuild(): void }): QualityGroups {
  warmer.endRebuild();
  const g = qualityGroups(scene);
  gate.wantQuality(g.world);
  if (g.rest.length > 0) warmer.add(hiddenWarmDraw(g.hide, g.rest.flat()));
  return g;
}
