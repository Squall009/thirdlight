/**
 * The descriptor of the `sprite` component (its own file, beside the format
 * in `sprite.ts`). The registry (`descriptors.ts`) lists it with every other
 * component.
 *
 * Pure data.
 */
import { bool, color, enm, int, lightLayerMask, num, obj, ref, str } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { SPRITE_COMPONENT_LIMITS, SPRITE_DEFAULTS, SPRITE_FACINGS, SPRITE_TURNS } from './sprite';
import { SPRITE_DIRECTIONS } from './sprite-sheet';

const D = SPRITE_DEFAULTS;
const L = SPRITE_COMPONENT_LIMITS;

export const sprite: ComponentDescriptor = {
  name: 'sprite',
  label: 'Sprite',
  tooltip: 'Shows a flat figure from a sprite sheet, standing in the 3D world on this object\'s place, and plays its animations. Scripts drive it with ctx.sprite.',
  category: 'Rendering',
  value: obj('sprite', 'Sprite', 'The sheet, what it shows and how it stands.', [
    ref('sheet', 'Sprite sheet', 'The sheet its pictures come from.', 'spritesheet', { required: true }),
    str('animation', 'Animation', "The animation that plays from the start (empty: the sheet's first by name). With an animator on the object, its states say what plays.", { minLength: 1, maxLength: 128, format: 'spriteAnimation' }),
    str('frame', 'Frame', 'One frame of the sheet, shown instead of an animation: a prop cut out of the sheet.', { minLength: 1, maxLength: 128, format: 'spriteFrame' }),
    num('speed', 'Speed', 'How fast the animation plays: 1 as the sheet has it, 0 holds the picture. An animator\'s speeds are multiplied by it.', { min: L.speed.min, max: L.speed.max, step: 0.1, unit: '×', default: D.speed }),
    bool('randomStart', 'Random start', "Start anywhere in the animation, by the project's random seed and this object's id: a crowd does not move in step, and a replay starts it alike.", { default: false, omitDefault: true }),
    enm('direction', 'Direction', 'Where the figure faces: as the object is turned, the way it last moved, or one side every view sees. The sheet\'s direction nearest to it is shown.', [...SPRITE_TURNS, ...SPRITE_DIRECTIONS], {
      default: D.direction,
      labels: { object: 'As the object is turned', movement: 'The way it moves', front: 'Always the front', 'front-right': 'Always front right', right: 'Always right', 'back-right': 'Always back right', back: 'Always the back', 'back-left': 'Always back left', left: 'Always left', 'front-left': 'Always front left' },
    }),
    enm('facing', 'Stands', 'Upright: turned to the view about the vertical. Parallel to the screen: tilted with it too (steep and top-down views). Fixed: as the object is turned, like a painted board.', SPRITE_FACINGS, {
      default: D.facing,
      labels: { upright: 'Upright', camera: 'Parallel to the screen', fixed: 'Fixed' },
    }),
    color('tint', 'Tint', 'Multiplies the picture\'s colours.', { default: D.tint, group: 'Look' }),
    int('paletteRow', 'Palette row', "The row of the sheet's palette it is coloured by, from 0 (sheets with a palette).", { min: L.paletteRow.min, max: L.paletteRow.max, default: D.paletteRow, group: 'Look' }),
    color('flash', 'Flash colour', 'The colour the whole figure turns to, by the flash amount (a hit, a pickup).', { default: D.flash, group: 'Look' }),
    num('flashAmount', 'Flash amount', '0: the picture\'s own colours, 1: the flash colour alone.', { min: L.flashAmount.min, max: L.flashAmount.max, step: 0.05, default: D.flashAmount, group: 'Look' }),
    num('cutoff', 'Cut-off', 'Nothing is drawn where the picture\'s alpha is below it.', { min: L.cutoff.min, max: L.cutoff.max, step: 0.05, default: D.cutoff, group: 'Look' }),
    num('lightWrap', 'Light wrap', 'How far light reaches round the figure: 0 lights it as a flat board, 1 from every side alike.', { min: L.lightWrap.min, max: L.lightWrap.max, step: 0.05, default: D.lightWrap, group: 'Look' }),
    bool('inFocus', 'Always in focus', "Stays sharp whatever its distance, where the look's depth of field blurs the world around it.", { default: D.inFocus, group: 'Look' }),
    bool('castShadow', 'Casts shadows', 'Casts the outline of the picture it shows.', { default: true, omitDefault: true, group: 'Light' }),
    bool('receiveShadow', 'Receives shadows', 'Shows the realtime shadows falling on it.', { default: true, omitDefault: true, group: 'Light' }),
    lightLayerMask('lightLayers', 'Light layers', 'The light layers it is in: only lights whose light mask shares one of them light it, and it casts shadows only for lights whose shadow caster mask shares one.', 1, { group: 'Light' }),
  ]),
  add: { kind: 'pick', value: {}, pick: ['sheet'] },
  handles: [],
  icon: 'sprite',
  excludes: [
    { component: 'model', reason: 'an object shows a model, a box or a sprite' },
    { component: 'box', reason: 'an object shows a model, a box or a sprite' },
    { component: 'instances', reason: 'an instance set places its own model many times' },
  ],
  prefab: true,
  rules: ['The object\'s place is the point the figure stands on, its scale makes the picture larger.', 'Shows an animation or one frame, never both.'],
};
