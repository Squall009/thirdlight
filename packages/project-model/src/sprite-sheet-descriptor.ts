/**
 * The descriptor of the project's sprite sheets (its own file, beside the
 * format in `sprite-sheet.ts`): what the reference, MCP and the editor say
 * about each field.
 *
 * Pure data.
 */
import { MAX_TEXTURE_EDGE } from './content-limits';
import { asset, bool, ID, int, json, list, NAME, num, obj, str, vec2 } from './descriptor-builders';
import type { ContentBlockDescriptor } from './descriptor-types';
import { SPRITE_DIRECTION_SETS, SPRITE_LIMITS, SPRITE_SHEET_FORMAT } from './sprite-sheet';

const P = SPRITE_LIMITS.pixelsPerMetre;
const S = SPRITE_LIMITS.stepMs;
const TEXTURE = ['texture'] as const;

export const spriteSheets: ContentBlockDescriptor = {
  key: 'spriteSheets',
  label: 'Sprite sheets',
  tooltip: 'Flat figures\' pictures: images cut into frames, and animations made of the frames (steps with their own times and events, one to eight directions). A sheet names texture assets; an object shows it with its sprite component. Sheets no object uses and no address or label names are not shipped.',
  required: false,
  value: list('spriteSheets', 'Sprite sheets', 'The project\'s sprite sheets (each its own file, <name>.spritesheet.json).', obj('*', 'Sprite sheet', 'A sprite sheet.', [
    int('spriteSheetFormat', 'Format', `The sheet record's format (${SPRITE_SHEET_FORMAT}); a newer one is refused.`, { required: true, min: SPRITE_SHEET_FORMAT, max: SPRITE_SHEET_FORMAT, default: SPRITE_SHEET_FORMAT, readOnly: true }),
    str('sheetId', 'Id', 'The stable sheet id.', { ...ID, required: true }),
    str('name', 'Name', 'Shown in the project window.', { ...NAME, required: true }),
    num('pixelsPerMetre', 'Pixels per metre', 'How many of the pages\' pixels make a metre in the world: a figure 48 pixels tall is 1.5 m at 32.', { required: true, min: P.min, max: P.max, step: 1, default: 32 }),
    vec2('pivot', 'Pivot', 'The point the figure stands on (its feet), in pixels from the middle of the untrimmed frame\'s bottom edge: x to the right, y up (absent: that middle).', { min: -SPRITE_LIMITS.fullMax, max: SPRITE_LIMITS.fullMax, step: 0.5, unit: 'px' }),
    asset('palette', 'Palette', 'An indexed sheet\'s colours: a page pixel\'s red value (0-255) names the column of this texture, the sprite names the row. So variants of a figure share one sheet (absent: the pages hold their own colours).', TEXTURE),
    list('pages', 'Pages', 'The images the frames are cut from; a frame names its page by its place in this list.', obj('*', 'Page', 'One image and its maps.', [
      asset('color', 'Image', 'The colour texture; its alpha cuts the figure out. Import it without compression: compressed pixels lose their exact colours.', TEXTURE, { required: true }),
      vec2('size', 'Size', 'The image\'s width and height as the frames were cut. The commands fill it in from the image when it is left out.', { labels: ['w', 'h'], required: true, min: 1, max: MAX_TEXTURE_EDGE, step: 1, unit: 'px' }),
      asset('normal', 'Normal map', 'A normal map of the same size and layout.', TEXTURE),
      asset('packed', 'Packed map', 'Occlusion in red, roughness in green, metalness in blue; the same size and layout.', TEXTURE),
      asset('emissive', 'Emissive map', 'What glows by itself; the same size and layout.', TEXTURE),
    ]), { required: true, default: [] }),
    json('frames', 'Frames', `Rows, whole pixels from the page's top left corner: [id, page, x, y, w, h]; for a trimmed frame then trimX, trimY, fullW, fullH (where the rectangle stands in the frame as drawn, and that frame's size, at most ${SPRITE_LIMITS.fullMax}); for a frame with a pivot of its own then pivotX, pivotY. A rectangle outside its page is refused.`, { required: true, shape: 'SpriteFrameRow[]' }),
    list('animations', 'Animations', 'What a sprite plays, by name.', obj('*', 'Animation', 'One animation.', [
      str('name', 'Name', 'What scripts and animator states call it.', { ...NAME, required: true }),
      bool('loop', 'Loop', 'Starts again at its end (absent: it stops on its last picture).', { default: false, omitDefault: true }),
      bool('pingPong', 'Ping-pong', 'Plays its steps back before it ends or starts again.', { default: false, omitDefault: true }),
      json('steps', 'Steps', `Rows [milliseconds, ...events] in order: how long each picture stays (whole, ${S.min}-${S.max}) and the events it sends as it starts.`, { required: true, shape: 'SpriteStepRow[]' }),
      json('directions', 'Directions', `The frame of every step for each direction, by the side of the figure the player sees: {${SPRITE_DIRECTION_SETS.map((s) => s.join(', ')).join('} or {')}}. A direction is a list of frame ids, one a step, or {mirror: another direction}, that one flipped. All directions share the steps' times and events.`, { required: true, shape: 'Partial<Record<SpriteDirection, SpriteDirectionFrames>>' }),
    ]), { required: true, default: [] }),
  ]), { default: [] }),
  ops: ['setSpriteSheet', 'editSpriteSheet', 'deleteSpriteSheet'],
};
