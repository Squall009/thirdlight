/**
 * The room a sprite's picture is judged in (sprite-room-cli.ts): ground, a wall with a doorway, stairs, a lamp and the
 * sun, all by the commands the editor and MCP send, and flat test figures with a checked pattern of a few unlit
 * colours, so what the renderer mixed into it can be counted. The figures stand, walk (moved by the simulation),
 * slide (moved inside their material, which reports no motion) and change frame.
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
/** Width (m) the sliding figure slides in. */
const SLIDE = 4;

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

const node = (id: string, type: string, x: number, data?: Record<string, unknown>) => ({ id, type, position: [x, 0], ...(data !== undefined ? { data } : {}) });
const edge = (id: string, a: string, ap: string, b: string, bp: string) => ({ id, from: { node: a, port: ap }, to: { node: b, port: bp } });

/** The pattern's texture, sampled texel by texel and cut out where it is clear. */
const cutOut = (texture: string) => ({
  nodes: [node('s', 'sampleTexture', 800, { texture, wrap: 'clamp', filter: 'nearest' }), node('half', 'float', 800, { value: 0.5 }), node('o', 'unlit', 1000)],
  edges: [edge('x1', 's', 'rgb', 'o', 'color'), edge('x2', 's', 'a', 'o', 'opacity'), edge('x3', 'half', 'value', 'o', 'alphaClip')],
});

const add = (a: Vec3, b: Vec3): number[] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** The materials of the test figures and the room. */
export async function makeRoomMaterials(run: Run, publish: Publish): Promise<void> {
  const n = PATTERN_TEXELS;
  await publish(makePng(n, n, (x, y) => patternTexel(x, y, RED, WHITE)), 'room-pattern');
  await publish(makePng(2 * n, n, (x, y) => (x < n ? patternTexel(x, y, RED, WHITE) : patternTexel(x - n, y, BLUE, YELLOW))), 'room-two-frames');
  await publish(makePng(64, 64, (x, y) => {
    const v = 120 + ((x * 37 + y * 61) % 5) * 9 - (x % 16 === 0 || y % 16 === 0 ? 40 : 0);
    return [v, v - 6, v - 18, 255];
  }), 'room-stone');
  const material = (materialId: string, graph: unknown) => run('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, graph } });
  const still = cutOut('room-pattern');
  await material('room-stands', still);
  await material('room-slides', {
    nodes: [
      node('uv', 'uv', 0), node('sp', 'split', 100), node('wide', 'float', 100, { value: SLIDE / FIGURE }), node('u', 'multiply', 200), node('t', 'time', 100),
      node('v', 'float', 100, { value: WALK_SPEED / SLIDE }), node('d', 'multiply', 200), node('fr', 'fract', 250), node('off', 'multiply', 280), node('at', 'subtract', 300), node('c', 'combine', 500),
      ...still.nodes,
    ],
    edges: [
      edge('a1', 'uv', 'uv', 'sp', 'in'), edge('a2', 'sp', 'x', 'u', 'a'), edge('a3', 'wide', 'value', 'u', 'b'), edge('a4', 't', 'time', 'd', 'a'), edge('a5', 'v', 'value', 'd', 'b'), edge('a6', 'd', 'out', 'fr', 'in'),
      edge('a7', 'fr', 'out', 'off', 'a'), edge('a8', 'wide', 'value', 'off', 'b'), edge('a9', 'u', 'out', 'at', 'a'), edge('b1', 'off', 'out', 'at', 'b'), edge('b2', 'at', 'out', 'c', 'x'), edge('b3', 'sp', 'y', 'c', 'y'), edge('b4', 'c', 'xy', 's', 'uv'),
      ...still.edges,
    ],
  });
  const two = cutOut('room-two-frames');
  await material('room-changes', {
    nodes: [node('t', 'time', 0), node('k', 'float', 0, { value: FRAME_RATE }), node('m', 'multiply', 200), node('f', 'floor', 400), node('b', 'flipbook', 600, { columns: 2, rows: 1 }), ...two.nodes],
    edges: [edge('e1', 't', 'time', 'm', 'a'), edge('e2', 'k', 'value', 'm', 'b'), edge('e3', 'm', 'out', 'f', 'in'), edge('e4', 'f', 'out', 'b', 'frame'), edge('e5', 'b', 'uv', 's', 'uv'), ...two.edges],
  });
  await run('setMaterial', { material: { materialId: 'room-stone', name: 'room-stone', shader: 'standard', params: { roughness: 1 }, textures: { map: 'room-stone' } } });
}

/** An entity of the room, placed relative to it. */
async function place(run: Run, name: string, at: Vec3, args: Record<string, unknown>, rotation?: readonly number[]): Promise<string> {
  const r = await run('createEntity', { sceneId: 'scene-main', parentId: null, name, transform: { position: add(ROOM, at), ...(rotation !== undefined ? { rotation } : {}) }, ...args });
  return String((r['result'] as { entityId?: unknown } | undefined)?.entityId ?? r['entityId'] ?? '');
}

/** A box of the room. */
export const box = (run: Run, name: string, at: Vec3, size: Vec3, components: Record<string, unknown> = {}, rotation?: readonly number[]): Promise<string> =>
  place(run, name, at, { kind: 'box', box: { size }, components }, rotation);

/** Quaternion of a turn about +Y (degrees). */
export const turnY = (deg: number): number[] => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];
/** Quaternion of a turn about +Z (degrees). */
export const turnZ = (deg: number): number[] => [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)];

/** Ground, a wall with a doorway, stairs, a turned block and a thin leaning post (edges of the 3D world), a lamp. */
export async function makeRoom(run: Run): Promise<void> {
  const stone = { materials: { '*': 'room-stone' } };
  await box(run, 'Room ground', [0, -0.1, 0], [24, 0.2, 16], stone);
  await box(run, 'Room wall left', [-3.6, 1.5, -3], [5.8, 3, 0.3], stone);
  await box(run, 'Room wall right', [3.6, 1.5, -3], [5.8, 3, 0.3], stone);
  await box(run, 'Room lintel', [0, 2.6, -3], [1.4, 0.8, 0.3], stone);
  for (let i = 0; i < 5; i += 1) await box(run, `Room stair ${i + 1}`, [4.2 + i * 0.4, 0.1 + i * 0.1, -1.4], [0.4, 0.2 + i * 0.2, 1.4], stone);
  await box(run, 'Room block', [-3.2, 0.5, -1.2], [1, 1, 1], stone, turnY(31));
  await box(run, 'Room post', [2.7, 0.95, -1.2], [0.06, 1.9, 0.06], stone, turnZ(-7));
  await place(run, 'Room lamp', [-1.9, 2.1, -1.4], { kind: 'group', components: { light: { type: 'point', color: '#ffb060', intensity: 6, range: 7, castShadow: true } } });
}

/** The figure: a flat box with one of the pattern's materials, turned to face +Z, its feet at `at`. */
export const figure = (run: Run, name: string, at: Vec3, material: string, components: Record<string, unknown> = {}, width = FIGURE): Promise<string> =>
  box(run, name, [at[0], at[1] + FIGURE / 2, at[2]], [width, FIGURE, 0.02], { materials: { '*': material }, ...components });

/** What makes a figure walk back and forth along X at `WALK_SPEED`. */
export const walking = (metres: number): Record<string, unknown> => ({ mover: { waypoints: [[metres, 0, 0]], speed: WALK_SPEED, mode: 'pingpong' } });
/** What makes a figure slide across its box with no motion reported: the box is as wide as this. */
export const SLIDE_WIDTH = SLIDE;

/** A camera in the room looking along −Z (tilted down by `pitch` degrees); it wins over the scene's own. */
export async function camera(run: Run, at: Vec3, pitch = 0, components: Record<string, unknown> = {}, fovY = 50): Promise<string> {
  const a = (-pitch * Math.PI) / 360;
  return place(run, 'Room camera', at, { kind: 'group', components: { virtualCamera: { rig: 'fixed', priority: 1000, fovY }, ...components } }, [Math.sin(a), 0, 0, Math.cos(a)]);
}

/** Turns the scene's own sun: `yaw` degrees round from shining straight away from the camera (−Z), `down` degrees below the horizon. */
export async function sun(run: Run, yaw: number, down: number): Promise<void> {
  const y = (yaw * Math.PI) / 180;
  const d = (down * Math.PI) / 180;
  const direction = [Math.sin(y) * Math.cos(d), -Math.sin(d), -Math.cos(y) * Math.cos(d)].map((v) => Math.round(v * 1e6) / 1e6);
  await run('setComponent', { entityId: 'light-0001', component: 'light', value: { type: 'directional', color: '#fff4e0', intensity: 1.6, direction, castShadow: true } });
}
