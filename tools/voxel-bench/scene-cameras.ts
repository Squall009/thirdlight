/**
 * Fixed camera sets for a project's own scene (the demo's hand-over takes, scene-shots-cli.ts), placed as bench data
 * that a game's own scripts never see: one fixed-rig virtual camera an object (priority 0, under the game's camera)
 * and one timeline a camera, played by an engine signal, whose camera track cuts to it and holds it. Signals need no
 * script, so nothing is published into the project and the placement is taken out by deleting what it made.
 */
import { TIMELINE_LIMITS, type TimelineAsset } from '@thirdlight/project-model';
import { yawOf } from './lighting-cameras';

export interface SceneCamera {
  readonly name: string;
  /** The eye (metres, world). */
  readonly eye: readonly [number, number, number];
  /** Yaw (rad, 0 looks along −z) and pitch (rad, down), as the bench's lighting cameras. */
  readonly yaw: number;
  readonly pitch: number;
  /** The ground point at the frame's middle (metres; what the pose was aimed at, for whoever retakes it). */
  readonly target: readonly [number, number, number];
  /** What the picture should show. */
  readonly shows: string;
}

/** The camera's rotation (quaternion x, y, z, w) for a yaw and a downward pitch: the bench cameras' own (CAMERA_QUAT). */
export function sceneCameraRotation(yaw: number, pitch: number): [number, number, number, number] {
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(-pitch / 2), sp = Math.sin(-pitch / 2);
  return [cy * sp, sy * cp, -sy * sp, cy * cp];
}

/** The pose from an eye to a ground point at the frame's middle. */
function aim(name: string, eye: readonly [number, number, number], target: readonly [number, number, number], shows: string): SceneCamera {
  const dx = target[0] - eye[0], dz = target[2] - eye[2];
  const yaw = Number(yawOf(dx, dz).toFixed(4));
  const pitch = Number(Math.atan2(eye[1] - target[1], Math.hypot(dx, dz)).toFixed(4));
  return Object.freeze({ name, eye, yaw, pitch, target, shows });
}

/** The demo's start: the ranger's spawn at the Echo Lake trailhead store (scene-echo-watershed). */
const DEMO_START = [2804.5, 9.05, 329.05] as const;
const up = (h: number, at: readonly [number, number, number] = DEMO_START): [number, number, number] => [at[0], at[1] + h, at[2]];

/**
 * The demo's hand-over cameras (thirdlight-demo, scene-echo-watershed, world echo-watershed-survey, a 2 m bake with
 * mesh rings), two angles each at low's distances: the stamped-prop and plant cut at the detail reach (45 m), the
 * level-1 edge (128 m), the mesh rings' end (192 m), cover's edge (40 m) and a stand of its spruces and pines. Every
 * pose but the stand's stands over the start, west (the forest rising toward the valley side) and south or south-west;
 * the ground under each frame's middle read from the world's plant tiles (the plants stand on it).
 */
export const DEMO_CAMERAS: readonly SceneCamera[] = Object.freeze([
  aim('demo-cut-w', up(30), [2759.5, 9.2, 329.05], 'from 30 m over the trailhead, looking west: the forest\'s trees as models to the detail reach (45 m, the frame\'s middle) and as the mesh rings\' cells past it'),
  aim('demo-cut-s', up(30), [2804.5, 7.5, 374.05], 'from 30 m over the trailhead, looking south: the same cut across the forest south of the store'),
  aim('demo-level1-w', up(20), [2676.5, 13.2, 329.05], 'from 20 m over the trailhead, looking west: the level-1 edge (128 m) at the frame\'s middle, level 1 before it and level 2 past it'),
  aim('demo-level1-sw', up(20), [2694.7, 12.4, 394.9], 'from 20 m over the trailhead, looking south-west: the level-1 edge (128 m) at the frame\'s middle'),
  aim('demo-mesh-end-w', up(30), [2612.5, 16.0, 329.05], 'from 30 m over the trailhead, looking west: the mesh rings\' end (192 m) at the frame\'s middle, the far field\'s bricks past it'),
  aim('demo-mesh-end-s', up(30), [2804.5, 5.5, 521.05], 'from 30 m over the trailhead, looking south: the mesh rings\' end (192 m) at the frame\'s middle'),
  aim('demo-cover-w', [2779.5, 12.0, 323.05], [2739.5, 10.4, 323.05], 'at eye height 25 m west of the store, looking west: the ground cover (ferns, litter, grass) thinning from 24 m and ending at 40 m, the frame\'s middle'),
  aim('demo-cover-s', [2798.5, 11.2, 354.05], [2798.5, 9.2, 394.05], 'at eye height 25 m south of the store, looking south: the cover\'s end at 40 m'),
  aim('demo-trees-eye', [2762, 12.43, 302], [2712, 13.6, 275], 'at eye height in the forest west of the store, looking at a stand of spruces and pines 57 m off: the near trees as models, the stand across the cut'),
  aim('demo-trees-above', [2775, 32.7, 262], [2712, 13.6, 275], 'from 25 m up, 64 m east of the same stand, looking down at it: crowns as models inside the reach, past it as cells'),
]);

/** The named camera sets (`--cameras NAME`). */
export const SCENE_CAMERA_SETS: Readonly<Record<string, readonly SceneCamera[]>> = Object.freeze({ demo: DEMO_CAMERAS });

/** The signal that cuts to camera `name` (an engine signal: no script declares it). */
export function sceneCameraSignal(name: string): string {
  return `bench-camera.${name}`;
}

/** The object a camera is placed as: a fixed-rig virtual camera under every game camera (priority 0). */
export function sceneCameraEntity(sceneId: string, c: SceneCamera): Record<string, unknown> {
  return {
    sceneId,
    kind: 'group',
    name: `Bench camera ${c.name}`,
    transform: { position: [...c.eye], rotation: sceneCameraRotation(c.yaw, c.pitch) },
    components: { virtualCamera: { rig: 'fixed', priority: 0, fovY: 60 } },
  };
}

/**
 * The timeline that cuts to the camera placed as `entityId` when its signal fires and holds it while it plays. It plays
 * as long as a timeline may: a camera kept after a timeline's end is only the most recent of its priority, and the
 * game's own camera (a higher priority) takes the view back; the latest play's camera wins, so the next signal cuts on.
 */
export function sceneCameraTimeline(c: SceneCamera, entityId: string): TimelineAsset {
  return {
    timelineId: `bench-camera-${c.name}`,
    name: `Bench camera ${c.name}`,
    duration: TIMELINE_LIMITS.duration,
    slots: [{ name: 'cam', entity: entityId }],
    playOnSignal: sceneCameraSignal(c.name),
    tracks: [{ trackId: 'cut', type: 'camera', end: 'keep', keys: [{ time: 0, camera: 'cam', blend: 'cut' }] }],
  };
}
