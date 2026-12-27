/**
 * What the screen shows: what the guards call to each other, and with the
 * gun for the player its rounds, their health and red edges when they are
 * hit. The scripts give the values by name. A game that shows these its own
 * way leaves the documents out.
 */
import type { Command } from '../../../templates/starter-motion/tools/pieces.mts';

type Widget = Record<string, unknown>;
const bind = (path: string): { bind: string } => ({ bind: path });

const [LIGHT, DIM, WARM] = ['#f4f1ea', '#c9c8c2', '#ffa24d'];
const PLATE = { background: '#10131694', radius: 4, padding: [9, 14, 10, 14] };
/** Legible over bright ground and dark corners alike. */
const text = (words: string, css: Widget, more: Widget = {}): Widget => ({ type: 'text', text: words, wrap: false, css: { color: LIGHT, font: 'sans', textShadow: '#000000c0', ...css }, ...more });
const document = (uiDocumentId: string, name: string, layer: number, children: readonly Widget[]): Command => ({
  op: 'setUiDocument', args: { document: { uiDocumentId, name, layer, scale: { reference: [1280, 720], mode: 'expand' }, root: { type: 'panel', stretch: 'both', children } } },
});

export const SCREENS: readonly Command[] = [
  document('guards', 'What guards call out', 1, [
    { type: 'stack', anchor: [0.5, 1], pivot: [0.5, 1], offset: [0, -92], visible: bind('guards.word'), css: { ...PLATE, padding: [5, 12, 6, 12] }, children: [text('{guards.who}: {guards.word}', { fontSize: 16 })] },
  ]),
  document('guard-gun', 'The player and their gun', 0, [
    { type: 'image', stretch: 'both', image: 'guard-hurt-edges', fit: 'stretch', opacity: bind('gun.hurt') },
    { type: 'panel', anchor: [0.5, 0.5], pivot: [0.5, 0.5], size: [6, 6], visible: bind('gun.dot'), css: { background: '#ffffff', radius: 3, borderWidth: 1, borderColor: '#000000b0' } },
    { type: 'stack', anchor: [0, 1], offset: [22, -20], gap: 7, css: PLATE, children: [text('Health', { fontSize: 14, color: DIM }), { type: 'bar', size: [190, 7], value: bind('gun.health'), fillColor: '#e9e6de', css: { background: '#ffffff30', radius: 2 } }] },
    {
      type: 'stack', anchor: [1, 1], offset: [-22, -20], gap: 2, align: 'end', css: PLATE,
      children: [text('{gun.hint}', { fontSize: 14, color: WARM }, { visible: bind('gun.hint') }), text('{gun.rounds}', { fontSize: 34, bold: true, lineHeight: 1 })],
    },
    { type: 'panel', stretch: 'both', opacity: bind('gun.dark'), css: { background: '#050607' } },
  ]),
];
