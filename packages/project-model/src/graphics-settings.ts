/**
 * The graphics settings: every visual setting a quality level (a preset: Low, Medium, High or a project's own) sets,
 * by itself, with a name, a help text and the choices to offer. One table for all who show or change them: the
 * engine's in-game graphics menu, a project's own menu (the `setSetting` action, a settings field, scripts) and the
 * editor's Project Settings → Quality.
 *
 * A player picks a preset and changes what they like: each choice lays over the preset's own value
 * (`drawnQualityLevel`), the rest stays the preset's. A value is what the level's field holds (a share, a size in
 * texels, a tier's name), and what a player reads is the choice's label.
 *
 * What is not a player's choice stays the level's: its lighting tier, budgets and techniques.
 *
 * Pure: no I/O.
 */
import { FAR_ERROR_PIXELS_BY_TIER, FAR_ERROR_PIXELS_RANGE, RELIEF_STEPS, VOXEL_RING_SCALES } from '@thirdlight/voxel';
import { frameRateCapOf, projectFrameRateCap, type FrameRateCap } from './frame-rate-cap';
import { lodTuningOf, LOD_BIAS_MAX, LOD_BIAS_MIN } from './model-lod';
import {
  DEFAULT_LIGHTING_TIER,
  DEFAULT_QUALITY_LEVELS,
  DEFAULT_SURFACE_LIGHT_MS,
  levelLighting,
  levelScalingIsEngineDefault,
  levelVoxels,
  LIGHTING_TIER_SETTINGS,
  PLAYER_MEMORY_SCALE_MAX,
  PIXEL_RATIO_CAP_MAX,
  PIXEL_RATIO_CAP_MIN,
  REFLECTION_QUALITIES,
  SHADOW_ATLAS_SIZES,
  SHADOW_MAP_SIZES,
  UPSCALED_RENDER_SCALE,
  VOXEL_RING_SCALE_MAX,
  VOXEL_RING_SCALE_MIN,
  VOXEL_TEXEL_DENSITIES,
  type DrawnQualityLevel,
  type QualityLevelConfig,
} from './quality-levels';
import { AMBIENT_OCCLUSION_KINDS, ANTIALIAS_KINDS, ownRenderSettingsOf, RENDER_SCALE_DEFAULT, RENDER_SCALE_MAX, RENDER_SCALE_MIN, type AntialiasKind } from './render-settings';

/** Where a menu groups the settings, in the order it shows the groups. */
export const GRAPHICS_GROUPS = Object.freeze([
  Object.freeze({ id: 'display' as const, label: 'Display' }),
  Object.freeze({ id: 'light' as const, label: 'Light and shadows' }),
  Object.freeze({ id: 'effects' as const, label: 'Effects' }),
  Object.freeze({ id: 'world' as const, label: 'World' }),
]);
export type GraphicsGroup = (typeof GRAPHICS_GROUPS)[number]['id'];

/** The settings by their keys, in the order a menu shows them. */
export const GRAPHICS_SETTING_KEYS = [
  'fullscreen',
  'brightness',
  'renderScale',
  'dynamicResolution',
  'frameRateCap',
  'pixelRatio',
  'antialias',
  'sharpPixels',
  'textureMemory',
  'shadows',
  'lampShadows',
  'contactShadows',
  'ambientOcclusion',
  'indirectLight',
  'reflections',
  'bloom',
  'depthOfField',
  'vignette',
  'fog',
  'water',
  'drawDistance',
  'distantDetail',
  'surfaceTextures',
  'surfaceRelief',
  'modelDetail',
  'groundCover',
] as const;
export type GraphicsSettingKey = (typeof GRAPHICS_SETTING_KEYS)[number];
export const isGraphicsSetting = (k: unknown): k is GraphicsSettingKey => (GRAPHICS_SETTING_KEYS as readonly unknown[]).includes(k);

/** A setting's value; null: none chosen (no frame-rate limit, the machine's own texture memory, the scene's own anti-aliasing). */
export type GraphicsValue = number | string | boolean | null;
/** What a player chose by themselves, setting by setting (one left out: the preset's). */
export type GraphicsChoices = Readonly<Partial<Record<GraphicsSettingKey, GraphicsValue>>>;
/** Nothing chosen: every setting is the preset's. */
export const NO_GRAPHICS_CHOICES: GraphicsChoices = Object.freeze({});

/**
 * What a game has to hold or do for a setting to change its picture: a menu leaves out the settings of what is not
 * there. `window`: the page can take the whole screen and give it back; `webgpu`: the renderer; `dense`: a display with more than one pixel a CSS pixel; `smooth`: its pixels are not
 * drawn sharp (sharp pixels leave no scale and no smoothing to choose); `sharp`: the project draws them sharp unless
 * the player turns it off; `look`: a scene whose look has screen effects; the rest is what a scene shows.
 */
export type GraphicsNeed = 'window' | 'webgpu' | 'dense' | 'smooth' | 'sharp' | 'look' | 'bloom' | 'ssao' | 'dof' | 'vignette' | 'fog' | 'water' | 'voxels' | 'cover';

export interface GraphicsChoice {
  readonly value: GraphicsValue;
  readonly label: string;
}

export interface GraphicsSetting {
  readonly key: GraphicsSettingKey;
  readonly group: GraphicsGroup;
  readonly label: string;
  /** One or two plain sentences: what the player sees, and what it costs. */
  readonly help: string;
  /** The choices offered, the cheapest first (for a switch: off, on). */
  readonly choices: readonly GraphicsChoice[];
  /** Any value between two bounds is one, not only the choices offered. */
  readonly range?: { readonly min: number; readonly max: number };
  readonly needs: readonly GraphicsNeed[];
  /** A quality level sets it, so it has a value of its own at each preset. */
  readonly inLevel: boolean;
  /**
   * Picking a preset puts it back to the preset's value. Not so what a player sets for their machine and their eyes
   * whatever the preset: the frame-rate limit, the texture memory, sharp pixels.
   */
  readonly withPreset: boolean;
}

/** What the project's own settings give where a level leaves a setting out. */
export interface GraphicsBase {
  readonly render: ReturnType<typeof ownRenderSettingsOf>;
  readonly lodBias: number;
  readonly frameRateCap: FrameRateCap | null;
}

/** The base a project's settings (`content.settings`) make. */
export function graphicsBaseOf(settings: unknown): GraphicsBase {
  return { render: ownRenderSettingsOf(settings), lodBias: lodTuningOf(settings as Parameters<typeof lodTuningOf>[0]).bias, frameRateCap: projectFrameRateCap(settings) };
}

/**
 * The render scale and the dynamic resolution at a level: the level's, else the project's. The engine's own levels
 * hold theirs as defaults under the project's (`levelScalingIsEngineDefault`).
 */
function levelScaling(level: QualityLevelConfig, own: GraphicsBase['render']): { readonly renderScale: number; readonly dynamicResolution: boolean } {
  if (!levelScalingIsEngineDefault(level)) return { renderScale: level.renderScale ?? own.renderScale ?? RENDER_SCALE_DEFAULT, dynamicResolution: level.dynamicResolution ?? own.dynamicResolution ?? false };
  const engine = DEFAULT_QUALITY_LEVELS.find((l) => l.id === level.id)!;
  return { renderScale: own.renderScale ?? engine.renderScale ?? RENDER_SCALE_DEFAULT, dynamicResolution: own.dynamicResolution ?? engine.dynamicResolution ?? false };
}

/** How far a player may take the picture's brightness (1: as the game draws it). */
const BRIGHTNESS_RANGE = Object.freeze({ min: 0.5, max: 2 });

type Fields = Record<string, unknown>;

interface Row extends GraphicsSetting {
  /** The level fields it sets (a dotted path inside `post`): what "the level's own" means, and what clearing it takes away. */
  readonly fields: readonly string[];
  /** Its value from what a menu, a settings field or a stored record holds (undefined: not one of its values). */
  readonly of: (raw: unknown) => GraphicsValue | undefined;
  /** How a value that is none of the choices reads. */
  readonly text: (v: GraphicsValue) => string;
  readonly read: (level: QualityLevelConfig, base: GraphicsBase) => GraphicsValue;
  /** Put a value into a level (its fields were cleared; `was`: the level before). */
  readonly write: (level: Fields, v: GraphicsValue, was: QualityLevelConfig) => void;
}

/** A field of a level by its path. */
function fieldAt(level: Fields, path: string): unknown {
  let at: unknown = level;
  for (const k of path.split('.')) at = typeof at === 'object' && at !== null ? (at as Fields)[k] : undefined;
  return at;
}

/** `level` with the field at `path` set (undefined: taken away, and what is left empty by it), what lies above it copied. */
function withField(level: Fields, path: string, value: unknown): Fields {
  const [k, ...rest] = path.split('.') as [string, ...string[]];
  const out: Fields = { ...level };
  let next = value;
  if (rest.length > 0) {
    const inner = withField((out[k] as Fields | undefined) ?? {}, rest.join('.'), value);
    next = Object.keys(inner).length > 0 ? inner : undefined;
  }
  if (next === undefined) delete out[k];
  else out[k] = next;
  return out;
}

const put = (level: Fields, path: string, value: unknown): void => {
  const next = withField(level, path, value);
  for (const k of Object.keys(level)) if (!(k in next)) delete level[k];
  Object.assign(level, next);
};

const percent = (v: GraphicsValue): string => (typeof v === 'number' ? `${Math.round(v * 100)}%` : String(v));
const plain = (v: GraphicsValue): string => String(v);
const numberOf = (raw: unknown): number | undefined => {
  const n = typeof raw === 'string' && /^\d{1,5}(\.\d{1,4})?$/.test(raw) ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

type About = Pick<Row, 'group' | 'label' | 'help'> & { readonly needs?: readonly GraphicsNeed[]; readonly inLevel?: boolean; readonly withPreset?: boolean };
type Reads = Pick<Row, 'fields' | 'read'> & Partial<Pick<Row, 'write'>>;
type Unkeyed = Omit<Row, 'key'>;

const common = (about: About, reads: Reads): Pick<Unkeyed, 'group' | 'label' | 'help' | 'needs' | 'inLevel' | 'withPreset' | 'fields' | 'read' | 'write'> => ({
  group: about.group,
  label: about.label,
  help: about.help,
  needs: about.needs ?? [],
  inLevel: about.inLevel ?? true,
  withPreset: about.withPreset ?? true,
  fields: reads.fields,
  read: reads.read,
  write: reads.write ?? ((level, v) => put(level, reads.fields[0]!, v)),
});

/** Off or on. */
const toggle = (about: About, reads: Reads): Unkeyed => ({
  ...common(about, reads),
  choices: [
    { value: false, label: 'Off' },
    { value: true, label: 'On' },
  ],
  of: (raw) => (raw === true || raw === 'on' ? true : raw === false || raw === 'off' ? false : undefined),
  text: (v) => (v === true ? 'On' : 'Off'),
});

/** One of a list of names or sizes. */
const oneOf = <V extends string | number>(about: About, choices: readonly (readonly [V, string])[], reads: Reads, all: readonly V[] = choices.map(([v]) => v), text: Row['text'] = plain): Unkeyed => ({
  ...common(about, reads),
  choices: choices.map(([value, label]) => ({ value, label })),
  of: (raw) => {
    const v = typeof all[0] === 'number' ? numberOf(raw) : raw;
    return (all as readonly unknown[]).includes(v) ? (v as V) : undefined;
  },
  text,
});

/** Any number between two bounds, some of them offered. */
const amount = (about: About, offered: readonly (number | readonly [number, string])[], range: { readonly min: number; readonly max: number }, reads: Reads, text: Row['text'] = percent): Unkeyed => ({
  ...common(about, reads),
  choices: offered.map((c) => (typeof c === 'number' ? { value: c, label: text(c) } : { value: c[0], label: c[1] })),
  range,
  of: (raw) => {
    const v = numberOf(raw);
    return v !== undefined && v >= range.min && v <= range.max ? v : undefined;
  },
  text,
});

/** An effect of the scenes' looks: a level turns it off or leaves it as the look has it. */
const effect = (about: About, name: 'bloom' | 'dof' | 'vignette'): Unkeyed =>
  toggle({ ...about, needs: [name] }, { fields: [`post.${name}.enabled`], read: (l) => l.post?.[name]?.enabled !== false, write: (l, v) => (v === false ? put(l, `post.${name}.enabled`, false) : undefined) });

const TIER_LABELS = [
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
] as const;

const ROWS: Readonly<Record<GraphicsSettingKey, Unkeyed>> = {
  // What it is stands with the page's window, not in a player's record: they change it with a key as well.
  fullscreen: toggle(
    { group: 'display', label: 'Full screen', help: 'The game on the whole screen, or in a window.', needs: ['window'], inLevel: false, withPreset: false },
    { fields: [], read: () => false, write: () => undefined },
  ),
  brightness: amount(
    { group: 'display', label: 'Brightness', help: 'How light the dark parts of the picture are. Black stays black and white stays white.', inLevel: false, withPreset: false },
    [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5],
    BRIGHTNESS_RANGE,
    { fields: [], read: () => 1, write: () => undefined },
  ),
  renderScale: amount(
    { group: 'display', label: 'Resolution scale', help: "How much of the screen's resolution the 3D picture is drawn at. Lower is faster and softer.", needs: ['smooth'] },
    [RENDER_SCALE_MIN, 0.6, UPSCALED_RENDER_SCALE, 0.75, 0.85, RENDER_SCALE_MAX],
    { min: RENDER_SCALE_MIN, max: RENDER_SCALE_MAX },
    { fields: ['renderScale'], read: (l, b) => levelScaling(l, b.render).renderScale },
  ),
  dynamicResolution: toggle(
    { group: 'display', label: 'Dynamic resolution', help: 'Draws at a lower resolution while the graphics card falls behind, and goes back up when it has room.', needs: ['smooth'] },
    { fields: ['dynamicResolution'], read: (l, b) => levelScaling(l, b.render).dynamicResolution },
  ),
  frameRateCap: {
    ...common(
      { group: 'display', label: 'Frame rate limit', help: 'The most frames drawn each second. A limit keeps the machine cooler and quieter and saves its battery.', withPreset: false },
      {
        fields: ['frameRateCap'],
        // The game's own cap and the level's: the lower one holds.
        read: (l, b) => (l.frameRateCap === undefined ? b.frameRateCap : Math.min(l.frameRateCap, b.frameRateCap ?? Infinity)),
        write: (l, v) => put(l, 'frameRateCap', v ?? undefined),
      },
    ),
    choices: [
      { value: 30, label: '30' },
      { value: 60, label: '60' },
      { value: 120, label: '120' },
      { value: null, label: 'No limit' },
    ],
    of: frameRateCapOf,
    text: plain,
  },
  pixelRatio: amount(
    { group: 'display', label: 'Pixel density', help: 'Pixels drawn for each step of a high-density display. More is sharper and much slower.', needs: ['dense'] },
    [PIXEL_RATIO_CAP_MIN, 1.25, 1.5, PIXEL_RATIO_CAP_MAX],
    { min: PIXEL_RATIO_CAP_MIN, max: PIXEL_RATIO_CAP_MAX },
    { fields: ['pixelRatio'], read: (l) => l.pixelRatio ?? PIXEL_RATIO_CAP_MIN },
    (v) => `${String(v)}×`,
  ),
  antialias: {
    ...oneOf<AntialiasKind>(
      { group: 'display', label: 'Anti-aliasing', help: 'Smooths jagged edges. Temporal also rebuilds detail when the resolution scale is low; it can blur what moves fast.', needs: ['smooth'] },
      [
        ['none', 'Off'],
        ['fxaa', 'FXAA'],
        ['smaa', 'SMAA'],
        ['taau', 'Temporal'],
      ],
      {
        fields: ['post.antialias', 'msaa'],
        read: (l) => l.post?.antialias ?? null,
        // Off is off: a frame without screen effects would else be drawn with the canvas's own samples.
        write: (l, v) => {
          put(l, 'post.antialias', v);
          if (v === 'none') put(l, 'msaa', 0);
        },
      },
      ANTIALIAS_KINDS,
      (v) => (v === null ? "The scene's own" : String(v)),
    ),
  },
  sharpPixels: toggle(
    { group: 'display', label: 'Sharp pixels', help: 'Every pixel drawn as it is, without scaling or smoothing.', needs: ['sharp'], inLevel: false, withPreset: false },
    { fields: [], read: (_l, b) => b.render.sharpPixels, write: () => undefined },
  ),
  textureMemory: {
    ...common({ group: 'display', label: 'Texture memory', help: "How much of the graphics card's memory textures may take. More keeps distant surfaces sharp; on a card without the memory the game slows down.", inLevel: false, withPreset: false }, { fields: [], read: () => null, write: () => undefined }),
    choices: [
      { value: null, label: 'Automatic' },
      { value: 1, label: 'Low' },
      { value: 2, label: 'Medium' },
      { value: 3, label: 'High' },
      { value: PLAYER_MEMORY_SCALE_MAX, label: 'Highest' },
    ],
    range: { min: 1, max: PLAYER_MEMORY_SCALE_MAX },
    of: (raw) => {
      if (raw === null || raw === 'auto') return null;
      const v = numberOf(raw);
      return v !== undefined && v >= 1 && v <= PLAYER_MEMORY_SCALE_MAX ? v : undefined;
    },
    text: (v) => `${String(v)}×`,
  },
  shadows: oneOf(
    { group: 'light', label: 'Shadow resolution', help: "The largest map the sun's shadows are drawn into. Higher gives cleaner shadow edges." },
    SHADOW_MAP_SIZES.map((n) => [n, String(n)] as const),
    { fields: ['shadowMapSize'], read: (l) => l.shadowMapSize ?? SHADOW_MAP_SIZES[SHADOW_MAP_SIZES.length - 1]! },
  ),
  lampShadows: oneOf(
    { group: 'light', label: 'Lamp shadows', help: 'The room all lamp shadows share. With less, small or distant lamps cast coarse shadows or none.' },
    [
      [1024, 'Lowest'],
      [LIGHTING_TIER_SETTINGS.low.shadowAtlas, 'Low'],
      [LIGHTING_TIER_SETTINGS.medium.shadowAtlas, 'Medium'],
      [LIGHTING_TIER_SETTINGS.high.shadowAtlas, 'High'],
    ],
    { fields: ['shadowAtlas'], read: (l) => levelLighting(l).shadowAtlas },
    SHADOW_ATLAS_SIZES,
  ),
  contactShadows: toggle(
    { group: 'light', label: 'Contact shadows', help: 'Fine shadows in sunlight where things touch: grass on the ground, a railing on a wall.', needs: ['look'] },
    { fields: ['contactShadows'], read: (l) => levelLighting(l).contactShadows },
  ),
  ambientOcclusion: oneOf(
    { group: 'light', label: 'Ambient occlusion', help: 'Darkens corners and creases that little light reaches. Fine is softer and more exact, and costs about twice as much.', needs: ['ssao'] },
    AMBIENT_OCCLUSION_KINDS.map((k) => [k, { off: 'Off', ssao: 'Fast', gtao: 'Fine' }[k]] as const),
    {
      fields: ['post.ssao.enabled', 'ambientOcclusion'],
      read: (l, b) => (l.post?.ssao?.enabled === false ? 'off' : (l.ambientOcclusion ?? b.render.ambientOcclusion)),
      write: (l, v) => (v === 'off' ? put(l, 'post.ssao.enabled', false) : put(l, 'ambientOcclusion', v)),
    },
  ),
  indirectLight: toggle(
    { group: 'light', label: 'Bounced light', help: 'Light that bounces off floors and walls, lit again as the sun and the lamps change.', needs: ['webgpu'] },
    {
      fields: ['voxelLight', 'surfaceLightMs'],
      read: (l) => {
        const lit = levelLighting(l);
        return lit.voxelLightVolume.enabled || lit.surfaceLightMs > 0;
      },
      write: (l, v, was) => {
        put(l, 'voxelLight', v === true ? 'volume' : 'off');
        if (v !== true) return put(l, 'surfaceLightMs', 0);
        // On keeps the time the level gives it, and has a tier's that lights live where the level gives none.
        const own = was.surfaceLightMs !== undefined && was.surfaceLightMs > 0 ? was.surfaceLightMs : undefined;
        put(l, 'surfaceLightMs', own ?? (LIGHTING_TIER_SETTINGS[was.lighting ?? DEFAULT_LIGHTING_TIER].surfaceLightMs > 0 ? undefined : DEFAULT_SURFACE_LIGHT_MS));
      },
    },
  ),
  reflections: oneOf(
    { group: 'light', label: 'Reflections', help: 'Water, glass and polished surfaces reflect what stands round them. High is sharper and reaches further.', needs: ['webgpu', 'look'] },
    REFLECTION_QUALITIES.map((k) => [k, { off: 'Off', medium: 'Medium', high: 'High' }[k]] as const),
    { fields: ['reflections'], read: (l) => levelLighting(l).reflections },
  ),
  bloom: effect({ group: 'effects', label: 'Bloom', help: 'Bright lights and sunlit surfaces glow.' }, 'bloom'),
  depthOfField: effect({ group: 'effects', label: 'Depth of field', help: 'Blurs what the camera is not focused on.' }, 'dof'),
  vignette: effect({ group: 'effects', label: 'Vignette', help: 'Darkens the corners of the picture.' }, 'vignette'),
  fog: oneOf(
    { group: 'effects', label: 'Fog quality', help: 'How finely drifting fog and gas are drawn, with sunbeams from Medium up. The distance fog of a scene costs nothing and stays.', needs: ['fog'] },
    TIER_LABELS,
    { fields: ['fog'], read: (l) => l.fog ?? levelLighting(l).tier },
  ),
  water: oneOf(
    { group: 'effects', label: 'Water quality', help: 'Refraction, sunbeams under water and how wide ripples spread. Low draws water without refraction.', needs: ['water'] },
    TIER_LABELS,
    { fields: ['water'], read: (l) => l.water ?? levelLighting(l).tier },
  ),
  drawDistance: amount(
    { group: 'world', label: 'Detail distance', help: 'How far round you the world is drawn in full detail. Further needs more memory and a faster machine.', needs: ['voxels'] },
    [0.5, VOXEL_RING_SCALES.low, 0.85, VOXEL_RING_SCALES.medium, 1.2, VOXEL_RING_SCALES.high, 1.7, 2],
    { min: VOXEL_RING_SCALE_MIN, max: VOXEL_RING_SCALE_MAX },
    { fields: ['voxelRings'], read: (l) => levelVoxels(l).ringScale },
  ),
  distantDetail: amount(
    { group: 'world', label: 'Distant detail', help: 'How finely the land and buildings on the horizon are drawn.', needs: ['voxels'] },
    [
      [FAR_ERROR_PIXELS_BY_TIER.low, 'Low'],
      [FAR_ERROR_PIXELS_BY_TIER.medium, 'Medium'],
      [FAR_ERROR_PIXELS_BY_TIER.high, 'High'],
      [2, 'Highest'],
    ],
    FAR_ERROR_PIXELS_RANGE,
    { fields: ['voxelFarError'], read: (l) => levelVoxels(l).farError },
    (v) => `${String(v)} px`,
  ),
  surfaceTextures: oneOf(
    { group: 'world', label: 'Surface textures', help: "How sharp the world's ground and walls are up close. More needs more graphics memory.", needs: ['voxels'] },
    [
      [128, 'Eighth'],
      [256, 'Quarter'],
      [512, 'Half'],
      [1024, 'Full'],
    ],
    { fields: ['voxelTexelDensity'], read: (l) => levelVoxels(l).texelDensity },
    VOXEL_TEXEL_DENSITIES,
  ),
  surfaceRelief: oneOf(
    { group: 'world', label: 'Surface relief', help: 'Gives bricks, planks and stones near you real depth instead of a painted one. Asks a lot of the graphics card.', needs: ['webgpu', 'voxels'] },
    RELIEF_STEPS.map((n, i) => [n, ['Off', 'Low', 'Medium', 'High'][i] ?? String(n)] as const),
    { fields: ['voxelRelief'], read: (l) => levelVoxels(l).relief },
  ),
  modelDetail: amount(
    { group: 'world', label: 'Model detail', help: 'How far away objects and characters keep their finer shapes.' },
    [0.5, 0.75, 1, 1.5, 2],
    { min: LOD_BIAS_MIN, max: LOD_BIAS_MAX },
    { fields: ['lodBias'], read: (l, b) => l.lodBias ?? b.lodBias },
  ),
  groundCover: amount(
    { group: 'world', label: 'Grass and ground cover', help: 'How much of the grass, flowers and small stones on the ground is drawn.', needs: ['cover'] },
    [[0, 'Off'], 0.25, 0.5, 0.75, 1],
    { min: 0, max: 1 },
    { fields: ['groundCover'], read: (l) => l.groundCover ?? 1 },
  ),
};

const TABLE: Readonly<Record<GraphicsSettingKey, Row>> = Object.freeze(Object.fromEntries(GRAPHICS_SETTING_KEYS.map((key) => [key, Object.freeze({ key, ...ROWS[key] })])) as unknown as Record<GraphicsSettingKey, Row>);

/** Every graphics setting, in the order a menu shows them. */
export const GRAPHICS_SETTINGS: readonly GraphicsSetting[] = Object.freeze(GRAPHICS_SETTING_KEYS.map((k) => TABLE[k]));

/** What the table says of one setting. */
export function graphicsSetting(key: GraphicsSettingKey): GraphicsSetting {
  return TABLE[key];
}

/** A setting's value from a menu, a settings field, a script or a stored record; undefined: not one of its values. */
export function graphicsValueOf(key: GraphicsSettingKey, raw: unknown): GraphicsValue | undefined {
  return TABLE[key].of(raw);
}

/** A value as a settings field's choice or an action's value names it (`graphicsValueOf` reads it back). */
export function graphicsValueName(key: GraphicsSettingKey, value: GraphicsValue): string {
  if (value === null) return key === 'textureMemory' ? 'auto' : 'none';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  return typeof value === 'number' ? String(Math.round(value * 1000) / 1000) : value;
}

/** Whether a setting is a switch (off, on). */
export function isGraphicsSwitch(key: GraphicsSettingKey): boolean {
  return TABLE[key].choices.every((c) => typeof c.value === 'boolean');
}

/** Two values are the same choice (a scale kept with fewer digits is still the preset's). */
export function sameGraphicsValue(a: GraphicsValue, b: GraphicsValue): boolean {
  return a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 0.005 * Math.max(Math.abs(a), Math.abs(b)));
}

/** A value as a player reads it. */
export function graphicsText(key: GraphicsSettingKey, value: GraphicsValue): string {
  const row = TABLE[key];
  return row.choices.find((c) => sameGraphicsValue(c.value, value))?.label ?? row.text(value);
}

/** The choice after a value (`way` 1: dearer; -1: cheaper); past the last one the first again with `wrap`, else the value itself. */
export function graphicsStep(key: GraphicsSettingKey, value: GraphicsValue, way: 1 | -1, wrap = false): GraphicsValue {
  const { choices } = TABLE[key];
  const at = choices.findIndex((c) => sameGraphicsValue(c.value, value));
  let next: number;
  if (at >= 0) next = at + way;
  else {
    // A value between two choices goes to the one beside it (the choices run up or down in numbers).
    const numbers = choices.map((c) => c.value).filter((v): v is number => typeof v === 'number');
    const up = numbers.length > 1 && numbers[0]! > numbers[numbers.length - 1]! ? -1 : 1;
    const above = typeof value === 'number' ? choices.findIndex((c) => typeof c.value === 'number' && c.value * up > value * up) : 0;
    const dearer = above < 0 ? choices.length : above;
    next = way === 1 ? dearer : dearer - 1;
  }
  if (next < 0 || next >= choices.length) {
    if (!wrap) return value;
    next = next < 0 ? choices.length - 1 : 0;
  }
  return choices[next]!.value;
}

/** A setting's value at a quality level (`base`: the project's settings where the level leaves it out). */
export function graphicsValue(key: GraphicsSettingKey, level: QualityLevelConfig, base: GraphicsBase): GraphicsValue {
  return TABLE[key].read(level, base);
}

/** The level sets it itself (false: its lighting tier, the project or the scene does). */
export function levelSetsGraphics(key: GraphicsSettingKey, level: QualityLevelConfig): boolean {
  return TABLE[key].fields.some((f) => fieldAt(level as unknown as Fields, f) !== undefined);
}

/** `level` with a setting of its own (undefined: without one, so that its tier, the project or the scene sets it). */
export function withLevelGraphics(key: GraphicsSettingKey, level: QualityLevelConfig, value: GraphicsValue | undefined): QualityLevelConfig {
  const row = TABLE[key];
  let out = level as unknown as Fields;
  for (const f of row.fields) out = withField(out, f, undefined);
  out = { ...out };
  if (value !== undefined) row.write(out, value, level);
  return out as unknown as QualityLevelConfig;
}

/**
 * The level's fields these settings hold whole. What else a level has is no player's choice (its tier, its budgets,
 * how strong an effect is), nor are its canvas samples and the time its lights may take, which a setting only turns off.
 */
export const GRAPHICS_LEVEL_FIELDS: readonly string[] = Object.freeze(GRAPHICS_SETTING_KEYS.flatMap((k) => TABLE[k].fields).filter((f) => !f.includes('.') && f !== 'msaa' && f !== 'surfaceLightMs'));

/**
 * The level with its render scale and dynamic resolution its own: the engine's are defaults under the project's as long
 * as a level has both under the engine's id (`levelScalingIsEngineDefault`), so what the project sets is left to it.
 */
export function levelWithOwnScaling(level: QualityLevelConfig, base: GraphicsBase): QualityLevelConfig {
  if (!levelScalingIsEngineDefault(level)) return level;
  let out = level;
  for (const key of ['renderScale', 'dynamicResolution'] as const) if (base.render[key] !== undefined) out = withLevelGraphics(key, out, undefined);
  return out;
}

/** A project's level with one of the settings edited, and every other one of it as it was. */
export function editLevelGraphics(key: GraphicsSettingKey, level: QualityLevelConfig, value: GraphicsValue | undefined, base: GraphicsBase): QualityLevelConfig {
  return withLevelGraphics(key, key === 'renderScale' || key === 'dynamicResolution' ? levelWithOwnScaling(level, base) : level, value);
}

/**
 * The settings of a player's that are not the level's: the page's render control lays them over the level and the
 * project (a scale is followed as it is), and the frame pacing and the texture budgets take theirs.
 */
const BESIDE_LEVEL: ReadonlySet<GraphicsSettingKey> = new Set(['renderScale', 'dynamicResolution', 'sharpPixels', 'textureMemory']);

/**
 * The level a player's choices make of the one they picked: the level itself where they chose nothing it holds. The
 * render scale, dynamic resolution, sharp pixels and the texture memory are not in it ({@link playerRenderSettings};
 * the page's texture budgets), and a frame-rate limit of the player's own takes the level's away (the pacing holds it).
 */
export function drawnQualityLevel(level: QualityLevelConfig, choices: GraphicsChoices): DrawnQualityLevel {
  let out: QualityLevelConfig = level;
  let player: DrawnQualityLevel['player'];
  for (const key of GRAPHICS_SETTING_KEYS) {
    const v = choices[key];
    if (v === undefined || BESIDE_LEVEL.has(key)) continue;
    if (key === 'frameRateCap') out = withLevelGraphics(key, out, undefined);
    else if (key === 'drawDistance') player = { ...player, distance: Number(v) / levelVoxels(level).ringScale };
    else {
      out = withLevelGraphics(key, out, v);
      if (key === 'antialias') player = { ...player, antialias: true };
    }
  }
  return player === undefined ? out : { ...out, player };
}

/** The part of a player's choices the render control holds. */
export function playerRenderSettings(choices: GraphicsChoices): { readonly renderScale?: number; readonly dynamicResolution?: boolean; readonly sharpPixels?: boolean } {
  return {
    ...(typeof choices.renderScale === 'number' ? { renderScale: choices.renderScale } : {}),
    ...(typeof choices.dynamicResolution === 'boolean' ? { dynamicResolution: choices.dynamicResolution } : {}),
    ...(typeof choices.sharpPixels === 'boolean' ? { sharpPixels: choices.sharpPixels } : {}),
  };
}

/** A record of choices as stored or sent, with what is no setting or no value of one left out. */
export function graphicsChoicesOf(v: unknown): GraphicsChoices {
  const out: Partial<Record<GraphicsSettingKey, GraphicsValue>> = {};
  if (typeof v !== 'object' || v === null) return out;
  for (const key of GRAPHICS_SETTING_KEYS) {
    const raw = (v as Fields)[key];
    const value = raw === undefined ? undefined : graphicsValueOf(key, raw);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** A setting's value at a level with a player's own choice over it. */
export function chosenGraphicsValue(key: GraphicsSettingKey, level: QualityLevelConfig, base: GraphicsBase, choices: GraphicsChoices): GraphicsValue {
  const own = choices[key];
  return own === undefined ? graphicsValue(key, level, base) : own;
}
