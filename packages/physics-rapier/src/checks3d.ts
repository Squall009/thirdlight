/** Whether what a caller hands the port is a number, a point or a rotation it can use. */
import type { PhysicsQuat, PhysicsVec3 } from '@thirdlight/runtime';

export const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const isVec3 = (v: unknown): v is PhysicsVec3 => typeof v === 'object' && v !== null && finite((v as PhysicsVec3).x) && finite((v as PhysicsVec3).y) && finite((v as PhysicsVec3).z);
export const isQuat = (v: unknown): v is PhysicsQuat =>
  typeof v === 'object' && v !== null && finite((v as PhysicsQuat).x) && finite((v as PhysicsQuat).y) && finite((v as PhysicsQuat).z) && finite((v as PhysicsQuat).w) &&
  Math.abs(Math.hypot((v as PhysicsQuat).x, (v as PhysicsQuat).y, (v as PhysicsQuat).z, (v as PhysicsQuat).w) - 1) <= 1e-3;
