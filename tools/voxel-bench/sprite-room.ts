/**
 * The room a sprite's picture is judged in (sprite-room-cli.ts): ground, a wall with a doorway, stairs, a lamp and the
 * sun, all by the commands the editor and MCP send, and sprites with a checked pattern of a few colours no light
 * changes, so what the renderer mixed into it can be counted. They stand, walk and change their frame.
 */
import { makePng } from '../../tests/support/png-make';

/** Sends one command. */
export type Run = (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
/** Publishes a picture as a texture asset. */
export type Publish = (bytes: Buffer, name: string) => Promise<unknown>;

export type Vec3 = readonly [number, number, number];
type Rgba = [number, number, number, number];

/** The room stands clear of the new project's own scene. */
export const ROOM: Vec3 = [0, 0, 80];
/** Texels along a test figure's side, two texels a check, inside a clear border two texels wide. */
export const PATTERN_TEXELS = 16;
/** A walking figure's speed (m/s): a person's walk. */
export const WALK_SPEED = 1.5;
/** How many frames a second the changing figure shows. */
export const FRAME_RATE = 8;
/** A figure's side (m). */
export const FIGURE = 1;
/** The sprite sheet the figures are cut from, and the one of the people. */
const SHEET = 'room-figures';
const PEOPLE = 'room-people';

const RED: Rgba = [220, 30, 30, 255];
const WHITE: Rgba = [255, 255, 255, 255];
const BLUE: Rgba = [30, 60, 220, 255];
const YELLOW: Rgba = [240, 220, 40, 255];

/** One frame of the pattern: checks of `a` and `b` inside a clear border. */
export function patternTexel(x: number, y: number, a: Rgba, b: Rgba): Rgba {
  const last = PATTERN_TEXELS - 3;
  if (x < 2 || y < 2 || x > last || y > last) return [0, 0, 0, 0];
  return ((x >> 1) + (y >> 1)) % 2 === 1 ? a : b;
}

/** A person with the left arm up (as the picture shows it): one plain colour, so whatever light and shadow do shows on it. */
const PERSON = [
  '....##..........',
  '....##...###....',
  '....##..#####...',
  '....##..#####...',
  '....##..#####...',
  '....###..###....',
  '.....###########',
  '......##########',
  '.......######.##',
  '.......######.##',
  '.......######.##',
  '.......######.##',
  '.......######.##',
  '.......######.#.',
  '.......######...',
  '.......######...',
  '.......######...',
  '.......##..##...',
  '.......##..##...',
  '.......##..##...',
  '.......##..##...',
  '.......##..##...',
  '......###..##...',
  '......###..###..',
];
const SKIN: Rgba = [214, 196, 176, 255];

const add = (a: Vec3, b: Vec3): number[] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** The room's material, and the figures' sheet: two frames, one shown alone and both in turn. */
export async function makeRoomMaterials(run: Run, publish: Publish): Promise<void> {
  const n = PATTERN_TEXELS;
  const pattern = (x: number, y: number): Rgba => (x < n ? patternTexel(x, y, RED, WHITE) : patternTexel(x - n, y, BLUE, YELLOW));
  // The pattern shines and its surface is black: no light changes its few colours, so what was mixed into them can be counted.
  await publish(makePng(2 * n, n, (x, y) => [0, 0, 0, pattern(x, y)[3]]), 'room-outline');
  await publish(makePng(2 * n, n, pattern), 'room-pattern');
  await publish(makePng(64, 64, (x, y) => {
    const v = 120 + ((x * 37 + y * 61) % 5) * 9 - (x % 16 === 0 || y % 16 === 0 ? 40 : 0);
    return [v, v - 6, v - 18, 255];
  }), 'room-stone');
  await run('setSpriteSheet', {
    sheet: {
      spriteSheetFormat: 1,
      sheetId: SHEET,
      name: 'Room figures',
      pixelsPerMetre: n / FIGURE,
      pages: [{ color: 'room-outline', emissive: 'room-pattern', size: [2 * n, n] }],
      frames: [['red', 0, 0, 0, n, n], ['blue', 0, n, 0, n, n]],
      animations: [
        { name: 'stands', steps: [[1000]], directions: { front: ['red'] } },
        { name: 'changes', loop: true, steps: [[1000 / FRAME_RATE], [1000 / FRAME_RATE]], directions: { front: ['red', 'blue'] } },
      ],
    },
  });
  const [wide, high] = [PERSON[0]!.length, PERSON.length];
  await publish(makePng(wide, high, (x, y) => (PERSON[y]![x] === '#' ? SKIN : [0, 0, 0, 0])), 'room-person');
  await run('setSpriteSheet', {
    sheet: {
      spriteSheetFormat: 1,
      sheetId: PEOPLE,
      name: 'Room people',
      pixelsPerMetre: 16,
      pages: [{ color: 'room-person', size: [wide, high] }],
      frames: [['stands', 0, 0, 0, wide, high]],
      animations: [{ name: 'stands', steps: [[1000]], directions: { front: ['stands'] } }],
    },
  });
  await run('setMaterial', { material: { materialId: 'room-stone', name: 'room-stone', shader: 'standard', params: { roughness: 1 }, textures: { map: 'room-stone' } } });
  await run('setMaterial', { material: { materialId: 'room-crate', name: 'room-crate', shader: 'standard', params: { roughness: 1, color: '#000000', emissive: '#ffffff' }, textures: { emissiveMap: 'room-pattern' } } });
}

/** An entity of the room, placed relative to it. */
async function place(run: Run, name: string, at: Vec3, args: Record<string, unknown>, rotation?: readonly number[]): Promise<string> {
  const r = await run('createEntity', { sceneId: 'scene-main', parentId: null, name, transform: { position: add(ROOM, at), ...(rotation !== undefined ? { rotation } : {}) }, ...args });
  return String(r['createdId']);
}

/** A box of the room. */
export const box = (run: Run, name: string, at: Vec3, size: Vec3, components: Record<string, unknown> = {}, rotation?: readonly number[]): Promise<string> =>
  place(run, name, at, { kind: 'box', box: { size }, components }, rotation);

/** A crate a metre wide with the figures' pattern on its sides, its foot at `at`. */
export const crate = (run: Run, name: string, at: Vec3, components: Record<string, unknown> = {}, rotation?: readonly number[]): Promise<string> =>
  box(run, name, [at[0], at[1] + 0.5, at[2]], [1, 1, 1], { materials: { '*': 'room-crate' }, ...components }, rotation);

/** Quaternion of a turn about +Y (degrees). */
export const turnY = (deg: number): number[] => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];
/** Quaternion of a turn about +Z (degrees). */
export const turnZ = (deg: number): number[] => [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)];

/** Ground, a wall with a doorway, stairs, a turned block and a thin leaning post (edges of the 3D world), a lamp. */
export async function makeRoom(run: Run): Promise<void> {
  const stone = { materials: { '*': 'room-stone' } };
  // It goes on behind the cameras: a face whose edge passes exactly through the camera's plane has no texture in software rendering.
  await box(run, 'Room ground', [0, -0.1, 2], [24, 0.2, 20], stone);
  await box(run, 'Room wall left', [-3.6, 1.5, -3], [5.8, 3, 0.3], stone);
  await box(run, 'Room wall right', [3.6, 1.5, -3], [5.8, 3, 0.3], stone);
  await box(run, 'Room lintel', [0, 2.6, -3], [1.4, 0.8, 0.3], stone);
  for (let i = 0; i < 5; i += 1) await box(run, `Room stair ${i + 1}`, [4.2 + i * 0.4, 0.1 + i * 0.1, -1.4], [0.4, 0.2 + i * 0.2, 1.4], stone);
  await box(run, 'Room block', [-3.2, 0.5, -1.2], [1, 1, 1], stone, turnY(31));
  await box(run, 'Room post', [2.7, 0.95, -1.2], [0.06, 1.9, 0.06], stone, turnZ(-7));
  await place(run, 'Room lamp', [-1.9, 2.1, -1.4], { kind: 'group', components: { light: { type: 'point', color: '#ffb060', intensity: 6, range: 7, castShadow: true } } });
}

/** A figure of the sheet, its feet at `at`: it stands as it is, or changes its frame. */
export const figure = (run: Run, name: string, at: Vec3, animation: 'stands' | 'changes', components: Record<string, unknown> = {}): Promise<string> =>
  place(run, name, at, { kind: 'group', components: { sprite: { sheet: SHEET, animation }, ...components } });

/** A person, the feet at `at`, lit as any surface is (`look`: more of the sprite). */
export const person = (run: Run, name: string, at: Vec3, look: Record<string, unknown> = {}, components: Record<string, unknown> = {}): Promise<string> =>
  place(run, name, at, { kind: 'group', components: { sprite: { sheet: PEOPLE, animation: 'stands', ...look }, ...components } });

/** What makes a figure walk back and forth along X at `WALK_SPEED`. */
export const walking = (metres: number): Record<string, unknown> => ({ mover: { waypoints: [[metres, 0, 0]], speed: WALK_SPEED, mode: 'pingpong' } });
/** A camera in the room looking along −Z (tilted down by `pitch` degrees); it wins over the scene's own. */
export async function camera(run: Run, at: Vec3, pitch = 0, components: Record<string, unknown> = {}, fovY = 50): Promise<string> {
  const a = (-pitch * Math.PI) / 360;
  return place(run, 'Room camera', at, { kind: 'group', components: { virtualCamera: { rig: 'fixed', priority: 1000, fovY }, ...components } }, [Math.sin(a), 0, 0, Math.cos(a)]);
}

/** Turns the scene's own sun: `yaw` degrees round from shining straight away from the camera (−Z), `down` degrees below the horizon. */
export async function sun(run: Run, yaw: number, down: number, intensity = 1.6): Promise<void> {
  const y = (yaw * Math.PI) / 180;
  const d = (down * Math.PI) / 180;
  const direction = [Math.sin(y) * Math.cos(d), -Math.sin(d), -Math.cos(y) * Math.cos(d)].map((v) => Math.round(v * 1e6) / 1e6);
  await run('setComponent', { entityId: 'light-0001', component: 'light', value: { type: 'directional', color: '#fff4e0', intensity, direction, castShadow: true } });
}
