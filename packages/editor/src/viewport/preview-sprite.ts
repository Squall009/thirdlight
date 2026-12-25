/**
 * The preview pane's sprites, played by the game's own player and drawn by
 * what draws a scene's sprites, standing on the stage's grid: one animation
 * or frame of a sheet, or a figure whose animator plays it. It faces the
 * stage's front, so a view that goes round it shows its other sides, as in
 * the game.
 *
 * Browser-only.
 */
import type { AnimatorController, EntityV3, SpriteDirection, SpriteSheet } from '@thirdlight/project-model';
import { spriteDirectionFrames, spriteTimings } from '@thirdlight/project-model/sprite-sheet-edit';
import { previewFrameSeconds, SpritePlayer, type AnimatorControllerLike, type AnimatorMachine, type SpritePicture } from '@thirdlight/runtime';
import { SpriteStand, spriteSheetBox, type SpritesOption } from '@thirdlight/three-adapter';
import * as THREE from 'three';

import { createFigures, FIGURE_HZ } from './figures';
import type { PreviewStage, PreviewSubject } from './preview-renderer';
import type { PreviewObject } from './preview-subjects';

/** How long an animation that does not loop rests on its last picture before it is shown again, seconds. */
const REST_SECONDS = 0.7;
/** From the front and a little above: a figure's face, and the ground it stands on. */
const FROM_THE_FRONT = new THREE.Vector3(0, 0.25, 1);

export interface SpriteShown {
  readonly sheet: SpriteSheet;
  /** The animation played (null: `frame` shows, or nothing). */
  readonly animation: string | null;
  readonly frame: string | null;
  /** The side every view sees (null: the one it looks at). */
  readonly side: SpriteDirection | null;
}

export type SpritePreviewSource = Pick<SpritesOption, 'loadTexture' | 'textureKey'>;

function drawOn(stage: PreviewStage, stand: SpriteStand, picture: SpritePicture): void {
  const renderer = stage.renderer();
  if (renderer !== null) stand.frame(renderer as unknown as Parameters<SpriteStand['frame']>[0], stage.camera, picture);
}

export class SpriteSubject implements PreviewSubject {
  readonly key: string;
  private stage: PreviewStage | null = null;
  private stand: SpriteStand | null = null;
  private player: SpritePlayer | null = null;
  private picture: SpritePicture | null = null;
  private last: number | null = null;
  /** Steps of the simulation that are due, less than one. */
  private due = 0;
  /** Seconds the animation has rested at its end. */
  private rested = 0;
  /** The space the camera was last put before. */
  private framed = '';
  private speed = 1;
  playing = true;

  constructor(
    private what: SpriteShown,
    private readonly source: SpritePreviewSource,
  ) {
    this.key = `sprite:${what.sheet.sheetId}`;
  }

  attach(stage: PreviewStage): void {
    this.stage = stage;
    stage.setGrid(true);
    const { sheetId } = this.what.sheet;
    this.player = new SpritePlayer(spriteTimings([this.what.sheet])[0]!, FIGURE_HZ);
    this.stand = new SpriteStand({ sheet: sheetId }, { sheet: () => this.what.sheet, ...this.source });
    stage.scene.add(this.stand.root);
    this.start();
  }

  /** What is shown from now on: another animation starts, an edited one goes on in the same place. */
  show(what: SpriteShown): void {
    const before = this.what;
    this.what = what;
    if (this.stand === null || this.player === null) return;
    if (before.sheet !== what.sheet) {
      this.player.setSheet(spriteTimings([what.sheet])[0]!);
      this.stand.remake();
    }
    if (before.animation !== what.animation || before.frame !== what.frame || this.player.animation() !== what.animation) this.start();
    else this.frameIt();
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.player?.setSpeed(speed);
  }

  /** Show the step at `at` of the animation, held. */
  hold(at: number): void {
    const { animation } = this.what;
    this.playing = false;
    if (animation !== null) this.player?.restore({ animation, at, held: true, speed: this.speed });
  }

  /** Go on playing: what has ended starts again. */
  resume(): void {
    this.playing = true;
    this.player?.play(this.what.animation ?? undefined);
  }

  /** The step that shows (null: no animation does). */
  step(): number | null {
    return this.player === null || this.player.animation() === null ? null : this.player.shown();
  }

  private start(): void {
    const { animation, frame } = this.what;
    this.due = 0;
    this.rested = 0;
    if (animation !== null) this.player!.play(animation, true);
    else if (frame !== null) this.player!.show(frame);
    this.player!.setSpeed(this.speed);
    this.frameIt();
  }

  /** The camera before the space that what is shown takes, once for each such space: a view that was turned stays. */
  private frameIt(): void {
    const { sheet, animation, frame } = this.what;
    const a = sheet.animations.find((x) => x.name === animation);
    const shown = new Set(a !== undefined ? Object.keys(a.directions).flatMap((d) => spriteDirectionFrames(a, d as SpriteDirection)?.frames ?? []) : frame !== null ? [frame] : []);
    const frames = sheet.frames.filter((f) => shown.has(f[0]));
    const box = spriteSheetBox({ ...sheet, animations: [], frames: frames.length > 0 ? frames : sheet.frames });
    const key = [...box.min.toArray(), ...box.max.toArray()].map((v) => v.toFixed(3)).join(' ');
    if (key === this.framed) return;
    this.framed = key;
    this.stage?.frame(box, FROM_THE_FRONT);
  }

  update(stage: PreviewStage, now: number): void {
    const { stand, player } = this;
    if (stand === null || player === null) return;
    const dt = this.last === null ? 0 : previewFrameSeconds(now, this.last);
    this.last = now;
    if (this.playing) {
      for (this.due += dt * FIGURE_HZ; this.due >= 1; this.due -= 1) player.step();
      this.rested = player.animation() !== null && !player.playing() ? this.rested + dt : 0;
      if (this.rested > REST_SECONDS) this.start();
    }
    const next = { sheet: this.what.sheet.sheetId, animation: player.animation(), step: player.shown(), frame: player.frame(), direction: this.what.side ?? ('object' as const) };
    const p = this.picture;
    if (p === null || p.animation !== next.animation || p.step !== next.step || p.frame !== next.frame || p.direction !== next.direction) this.picture = next;
    drawOn(stage, stand, this.picture!);
  }

  afterRender(): void {
    this.stand?.drawn();
  }

  dispose(): void {
    this.stand?.dispose();
    this.stand = null;
    this.player = null;
    this.stage?.setGrid(false);
    this.stage = null;
  }
}

/** A figure whose animator plays it. */
export interface PreviewFigure extends PreviewObject {
  step(dtSeconds: number): void;
  readonly machine: AnimatorMachine;
  /** Seconds into the animation it plays. */
  time(): number;
}

const FIGURE = 'figure';

/** `controller` running on a sprite of `sheet` under `parent`. */
export function startFigure(controller: AnimatorController, sheet: SpriteSheet, parent: THREE.Object3D, source: SpritePreviewSource): PreviewFigure {
  const sprite = { sheet: sheet.sheetId };
  const figures = createFigures([controller as unknown as AnimatorControllerLike], [sheet]);
  figures.add([{ id: FIGURE, components: { sprite, animator: { controller: controller.controllerId } } } as unknown as EntityV3]);
  const stand = new SpriteStand(sprite, { sheet: () => sheet, ...source });
  parent.add(stand.root);
  let due = 0;
  return {
    root: stand.root,
    box: spriteSheetBox(sheet),
    from: FROM_THE_FRONT,
    machine: figures.machine(FIGURE)!,
    time: () => figures.sprites.handle(FIGURE)!.time(),
    step: (dt) => {
      for (due += dt * FIGURE_HZ; due >= 1; due -= 1) figures.step();
    },
    toDraw: (stage) => drawOn(stage, stand, figures.sprites.pictures.get(FIGURE)!),
    drawn: () => stand.drawn(),
    dispose: () => stand.dispose(),
  };
}
