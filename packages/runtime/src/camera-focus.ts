/**
 * What the view is of: how far along it the live camera's target is. A look's depth of field may follow it, so what
 * the player looks at is what is sharp, through every blend from one camera to the next. Worked out from the resolved
 * view each step; nothing in the simulation reads it back.
 */
import { rotateVec, type CameraPose, type V3 } from './camera-rig';

export interface CameraFocus {
  /** From the camera to the target's point (its offset included), along the view (m). */
  readonly distance: number;
  /** The share of the view that has a target: 1, or less while a blend comes from or goes to a camera without one. */
  readonly share: number;
}

const ahead: V3 = [0, 0, 0];

/** The focus of a camera whose target is at `point` (null: that is not in front of it). */
export function focusOn({ position: eye, rotation }: CameraPose, point: V3): CameraFocus | null {
  rotateVec(rotation, 0, 0, -1, ahead);
  const distance = (point[0] - eye[0]) * ahead[0] + (point[1] - eye[1]) * ahead[1] + (point[2] - eye[2]) * ahead[2];
  return distance > 0 ? { distance, share: 1 } : null;
}

/** One camera's focus blended into the next one's, each by its own share: one without a target (null) has no say in the distance. */
export function blendFocus(from: CameraFocus | null, to: CameraFocus | null, w: number): CameraFocus | null {
  const a = (from?.share ?? 0) * (1 - w);
  const b = (to?.share ?? 0) * w;
  if (!(a + b > 0)) return null;
  return { distance: (a * (from?.distance ?? 0) + b * (to?.distance ?? 0)) / (a + b), share: a + b };
}
