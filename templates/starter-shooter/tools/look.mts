/**
 * What the course looks like: its materials (each piece of the kit names
 * the ones it wears), the sun and the sky.
 */
import { SCENE, type Command } from './commands.mts';

type Params = Record<string, unknown>;
const material = (materialId: string, name: string, params: Params, textures: Record<string, string> = {}): Command => ({ op: 'setMaterial', args: { material: { materialId, name, shader: 'standard', params, textures } } });

/** The slots of the kit's models and the material each wears. */
export const WEARS: Readonly<Record<string, string>> = { wood: 'wood', timber: 'timber', concrete: 'concrete', gravel: 'gravel', canvas: 'canvas', paint: 'paint', mark: 'mark', dark: 'dark', steel: 'steel', lamp: 'lamp', brass: 'brass', streak: 'streak', flash: 'muzzle-flash' };

export const MATERIALS: readonly Command[] = [
  material('wood', 'Plywood', { color: '#d8cebf', roughness: 0.78 }, { map: 'wood-picture', normalMap: 'wood-normal' }),
  material('timber', 'Timber', { color: '#b29a7d', roughness: 0.85 }, { map: 'wood-picture', normalMap: 'wood-normal' }),
  material('concrete', 'Concrete', { color: '#ffffff', roughness: 0.92 }, { map: 'concrete-picture', normalMap: 'concrete-normal' }),
  material('gravel', 'Gravel', { color: '#ffffff', roughness: 0.96 }, { map: 'gravel-picture', normalMap: 'gravel-normal' }),
  material('canvas', 'Canvas', { color: '#ffffff', roughness: 0.95 }, { map: 'canvas-picture', normalMap: 'canvas-normal' }),
  ...([['paint', 'Paint, white', '#e6e8e4'], ['paint-blue', 'Paint, blue', '#41708f'], ['paint-green', 'Paint, green', '#5f7358'], ['paint-red', 'Paint, red', '#b8301f'], ['paint-rust', 'Paint, rust', '#8a4a37'], ['mark', 'Marking orange', '#f07a2a']] as const).map(([id, name, color]) => material(id, name, { color, roughness: 0.55 }, { map: 'paintwork' })),
  material('dark', 'Dark metal', { color: '#33383d', roughness: 0.5, metalness: 0.4 }),
  material('steel', 'Steel', { color: '#96989a', roughness: 0.45, metalness: 0.5 }),
  material('brass', 'Brass', { color: '#c79a4a', roughness: 0.3, metalness: 0.95 }),
  material('lamp', 'Lamp', { color: '#ffffff', emissive: '#fff2d8', emissiveIntensity: 2 }),
  material('streak', 'Tracer', { color: '#000000', emissive: '#ffc27a', emissiveIntensity: 10 }),
  material('muzzle-flash', 'Muzzle flash', { color: '#000000', emissive: '#ffffff', emissiveIntensity: 9, alphaMode: 'blend', doubleSided: true }, { map: 'muzzle-flash-picture', emissiveMap: 'muzzle-flash-picture' }),
];

/** What a bullet leaves: laid over the surface it struck. */
export const HOLE: Command = { op: 'setMaterial', args: { material: { materialId: 'bullet-hole', name: 'Bullet hole', shader: 'decal', params: {}, textures: { map: 'bullet-hole-picture', normalMap: 'bullet-hole-normal' } } } };

/** A late, clear afternoon: the sun lights what it reaches several times as much as the sky does, so that shadows are seen. */
export const LOOK: readonly Command[] = [
  { op: 'setEnvironment', args: { sceneId: SCENE, environment: { sky: { mode: 'procedural', turbidity: 4, rayleigh: 1.4, cloudCoverage: 0.35, environmentIntensity: 0.12 }, fog: { mode: 'exp2', color: '#c3cfda', density: 0.003 }, post: { toneMapping: 'neutral', exposure: 0.92, antialias: 'smaa', bloom: { enabled: true, strength: 0.06, radius: 0.35, threshold: 6 }, grading: { contrast: 0.08, saturation: 0.06 } } } } },
];
