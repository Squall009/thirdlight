/**
 * One sprite drawn on its own, by what draws a scene's (`adapter-sprites.ts`): the editor's previews of a sheet and of
 * an animator's figure. Its root is put in whatever scene draws it, and who draws that scene tells it of each frame,
 * before and after.
 */
import * as THREE from 'three';
import type { SpriteComponent, SpriteSheet } from '@thirdlight/project-model';
import { createResourceManager, type SpritePicture } from '@thirdlight/runtime';

import { AdapterSprites } from './adapter-sprites';
import type { RegionUploadRenderer } from './region-texture';
import { SheetPictures } from './sprite-pictures';
import type { SpritesOption } from './sprite-sheets';

const ONE = 'stand';
const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

/** The space a sheet's pictures take round the pivot, whichever shows and however it is turned. */
export function spriteSheetBox(sheet: SpriteSheet): THREE.Box3 {
  const { side, bottom, top } = new SheetPictures(sheet).bounds;
  return new THREE.Box3(new THREE.Vector3(-side, bottom, -side), new THREE.Vector3(side, top, side));
}

export class SpriteStand {
  readonly root = new THREE.Group();
  private node = new THREE.Group();
  private readonly resources = createResourceManager({ schedule: (settle) => queueMicrotask(settle) });
  private readonly sprites: AdapterSprites;
  private readonly frustum = new THREE.Frustum();
  private readonly seen = new THREE.Matrix4();
  private readonly pictures = new Map<string, SpritePicture>();

  constructor(
    private component: SpriteComponent,
    option: SpritesOption,
  ) {
    this.sprites = new AdapterSprites({
      option,
      resources: this.resources,
      nodeFor: () => this.node,
      // Nothing is joined with it, and no kept shadow map holds it.
      regroup: () => undefined,
      drawOf: () => null,
      shadowChanged: () => undefined,
      changed: () => undefined,
      now: () => performance.now(),
    });
    this.stand();
  }

  private stand(): void {
    this.root.add(this.node);
    this.sprites.realize(ONE, this.component, { sprite: this.component });
  }

  /** The sheet was edited, or the sprite is another one: it is made again. Images that are here are not read again. */
  remake(component = this.component): void {
    this.component = component;
    this.node.removeFromParent();
    this.node = new THREE.Group();
    this.sprites.release(ONE);
    this.stand();
  }

  /** Its images are on their way: it shows what it showed before, or nothing yet. */
  get waiting(): boolean {
    return this.sprites.diagnostics().waiting > 0;
  }

  /** Before a frame: what it shows (absent: the first picture of what its component plays), to `camera`. */
  frame(renderer: RegionUploadRenderer, camera: THREE.Camera, picture?: SpritePicture): void {
    if (picture !== undefined) this.pictures.set(ONE, picture);
    else this.pictures.delete(ONE);
    this.root.updateMatrixWorld();
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem);
    this.sprites.frame(renderer, { camera, frustum: this.frustum, hidden: NOTHING_HIDDEN }, { pictures: this.pictures });
  }

  /** The frame is drawn. */
  drawn(): void {
    this.sprites.drawn();
  }

  dispose(): void {
    this.root.removeFromParent();
    this.sprites.release(ONE);
    this.sprites.dispose();
    this.resources.dispose();
  }
}
