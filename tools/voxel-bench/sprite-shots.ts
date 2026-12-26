/**
 * The shots of sprite-room-cli.ts: what stands in the room, how it is drawn and which part of the picture is kept.
 * Each shot asks one question about how a sprite looks.
 */
import { DEFAULT_QUALITY_LEVELS } from '@thirdlight/project-model';

import { box, camera, crate, figure, FIGURE, PATTERN_TEXELS, person, sun, turnZ, walking, WALK_SPEED, type Run } from './sprite-room';
import type { Box } from './texel-count';

export interface SpriteVariant {
  name: string;
  /** What is different about it, for the picture. */
  note: string;
  /** The page's flags. */
  query: string;
  /** The look's post settings. */
  post?: Record<string, unknown>;
  /** Project settings set before it (they stay for the variants after it). */
  settings?: Record<string, unknown>;
  /** More changes before it (they stay too); `built` is what the shot's build answered. */
  change?: (run: Run, built: unknown) => Promise<unknown>;
  /** The display's scale (2 on a phone or a laptop at 200 %). */
  displayScale?: number;
  view?: { width: number; height: number };
  /** Wall time before the clock is held (ms). */
  waitMs?: number;
}

export interface SpriteShot {
  name: string;
  question: string;
  build(run: Run): Promise<unknown>;
  variants: SpriteVariant[];
  /** Pictures kept, and every how many drawn frames one is. */
  frames: number;
  every?: number;
  /** The part of the picture kept (CSS pixels). */
  crop(view: { width: number; height: number }): Box;
  /** Where, in the kept part, only the pattern shows: its mixed pixels are counted. */
  pattern?(kept: { width: number; height: number }): Box;
  /** How much the sheet enlarges it. */
  zoom?: number;
}

const FIXED = 'dynamicResolution=off&sharpPixels=off';
/** The levels as they are, and with sharp pixels. */
const LOW: SpriteVariant = { name: 'low', note: 'as it is: drawn at 0.667, upscaled over time', query: `quality=low&renderScale=0.667&${FIXED}` };
const MEDIUM: SpriteVariant = { name: 'medium', note: 'as it is', query: `quality=medium&renderScale=0.667&${FIXED}` };
const HIGH: SpriteVariant = { name: 'high', note: 'as it is: full scale, smoothed over time', query: `quality=high&${FIXED}` };
const SHARP: SpriteVariant = { name: 'sharp', note: 'low with sharp pixels', query: 'quality=low', settings: { sharp_pixels: 1 } };
/** The same with every object drawn by itself, never with others of its look. */
const alone = (v: SpriteVariant): SpriteVariant => ({ ...v, name: `${v.name}-alone`, note: `${v.note}, each drawn alone`, query: `${v.query}&batching=off` });
const GRADED = { grading: { contrast: 0.05 } };
const BLUR = { dof: { enabled: true, focus: 6, aperture: 0.02, maxBlur: 0.02 } };
/** The levels a project ships that wants its blur at low and medium too: theirs switch it off. */
const atEveryLevel = (run: Run): Promise<unknown> => run('setEnvironment', { environment: { qualityLevels: DEFAULT_QUALITY_LEVELS.map(({ post, ...level }) => ({ ...level, post: { ...post, dof: { enabled: true } } })) } });

/** Many frames of a small picture, and from how far away a pixel of the figures is four of its (m, at a view 50 degrees high). */
const SMALL = { width: 640, height: 360 };
const FOUR = SMALL.height / ((4 * PATTERN_TEXELS) / FIGURE) / (2 * Math.tan((25 * Math.PI) / 180));
/** The shot's camera (its build answers its settings) as it is, and moving the picture by whole pixels of the figures' sheet. */
const unstepped: SpriteVariant = { ...SHARP, view: SMALL, name: 'smooth', note: 'as the camera moves', change: (run, built) => setCamera(run, built, {}) };
const stepped: SpriteVariant = { ...SHARP, view: SMALL, name: 'stepped', note: 'by whole pixels of the sheet', change: (run, built) => setCamera(run, built, { pixelsPerMetre: PATTERN_TEXELS / FIGURE }) };
interface BuiltCamera {
  entityId: string;
  virtualCamera: Record<string, unknown>;
}
const setCamera = (run: Run, built: unknown, more: Record<string, unknown>): Promise<unknown> => run('setComponent', { entityId: (built as BuiltCamera).entityId, component: 'virtualCamera', value: { ...(built as BuiltCamera).virtualCamera, ...more } });
const centred = (w: number, h: number, dx = 0, dy = 0) => (v: { width: number; height: number }): Box => ({ x: Math.round((v.width - w) / 2 + dx), y: Math.round((v.height - h) / 2 + dy), width: w, height: h });

export const SPRITE_SHOTS: readonly SpriteShot[] = [
  {
    name: 'stands',
    question: 'A figure that stands still: are its texels even?',
    build: async (run) => {
      await figure(run, 'Stands', [0, 0, 1], 'stands');
      await camera(run, [0, 0.5, 8]);
    },
    variants: [LOW, MEDIUM, HIGH, SHARP, { ...SHARP, name: 'sharp-medium', note: 'medium with sharp pixels', query: 'quality=medium' }, { ...SHARP, name: 'sharp-high', note: 'high with sharp pixels', query: 'quality=high' }],
    frames: 4,
    crop: centred(150, 130),
    pattern: (k) => ({ x: Math.round(k.width / 2) - 24, y: Math.round(k.height / 2) - 24, width: 48, height: 48 }),
    zoom: 2,
  },
  {
    name: 'walks',
    question: 'A figure that walks: do its texels stay whole?',
    build: async (run) => {
      await figure(run, 'Walks', [-1.4, 0, 1], 'stands', walking(2.8));
      await camera(run, [0, 0.5, 8]);
    },
    variants: [LOW, MEDIUM, HIGH, SHARP],
    frames: 7,
    crop: centred(420, 130),
  },
  {
    name: 'acts',
    question: 'A figure that walks and changes its frame 8 times a second: does the old frame show, does an edge tear?',
    build: async (run) => {
      await figure(run, 'Acts', [-1.4, 0, 1], 'changes', walking(2.8));
      await camera(run, [0, 0.5, 8]);
    },
    variants: [LOW, MEDIUM, HIGH, SHARP],
    frames: 12,
    crop: centred(420, 130),
  },
  {
    name: 'crates',
    question: 'A row of crates that moves, drawn together as four or more of one look are: does their pattern stay whole?',
    build: async (run) => {
      for (let i = 0; i < 5; i += 1) await crate(run, `Crate ${i + 1}`, [-3 + i * 1.15, 0, 1], walking(1.4));
      await camera(run, [0, 0.5, 8]);
    },
    variants: [LOW, alone(LOW), MEDIUM, alone(MEDIUM), HIGH, alone(HIGH)],
    frames: 7,
    crop: centred(420, 130),
  },
  {
    name: 'follows',
    question: 'The same figure, seen by a camera that moves too, at half its speed',
    build: async (run) => {
      await figure(run, 'Acts', [-1.4, 0, 1], 'changes', walking(2.8));
      await camera(run, [-0.7, 0.8, 8], 4, { mover: { waypoints: [[1.4, 0, 0]], speed: WALK_SPEED / 2, mode: 'pingpong' } });
    },
    variants: [LOW, MEDIUM, HIGH, SHARP],
    frames: 12,
    crop: centred(420, 130),
  },
  {
    name: 'changes',
    question: 'A figure that changes its frame 8 times a second: how long does the old frame stay?',
    build: async (run) => {
      await figure(run, 'Changes', [0, 0, 1], 'changes');
      await camera(run, [0, 0.5, 8]);
    },
    variants: [LOW, MEDIUM, HIGH, SHARP],
    frames: 12,
    crop: centred(120, 120),
  },
  {
    name: 'pans',
    question: 'A camera that moves at walking speed past figures near and far',
    build: async (run) => {
      for (let i = -3; i <= 3; i += 1) await figure(run, `Near ${i}`, [i * 1.6, 0, 3], 'stands');
      for (let i = -3; i <= 3; i += 1) await figure(run, `Far ${i}`, [i * 1.6 + 0.8, 0, -2], 'stands');
      await camera(run, [-1.2, 1.1, 9], 4, walking(2.4));
    },
    variants: [LOW, HIGH, SHARP],
    frames: 5,
    crop: centred(420, 260),
  },
  {
    name: 'slides',
    question: 'A camera that slides slowly past a figure that stands: how does the picture move?',
    build: async (run) => {
      await figure(run, 'Stands', [0, 0, 1], 'stands');
      const virtualCamera = { rig: 'fixed', priority: 1000, fovY: 50 };
      const entityId = await camera(run, [-0.3, 0.5, 1 + FOUR], 0, { virtualCamera, mover: { waypoints: [[0.6, 0, 0]], speed: 0.15, mode: 'pingpong' } });
      return { entityId, virtualCamera };
    },
    variants: [unstepped, stepped],
    frames: 12,
    every: 5,
    crop: centred(200, 90),
  },
  {
    name: 'catches',
    question: 'A camera that follows somebody and catches up with them when they stop: do they stand still in it as they walk, and how does it come to rest?',
    build: async (run) => {
      const target = await figure(run, 'Walks', [-0.75, 0, 1], 'stands', { mover: { waypoints: [[1.5, 0, 0]], speed: WALK_SPEED, mode: 'pingpong', wait: 1.5 } });
      const virtualCamera = { rig: 'track', priority: 1000, fovY: 50, target, trackOffset: [0, 0.5, FOUR], damping: 0.4 };
      const entityId = await camera(run, [-0.75, 0.5, 1 + FOUR], 0, { virtualCamera });
      return { entityId, virtualCamera };
    },
    variants: [unstepped, stepped],
    // A walk and the rest after it.
    frames: 50,
    every: 3,
    crop: centred(300, 90),
  },
  {
    name: 'edges',
    question: "The 3D world's edges beside a sprite, with and without a post effect",
    build: async (run) => {
      await figure(run, 'Stands', [1.6, 0, 0.4], 'stands');
      await camera(run, [2.4, 1, 5.5]);
    },
    variants: [
      LOW,
      SHARP,
      { ...SHARP, name: 'sharp-graded', note: 'the same with a colour grade: smoothed round the sprite', post: GRADED },
      { ...SHARP, name: 'sharp-graded-high', note: 'and at high, with a look that asks for anti-aliasing', post: { ...GRADED, antialias: 'smaa' }, query: 'quality=high' },
      { name: 'smaa-graded', note: 'full scale without sharp pixels: SMAA over the whole picture', post: { ...GRADED, antialias: 'smaa' }, query: `quality=low&renderScale=1&taau=0&${FIXED}` },
    ],
    frames: 1,
    crop: centred(420, 300, 30, 20),
    zoom: 2,
  },
  {
    name: 'display',
    question: 'Sharp pixels on screens of several sizes, and on scaled ones',
    build: async (run) => {
      await figure(run, 'Stands', [0, 0, 1], 'stands');
      await camera(run, [0, 0.5, 8]);
    },
    variants: [
      { ...SHARP, name: 'sharp-100', note: '1280 × 720 at 100 %' },
      { ...SHARP, name: 'sharp-125', note: '1600 × 900 at 125 %', displayScale: 1.25 },
      { ...SHARP, name: 'sharp-150', note: 'full HD at 150 %', displayScale: 1.5 },
      { ...SHARP, name: 'sharp-1080', note: 'full HD at 100 %', view: { width: 1920, height: 1080 } },
      { ...SHARP, name: 'sharp-4k-150', note: '4K at 150 %: one drawn pixel for 2 × 2 of the display\'s', view: { width: 2560, height: 1440 }, displayScale: 1.5 },
      { ...SHARP, name: 'sharp-4k', note: '4K at 100 %', view: { width: 3840, height: 2160 } },
      { name: 'off-150', note: 'full HD at 150 % without sharp pixels, at full scale', query: `quality=low&renderScale=1&${FIXED}`, displayScale: 1.5 },
    ],
    frames: 1,
    crop: centred(130, 120),
    pattern: (k) => ({ x: Math.round(k.width * 0.32), y: Math.round(k.height * 0.32), width: Math.round(k.width * 0.36), height: Math.round(k.height * 0.36) }),
    zoom: 2,
  },
  {
    name: 'shadows',
    question: 'The shadow with the sun behind the camera, half to the side and straight from the side',
    build: async (run) => {
      await person(run, 'Turns to the view about its height', [-1.6, 0, 1]);
      await person(run, 'Looks at the view', [0, 0, 1], { facing: 'camera' });
      await person(run, 'Stands still', [1.6, 0, 1], { facing: 'fixed' });
      await camera(run, [0, 2.4, 6.5], 14);
    },
    variants: [0, 45, 90, 135].map((yaw) => ({ ...SHARP, name: `sun-${yaw}`, note: `the sun ${yaw}° round from straight behind the camera`, change: (run: Run) => sun(run, yaw, 40) })),
    frames: 1,
    crop: centred(760, 400, 0, 20),
  },
  {
    name: 'lamp',
    question: 'People round a lamp at night: each throws its whole shadow away from it',
    build: async (run) => {
      await sun(run, 0, 40, 0);
      const lamp = [-1.9, -1.4] as const;
      for (const [i, turn] of [-150, -90, -30, 30, 90].entries()) {
        const a = (turn * Math.PI) / 180;
        await person(run, `Round the lamp ${i + 1}`, [lamp[0] + 1.3 * Math.cos(a), 0, lamp[1] - 1.3 * Math.sin(a)]);
      }
      await camera(run, [-1.9, 3.2, 5.5], 26);
    },
    variants: [SHARP, LOW],
    frames: 1,
    crop: centred(760, 480),
  },
  {
    name: 'crowd',
    question: 'What 1, 50 and 200 figures take: draws, programs, textures',
    build: async (run) => {
      await figure(run, 'Figure 0', [-4, 0, 3], 'stands');
      await camera(run, [0, 2.4, 11], 10);
    },
    variants: [1, 50, 200].map((n, i, all) => ({
      ...LOW,
      name: `${n}`,
      note: n === 1 ? 'figure' : 'figures of one sheet',
      change: async (run: Run) => {
        for (let k = i === 0 ? 1 : all[i - 1]!; k < n; k += 1) await figure(run, `Figure ${k}`, [-4 + (k % 20) * 0.42, 0, 3 - Math.floor(k / 20) * 0.5], 'stands');
      },
    })),
    frames: 1,
    crop: centred(900, 420),
  },
  {
    name: 'focus',
    question: 'A blurred room: a figure in focus, one before it, two far behind of which the left always stays sharp, and a post close to the camera before that one',
    build: async (run) => {
      await figure(run, 'At', [0, 0, 1], 'stands');
      await figure(run, 'Before', [-1.1, 0, 3], 'stands');
      await person(run, 'Always sharp', [1.3, 0, -2], { inFocus: true });
      await person(run, 'Behind', [2.4, 0, -2]);
      await box(run, 'Near post', [0.33, 1, 5], [0.05, 2, 0.05], {}, turnZ(-3));
      await camera(run, [0, 1, 7]);
    },
    variants: [
      { ...SHARP, name: 'none', note: 'without blur' },
      { ...SHARP, name: 'blurred', note: 'low with sharp pixels, focused on the middle figure', post: BLUR, change: atEveryLevel },
      { ...SHARP, name: 'blurred-high', note: 'the same at high', post: BLUR, query: 'quality=high' },
      { ...LOW, name: 'blurred-low', note: 'at low as it is, upscaled over time', post: BLUR, change: atEveryLevel },
    ],
    frames: 1,
    crop: centred(820, 420),
    zoom: 2,
  },
];
