/**
 * How the players of one machine share its screen (`content.players.screen`;
 * absent: one picture for all of them).
 *
 * - `mode`: `shared` (absent): one picture for everybody, which follows the
 *   first player; `split`: a picture for each player, through their own
 *   camera, each in their part of the screen.
 * - `two`, `three`, `four`: how the screen is parted for that many players.
 *   What the game shows to each player on their own (their HUD) is drawn in
 *   their part, whatever the mode.
 * - `line`, `lineColor`: the line between the pictures (px, `#rrggbb`).
 *
 * The players take the parts in the order of their numbers. One player alone
 * has the whole screen.
 *
 * Pure: no I/O.
 */
import type { ModelErrorV2 } from './errors';
import { fieldType, fieldValue, isPlainObject, pointerSegment, unexpectedField } from './validate';

export const PLAYER_SCREEN_MODES = ['shared', 'split'] as const;
export type PlayerScreenMode = (typeof PLAYER_SCREEN_MODES)[number];
/** Two players' parts. */
export const TWO_PLAYER_LAYOUTS = ['sideBySide', 'stacked'] as const;
/** Three players' parts: the first player's over the whole width with the others' under it, a quarter each (one stays empty), all in a row or in a column. */
export const THREE_PLAYER_LAYOUTS = ['firstWide', 'quarters', 'sideBySide', 'stacked'] as const;
export const FOUR_PLAYER_LAYOUTS = ['quarters', 'sideBySide', 'stacked'] as const;
export type PlayerScreenLayout = (typeof THREE_PLAYER_LAYOUTS)[number];
/** Engine limit: the line between two pictures (px); past it the line would take a visible part of a quarter. */
export const SCREEN_LINE_MAX_PX = 64;

export interface PlayerScreen {
  mode?: PlayerScreenMode;
  two?: (typeof TWO_PLAYER_LAYOUTS)[number];
  three?: (typeof THREE_PLAYER_LAYOUTS)[number];
  four?: (typeof FOUR_PLAYER_LAYOUTS)[number];
  line?: number;
  lineColor?: string;
}

/** The screen block with every absent field at its default. */
export type ResolvedPlayerScreen = Readonly<Required<PlayerScreen>>;

export const PLAYER_SCREEN_DEFAULTS: ResolvedPlayerScreen = Object.freeze({
  mode: 'shared',
  two: 'sideBySide',
  three: 'firstWide',
  four: 'quarters',
  line: 4,
  lineColor: '#000000',
});

export const PLAYER_SCREEN_FIELDS = ['mode', 'two', 'three', 'four', 'line', 'lineColor'] as const;

const COLOR_RE = /^#[0-9a-f]{6}$/;
const CHOICES: Readonly<Record<string, { readonly of: readonly string[]; readonly what: string }>> = {
  mode: { of: PLAYER_SCREEN_MODES, what: 'one picture for the players of a machine, or one each' },
  two: { of: TWO_PLAYER_LAYOUTS, what: 'how two players share the screen' },
  three: { of: THREE_PLAYER_LAYOUTS, what: 'how three players share the screen' },
  four: { of: FOUR_PLAYER_LAYOUTS, what: 'how four players share the screen' },
};

export function validatePlayerScreen(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) {
    errors.push(fieldType(path, v, `object { ${PLAYER_SCREEN_FIELDS.join(', ')} }`));
    return;
  }
  for (const k of Object.keys(v)) if (!(PLAYER_SCREEN_FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, PLAYER_SCREEN_FIELDS.join(', ')));
  for (const [k, c] of Object.entries(CHOICES)) if (v[k] !== undefined && !(c.of as readonly unknown[]).includes(v[k])) errors.push(fieldValue(`${path}/${k}`, v[k], c.of.join(' | '), c.what));
  const { line, lineColor } = v;
  if (line !== undefined && !(typeof line === 'number' && Number.isInteger(line) && line >= 0 && line <= SCREEN_LINE_MAX_PX)) errors.push(fieldValue(`${path}/line`, line, `an integer 0-${SCREEN_LINE_MAX_PX}`, 'the width of the line between the pictures (px)'));
  if (lineColor !== undefined && !(typeof lineColor === 'string' && COLOR_RE.test(lineColor))) errors.push(fieldValue(`${path}/lineColor`, lineColor, 'a #rrggbb color (lowercase)', 'the color of the line between the pictures'));
}

/** The canonical block, rebuilt field by field. */
export function canonicalPlayerScreen(s: PlayerScreen): PlayerScreen {
  const out: Record<string, unknown> = {};
  for (const k of PLAYER_SCREEN_FIELDS) if (s[k] !== undefined) out[k] = s[k];
  return out as PlayerScreen;
}

export function resolvePlayerScreen(s: PlayerScreen | undefined): ResolvedPlayerScreen {
  return s === undefined ? PLAYER_SCREEN_DEFAULTS : Object.freeze({ ...PLAYER_SCREEN_DEFAULTS, ...canonicalPlayerScreen(s) });
}

/** One player's part of the screen, in shares of it (0,0 top left). */
export interface ScreenPart {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const part = (x: number, y: number, width: number, height: number): ScreenPart => Object.freeze({ x, y, width, height });
const WHOLE: readonly ScreenPart[] = Object.freeze([part(0, 0, 1, 1)]);
const FIRST_WIDE: readonly ScreenPart[] = Object.freeze([part(0, 0, 1, 0.5), part(0, 0.5, 0.5, 0.5), part(0.5, 0.5, 0.5, 0.5)]);

/** The parts of the screen for `count` players (at least one), in the order of their numbers. */
export function screenPartsOf(screen: Pick<ResolvedPlayerScreen, 'two' | 'three' | 'four'>, count: number): readonly ScreenPart[] {
  if (!(count > 1)) return WHOLE;
  const layout: PlayerScreenLayout = count === 2 ? screen.two : count === 3 ? screen.three : screen.four;
  if (layout === 'firstWide') return FIRST_WIDE;
  return Object.freeze(
    Array.from({ length: count }, (_, i) =>
      layout === 'sideBySide' ? part(i / count, 0, 1 / count, 1) : layout === 'stacked' ? part(0, i / count, 1, 1 / count) : part((i % 2) / 2, Math.floor(i / 2) / 2, 0.5, 0.5),
    ),
  );
}

/** A part in whole pixels of a screen of this size, with half the line taken off on each side another part may lie. */
export function screenPartPx(p: ScreenPart, width: number, height: number, line: number): { readonly left: number; readonly top: number; readonly width: number; readonly height: number } {
  // The far edge of a line of an odd width gets its middle pixel, so two neighbours leave exactly the line.
  const from = (at: number, size: number): number => (at <= 0 ? 0 : Math.round(at * size) + Math.ceil(line / 2));
  const to = (at: number, size: number): number => (at >= 1 ? size : Math.round(at * size) - Math.floor(line / 2));
  const [left, top] = [from(p.x, width), from(p.y, height)];
  return { left, top, width: Math.max(1, to(p.x + p.width, width) - left), height: Math.max(1, to(p.y + p.height, height) - top) };
}
