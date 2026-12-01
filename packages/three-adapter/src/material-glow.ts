/**
 * A material record's glow as every draw reads it: its glow colour
 * (`params.emissive`, sRGB) in linear light times its glow strength
 * (`params.emissiveIntensity`). One reading for the voxel surfaces, the
 * light volume's emitters and the fluid shader.
 */
import { Color } from 'three';

const HEX = /^#?([0-9a-f]{6})$/i;

/** The record's glow (linear rgb radiance), or null when either leaves it dark (no strength, or black). */
export function recordGlow(params: Readonly<Record<string, unknown>>): [number, number, number] | null {
  const hex = typeof params['emissive'] === 'string' ? HEX.exec(params['emissive'])?.[1] : undefined;
  const strength = params['emissiveIntensity'];
  if (hex === undefined || typeof strength !== 'number' || !(strength > 0)) return null;
  const c = new Color().setHex(parseInt(hex, 16));
  if (c.r + c.g + c.b <= 0) return null;
  return [c.r * strength, c.g * strength, c.b * strength];
}
