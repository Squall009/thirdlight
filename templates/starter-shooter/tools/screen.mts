/**
 * What the screen shows over the game: the reticle that opens as the aim
 * does, the mark of a hit, the weapon's rounds, health, what to do next,
 * and the result at the end. The scripts give the values by name. (What the
 * guards call to each other is on a screen of their pack.) And the pause,
 * with what the player sets to their liking: the engine keeps it.
 */
import type { Command } from './commands.mts';

type Widget = Record<string, unknown>;
const bind = (path: string): { bind: string } => ({ bind: path });

const [LIGHT, DIM, WARM] = ['#f4f1ea', '#c9c8c2', '#ffa24d'];
/** Legible over bright gravel and dark corners alike. */
const text = (value: string | { bind: string }, css: Widget, more: Widget = {}): Widget => ({ type: 'text', text: typeof value === 'string' ? value : '', ...(typeof value === 'string' ? {} : { content: value }), css: { color: LIGHT, font: 'sans', textShadow: '#000000c0', ...css }, ...more });
const CORNER = { css: { background: '#10131694', radius: 4, padding: [9, 14, 10, 14] } };

/** A tick of the reticle: a short bar with a dark rim, `gap` pixels off the middle. */
const tick = (pivot: readonly [number, number], offset: readonly [unknown, unknown], size: readonly [number, number]): Widget => ({ type: 'panel', anchor: [0.5, 0.5], pivot, offset, size, css: { background: '#ffffff', borderWidth: 1, borderColor: '#000000b0' } });
const MARK = 13;
/** Four strokes towards the middle. */
const mark = (color: string, shown: string): Widget => ({
  type: 'panel', anchor: [0.5, 0.5], pivot: [0.5, 0.5], size: [2 * MARK, 2 * MARK], rotation: 45, opacity: bind(shown),
  children: [[0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]].map(([x, y]) => ({ type: 'panel', anchor: [x, y], size: x === 0.5 ? [2.5, 8] : [8, 2.5], css: { background: color } })),
});

const HUD = {
  uiDocumentId: 'hud', name: 'In the game', layer: 0, scale: { reference: [1280, 720], mode: 'expand' },
  root: {
    type: 'panel', stretch: 'both',
    children: [
      { type: 'image', stretch: 'both', image: 'guard-hurt-edges', fit: 'stretch', opacity: bind('player.hurt') },
      {
        type: 'panel', anchor: [0.5, 0.5], pivot: [0.5, 0.5], size: [1, 1], opacity: bind('aim.shown'),
        children: [
          tick([0.5, 1], [0, bind('aim.less')], [5, 13]), tick([0.5, 0], [0, bind('aim.gap')], [5, 13]), tick([1, 0.5], [bind('aim.less'), 0], [13, 5]), tick([0, 0.5], [bind('aim.gap'), 0], [13, 5]),
        ],
      },
      { type: 'panel', anchor: [0.5, 0.5], pivot: [0.5, 0.5], size: [6, 6], visible: bind('aim.dot'), css: { background: '#ffffff', radius: 3, borderWidth: 1, borderColor: '#000000b0' } },
      mark('#ffffff', 'aim.mark'), mark('#ff5a36', 'aim.down'),
      {
        type: 'stack', anchor: [0.5, 0.5], pivot: [0.5, 0], offset: [0, 62], visible: bind('cover.hint'), css: { ...CORNER.css, padding: [5, 11, 6, 11] },
        children: [text(bind('cover.hint'), { fontSize: 16, bold: true, color: WARM }, { wrap: false })],
      },
      text(bind('weapon.hint'), { fontSize: 15, align: 'center' }, { anchor: [0.5, 0.5], pivot: [0.5, 0], offset: [0, 104] }),
      text(bind('course.note'), { fontSize: 17, bold: true, align: 'center' }, { anchor: [0.5, 0.18], pivot: [0.5, 0.5] }),
      // What to do here, the time and what is left to put down.
      {
        type: 'stack', anchor: [0, 0], offset: [22, 20], size: [350, null], gap: 5, visible: bind('course.title'), ...CORNER,
        children: [text('{course.title}', { fontSize: 17, bold: true, color: WARM }), text(bind('course.text'), { fontSize: 14, lineHeight: 1.35 }), text(bind('course.skip'), { fontSize: 12, color: DIM }, { visible: bind('course.skip') })],
      },
      {
        type: 'stack', anchor: [1, 0], offset: [-22, 20], gap: 2, align: 'end', ...CORNER,
        children: [text('{course.time}', { fontSize: 22, bold: true, font: 'mono' }), text('{course.left}', { fontSize: 14, color: DIM })],
      },
      {
        type: 'stack', anchor: [0, 1], offset: [22, -20], gap: 7, ...CORNER,
        children: [text('{player.stance}', { fontSize: 14, color: DIM }), { type: 'bar', size: [190, 7], value: bind('player.health'), fillColor: '#e9e6de', css: { background: '#ffffff30', radius: 2 } }],
      },
      {
        type: 'stack', anchor: [1, 1], offset: [-22, -20], gap: 0, align: 'end', ...CORNER,
        children: [
          text('{weapon.title}', { fontSize: 14, color: DIM }),
          { type: 'stack', direction: 'row', gap: 7, align: 'end', children: [text('{weapon.rounds}', { fontSize: 34, bold: true, lineHeight: 1 }, { visible: bind('!weapon.low') }), text('{weapon.rounds}', { fontSize: 34, bold: true, lineHeight: 1, color: WARM }, { visible: bind('weapon.low') }), text('{weapon.spare}', { fontSize: 18, color: DIM }, { wrap: false })] },
        ],
      },
      { type: 'panel', stretch: 'both', opacity: bind('player.dark'), css: { background: '#050607' } },
    ],
  },
};

const row = (name: string, path: string): Widget => ({ type: 'stack', direction: 'row', justify: 'between', stretch: 'x', children: [text(name, { fontSize: 17, color: DIM }), text(`{${path}}`, { fontSize: 17, bold: true })] });
const RESULT = {
  uiDocumentId: 'result', name: 'The result', layer: 10, scale: { reference: [1280, 720], mode: 'expand' }, showTween: 'in',
  tweens: { in: { kind: 'fade', duration: 0.35, from: 0, to: 1 } },
  root: {
    type: 'panel', stretch: 'both',
    children: [{
      type: 'stack', anchor: [0.5, 0.42], pivot: [0.5, 0.5], size: [330, null], gap: 9, css: { background: '#101316f0', radius: 6, padding: [22, 28, 22, 28] },
      children: [
        text('Course done', { fontSize: 26, bold: true, color: WARM }), row('Time', 'result.time'), row('Rounds fired', 'result.fired'), row('That hit', 'result.hits'),
        text(bind('result.again'), { fontSize: 15 }),
      ],
    }],
  },
};

const LIT = { background: '#ffffff2e', borderColor: LIGHT };
const press = (id: string, label: string, action: Widget, more: Widget = {}): Widget => ({
  id, type: 'button', text: label, onClick: { do: 'engine', ...action },
  css: { background: '#ffffff14', color: LIGHT, fontSize: 17, align: 'center', padding: [8, 12, 9, 12], radius: 4, borderWidth: 2, borderColor: '#ffffff00', hover: LIT, focus: LIT }, ...more,
});
/** Something of the engine's from 0 to 1 that the player turns down and up (`at`: where the shell has it). */
const turned = (name: string, setting: string, at: string, more: Widget = {}): Widget => ({
  type: 'stack', direction: 'row', gap: 10, align: 'center', stretch: 'x', ...more,
  children: [
    text(name, { fontSize: 16, color: DIM }, { size: [170, null] }),
    press(`${setting}-less`, '−', { action: 'setSetting', setting, step: -1 }, { size: [42, null] }),
    { type: 'bar', grow: 1, size: [60, 7], value: bind(`$flow.shell.${at}`), fillColor: WARM, css: { background: '#ffffff30', radius: 2 } },
    press(`${setting}-more`, '+', { action: 'setSetting', setting, step: 1 }, { size: [42, null] }),
  ],
});
const PAUSE = {
  uiDocumentId: 'pause', name: 'The pause', layer: 20, modal: true, initialFocus: 'resume', onCancel: { do: 'engine', action: 'resume' }, scale: { reference: [1280, 720], mode: 'expand' },
  root: {
    type: 'panel', stretch: 'both', css: { background: '#05060799' },
    children: [{
      type: 'stack', anchor: [0.5, 0.45], pivot: [0.5, 0.5], size: [430, null], gap: 11, align: 'stretch', css: { background: '#101316f0', radius: 6, padding: [22, 28, 24, 28] },
      children: [
        text('Paused', { fontSize: 26, bold: true, color: WARM }), press('resume', 'Go on', { action: 'resume' }),
        // The engine's own graphics menu.
        press('graphics', 'Graphics', { action: 'graphics' }), turned('Sound', 'master', 'volumes.master'),
        // What the gamepad in hand can do. A browser gives a page the triggers and the touchpad once the player says so.
        turned('Gamepad: rumble', 'rumble', 'rumble', { visible: bind('$flow.input.rumble') }), turned('Gamepad: triggers', 'triggerEffects', 'triggerEffects', { visible: bind('$flow.input.triggers') }),
        press('connect', "Use the gamepad's triggers and touchpad", { action: 'connectPad' }, { visible: bind('$flow.input.connectable') }),
        text('Pick the gamepad in the browser\'s list. If none shows up, click here once or press a key.', { fontSize: 14, lineHeight: 1.35, color: DIM }, { visible: bind('$flow.input.connecting') }),
        text('The browser could not open it. Close what else uses the gamepad, plug it in again and try once more.', { fontSize: 14, lineHeight: 1.35, color: DIM }, { visible: bind('$flow.input.connectFailed') }),
      ],
    }],
  },
};

/** The engine's graphics menu in the pause's colours: a style named as one of its parts takes that part's place. */
const MENUS = {
  uiThemeId: 'menus', name: 'Menus',
  styles: {
    graphicsPanel: { background: '#101316f0', color: LIGHT, radius: 6, padding: [18, 20, 18, 20] },
    graphicsTitle: { fontSize: 26, bold: true, color: WARM },
    graphicsButton: { background: '#ffffff14', color: LIGHT, fontSize: 16, align: 'center', radius: 4, borderWidth: 2, borderColor: '#ffffff00', hover: LIT, focus: LIT, disabled: { opacity: 0.45 } },
    graphicsPicked: { background: '#ffa24d2e', radius: 4, borderWidth: 2, borderColor: WARM },
    graphicsMark: { background: WARM, radius: 2 },
    graphicsRow: { background: '#ffffff0d', color: LIGHT, padding: [0, 40, 0, 12], radius: 4, borderWidth: 2, borderColor: '#ffffff00', hover: { background: '#ffffff1f' }, focus: { background: '#ffffff1f', borderColor: LIGHT } },
    graphicsChanged: { fontSize: 16, lineHeight: 1.25, align: 'center', color: WARM },
  },
};

export const SCREEN: readonly Command[] = [
  { op: 'setUiTheme', args: { theme: MENUS } },
  ...[HUD, RESULT, PAUSE].map((document): Command => ({ op: 'setUiDocument', args: { document } })),
  { op: 'setShell', args: { shell: { hud: ['hud'], screens: { pause: 'pause' } } } },
];
