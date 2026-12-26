/**
 * Neutral 3D scenes for the character controller tests — a floor
 * (top at y = 0) and whatever blocks a test adds, a player capsule (the
 * default 0.3 m × 1.8 m) standing on the floor, run through the production
 * game host with the manifest's 3D module set and a recorded input.
 */
import { expect } from 'vitest';

import { physics3DConfigOf, type ActionFrame, type CameraViewInfo } from '@thirdlight/runtime';

import { stepDigest } from '@thirdlight/game-host';

import { startHarness, type Harness, type Mode } from '../m22-worker/harness';

export type Any = any;
export const HZ = 120;
export const DT = 1 / HZ;
export const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
/** The manifest module set of a 3D project with a controller (project-model's resolution). */
export const MODULES_3D = ['thirdlight.character3d:controller', 'thirdlight.input:keyboard-gamepad', 'thirdlight.physics-rapier:3d'];
export const T = (position: number[], rotation: number[] = [0, 0, 0, 1], scale: number[] = [1, 1, 1]) => ({ position, rotation, scale });
export const tiltZ = (deg: number) => [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)];
/** The capsule origin's height standing on y = 0 (half its 1.8 m height, plus the skin). */
export const STAND_Y = 0.91;

/** A box collider (centre, half extents) as an entity. */
export function block(id: string, center: number[], half: number[], rotation?: number[]): Any {
  return { id, components: { transform: T(center, rotation), box: { size: [half[0]! * 2, half[1]! * 2, half[2]! * 2], material: { color: '#888888' } }, collider: { shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] } } } };
}

export function sceneOf(controller: Any, start: number[], extra: Any[], id = 'c3d'): { snapshot: Any; physics: Any; entities: Any[] } {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 6, 14]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 200 } } },
    { id: 'player-0001', components: { transform: T(start), controller } },
    block('floor-0001', [0, -0.5, 0], [30, 0.5, 30]),
    ...extra,
  ];
  return {
    entities,
    snapshot: { snapshotId: `${id}@r1`, projectId: id, revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } },
    physics: physics3DConfigOf(entities, SETTINGS),
  };
}

/** A held move for `steps` steps from step 0 (then released), optional per-step overrides. */
export function holdMove(steps: number, moveX: number, moveY: number, extra: (i: number) => Partial<ActionFrame> = () => ({})): ActionFrame[] {
  const out: ActionFrame[] = [];
  for (let i = 0; i < steps; i += 1) out.push({ stepIndex: i, moveX, moveY, jump: 'none', ...extra(i) } as ActionFrame);
  return out;
}

export interface Run {
  h: Harness;
  digests: string[];
  /** The player's committed transform. */
  player: { position: number[]; rotation: number[] };
  errors: Any[];
  /** The player origin and grounding (1/0) after every step (single mode only). */
  path: number[][];
  /** Where its controller was taking it after every step (null: its input did not move it on its feet; single mode only). */
  steers: Any[];
  /** The player after a step (single mode only; the settle steps a run begins with are not recorded): its origin, whether it stands on something, its stance, height and facing (degrees) as scripts read them, and the view. */
  at(step: number): { x: number; y: number; z: number; grounded: boolean; stance: string; height: number; facing: number; view: CameraViewInfo };
  /** Where a watched object stood after every step, and how it was drawn there (single mode only; `runScene`'s `watch`). */
  watched(id: string): readonly WatchedStep[];
}

export interface WatchedStep {
  readonly position: readonly number[];
  readonly rotation: readonly number[];
  readonly drawn: { readonly position: readonly number[]; readonly rotation: readonly number[] };
}

/** Run a scene with a recorded input until `steps` steps executed (`extra`: more for the harness, and the objects to `watch`). */
export async function runScene(mode: Mode, scene: { snapshot: Any; physics: Any }, replay: readonly ActionFrame[], steps: number, { watch = [], ...extra }: Record<string, unknown> & { watch?: readonly string[] } = {}, cameraYaw?: number): Promise<Run> {
  const h = await startHarness(mode, { snapshot: scene.snapshot, settings: SETTINGS, physics: scene.physics, digestSteps: true, replay, modules: MODULES_3D, host: { buildId: 'b' }, ...extra });
  // The camera framework's yaw input (a test sets it on the page runtime).
  if (cameraYaw !== undefined) (h.rt as Any).cameraYawSource = () => cameraYaw;
  const path: number[][] = [];
  const steers: Any[] = [];
  const states = new Map<number, ReturnType<Run['at']>>();
  const watched = new Map(watch.map((id): [string, WatchedStep[]] => [id, []]));
  if (mode === 'single') {
    const rt = h.rt;
    const digests = h.digests;
    // Keep the digest watcher and record the path too.
    rt.setStepWatcher?.((step) => {
      digests.push(stepDigest(rt));
      // The committed result (the runtime's last 3D result of the player controller): x, y, z and grounded (1/0).
      const c = rt.controllers.result('player-0001');
      if (c !== undefined) path.push([c.position.x, c.position.y, c.position.z, c.grounded ? 1 : 0]);
      steers.push(rt.controllers.going('player-0001').steering);
      const state = rt.controllers.characterState('player-0001');
      if (c !== undefined && state !== undefined) states.set(step - 1, { ...c.position, grounded: c.grounded, stance: state.stance, height: state.height, facing: state.facing, view: rt.cameraView() });
      if (watched.size > 0) watchStep(rt, watched);
      return false;
    });
  }
  let now = 10;
  let i = 0;
  while (h.digests.length < steps) {
    const n = [1, 2, 0, 3, 1][i++ % 5]!;
    now += n * DT + DT * 0.1 * ((i % 3) - 1);
    await h.tick(now);
    if (scene.snapshot.saveSchema === undefined) continue;
    // What the game saves and loads is done between the frames.
    await h.host.projectSaves?.idle();
    await new Promise((done) => setTimeout(done, 0));
  }
  const t = h.rt.getInterpolatedState().state.transforms.find((x: Any) => x.id === 'player-0001');
  const d = h.rt.getDiagnostics();
  return { h, digests: [...h.digests], player: { position: [...t.position], rotation: [...t.rotation] }, errors: d.ok ? d.diagnostics.errors : [d], path, steers, at: (step) => states.get(step) ?? expect.fail(`step ${step} was not recorded`), watched: (id) => watched.get(id) ?? expect.fail(`"${id}" was not watched`) };
}

/** Where the watched objects are after a step. */
function watchStep(rt: Any, watched: ReadonlyMap<string, WatchedStep[]>): void {
  const stands = new Map<string, Pick<WatchedStep, 'position' | 'rotation'>>();
  rt.forEachCommitted((id: string, position: number[], rotation: number[]) => {
    if (watched.has(id)) stands.set(id, { position: [...position], rotation: [...rotation] });
  });
  rt.forEachStepPair((id: string, _before: unknown, now: { position: number[]; rotation: number[] }) => {
    const at = stands.get(id);
    if (at !== undefined) watched.get(id)!.push({ ...at, drawn: { position: [...now.position], rotation: [...now.rotation] } });
  });
}
