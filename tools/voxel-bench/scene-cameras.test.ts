import { describe, expect, it } from 'vitest';
import { validateTimeline, type ModelErrorV2 } from '@thirdlight/project-model';
import { DEMO_CAMERAS, sceneCameraEntity, sceneCameraRotation, sceneCameraSignal, sceneCameraTimeline } from './scene-cameras';

/** −z (a camera's forward) turned by quaternion q. */
function forward(q: readonly number[]): [number, number, number] {
  const [x, y, z, w] = q as [number, number, number, number];
  // v' = v + 2w(q×v) + 2q×(q×v) with v = (0, 0, −1).
  const v = [0, 0, -1] as const;
  const c1 = [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]];
  const c2 = [y * c1[2]! - z * c1[1]!, z * c1[0]! - x * c1[2]!, x * c1[1]! - y * c1[0]!];
  return [v[0] + 2 * w * c1[0]! + 2 * c2[0]!, v[1] + 2 * w * c1[1]! + 2 * c2[1]!, v[2] + 2 * w * c1[2]! + 2 * c2[2]!];
}

describe('the scene camera sets', () => {
  it('each demo camera looks from its eye at its target, ten cameras with unique names and signals', () => {
    expect(DEMO_CAMERAS).toHaveLength(10);
    expect(new Set(DEMO_CAMERAS.map((c) => c.name)).size).toBe(10);
    expect(new Set(DEMO_CAMERAS.map((c) => sceneCameraSignal(c.name))).size).toBe(10);
    for (const c of DEMO_CAMERAS) {
      const f = forward(sceneCameraRotation(c.yaw, c.pitch));
      const d = [c.target[0] - c.eye[0], c.target[1] - c.eye[1], c.target[2] - c.eye[2]];
      const n = Math.hypot(d[0]!, d[1]!, d[2]!);
      expect(f[0] * d[0]! / n + f[1] * d[1]! / n + f[2] * d[2]! / n).toBeGreaterThan(0.9999);
    }
  });

  it('a camera is a fixed rig under the game\'s camera, and its timeline is a valid one cutting to it on its signal', () => {
    const c = DEMO_CAMERAS[0]!;
    expect(sceneCameraEntity('scene-x', c)).toMatchObject({ sceneId: 'scene-x', components: { virtualCamera: { rig: 'fixed', priority: 0 } }, transform: { position: [...c.eye] } });
    const t = sceneCameraTimeline(c, 'group-000042');
    const errors: ModelErrorV2[] = [];
    validateTimeline(t, '/timeline', errors);
    expect(errors).toEqual([]);
    expect(t.playOnSignal).toBe(sceneCameraSignal(c.name));
    expect(t.slots).toEqual([{ name: 'cam', entity: 'group-000042' }]);
    expect(t.tracks[0]).toMatchObject({ type: 'camera', end: 'keep', keys: [{ time: 0, camera: 'cam', blend: 'cut' }] });
  });
});
