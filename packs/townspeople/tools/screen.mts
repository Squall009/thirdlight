/** What a town shows on the screen: the hour, what people say over their heads, the dark while time jumps, and whom their recorded steps are from. */
import { credits, type Command } from '../../../templates/starter-motion/tools/pieces.mts';

/** As many as the script Day gives something to say at once. */
const BUBBLES = [1, 2, 3, 4];

export const SCREEN: Command = {
  op: 'setUiDocument',
  args: {
    document: {
      uiDocumentId: 'town',
      name: 'Town',
      root: {
        type: 'panel',
        stretch: 'both',
        children: [
          ...BUBBLES.map((n) => ({
            type: 'text', text: `{town.says${n}.words}`, wrap: false, visible: { bind: `town.says${n}.shown` },
            // Its lower edge stands over their head.
            pivot: [0.5, 1], worldAnchor: { entity: { bind: `town.says${n}.who` }, offset: [0, 1.12, 0] },
            css: { fontSize: 15, color: '#20262e', background: '#fffffff0', padding: [5, 11, 6, 11], radius: 11 },
          })),
          { type: 'text', text: '{town.clock}', wrap: false, anchor: [1, 0], offset: [-16, 16], css: { fontSize: 22, bold: true, color: '#ffffff', background: '#12181fd9', padding: [6, 14, 7, 14], radius: 8 } },
          credits(['walks'], ['jumps', 'pushes']),
          { type: 'panel', stretch: 'both', opacity: { bind: 'town.dark' }, css: { background: '#05070a' } },
        ],
      },
    },
  },
};
