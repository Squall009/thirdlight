/**
 * The engine's in-game graphics menu, as UI documents: the presets, the settings of one group at a time over them, and
 * what the one in hand does. They are drawn like a project's own documents, by a layer of their own over them, and
 * read `$flow.menu` (what `GraphicsMenu.values` gives); every button is an event for it.
 *
 * Its panel leaves most of the picture free, and nothing darkens the rest: a player sees at once what a setting does.
 *
 * Their style names begin with `graphics`: a project's theme that has a style of the same name dresses them in it.
 */
import type { UiAction, UiDocument, UiStyle, UiTheme, UiWidget } from '@thirdlight/runtime';

/** How the menu is laid out: a panel down the left side, or a wide low one where the view has no room for it. */
export type GraphicsLayout = 'side' | 'low';
export const graphicsDocumentId = (layout: GraphicsLayout): string => `tl-graphics-${layout}`;

const ACCENT = '#ffd480';
const STYLES: Readonly<Record<string, UiStyle>> = {
  graphicsPanel: { background: '#1b2330f2', color: '#f4f1e8', padding: [18, 20, 18, 20], radius: 12, shadow: '#00000080' },
  graphicsTitle: { fontSize: 26, bold: true },
  graphicsText: { fontSize: 16, lineHeight: 1.25 },
  graphicsHint: { fontSize: 14, lineHeight: 1.35, color: '#f4f1e8b0' },
  graphicsButton: { background: '#ffffff14', color: '#f4f1e8', fontSize: 16, align: 'center', radius: 8, borderWidth: 2, borderColor: '#ffffff00', hover: { background: '#ffffff26' }, focus: { borderColor: '#f4f1e8' }, disabled: { opacity: 0.45 } },
  graphicsPicked: { background: '#ffd48033', radius: 8, borderWidth: 2, borderColor: ACCENT },
  graphicsTab: { color: '#f4f1e8', fontSize: 15, align: 'center', padding: [5, 7, 4, 7], radius: 6, borderWidth: 2, borderColor: '#ffffff00', hover: { background: '#ffffff14' }, focus: { borderColor: '#f4f1e8' } },
  graphicsMark: { background: ACCENT, radius: 2 },
  graphicsRow: { background: '#ffffff0d', color: '#f4f1e8', padding: [0, 40, 0, 12], radius: 8, borderWidth: 2, borderColor: '#ffffff00', hover: { background: '#ffffff1a' }, focus: { background: '#ffffff1a', borderColor: '#f4f1e8' } },
  graphicsValue: { fontSize: 16, lineHeight: 1.25, align: 'center' },
  graphicsChanged: { fontSize: 16, lineHeight: 1.25, align: 'center', color: ACCENT },
  graphicsStep: { color: '#f4f1e8', fontSize: 22, lineHeight: 1, align: 'center', radius: 6, hover: { background: '#ffffff26' }, disabled: { opacity: 0.25 } },
  graphicsTrack: { background: '#ffffff1f', radius: 2 },
};

const flow = (path: string): { bind: string } => ({ bind: `$flow.menu.${path}` });
const item = (path: string): { bind: string } => ({ bind: `$item.${path}` });
const does = (name: string): UiAction => ({ do: 'event', name });

/** The panel's width in each layout, its margin to the view's edges, and how high it is with the longest group. */
const WIDTH: Readonly<Record<GraphicsLayout, number>> = { side: 460, low: 780 };
const HEIGHT: Readonly<Record<GraphicsLayout, number>> = { side: 744, low: 466 };
/** How small the side panel may be drawn and still be read well. */
const READABLE = 0.9;
const EDGE = 12;
const DOCK = 24;
const ROW = 38;
const ROW_GAP = 4;
const VALUE = 124;
/** A line of a hint. */
const LINE = 19;
const STEP = 34;

/** How high so many rows are. */
export const rowsHeight = (rows: number): number => Math.max(0, rows * (ROW + ROW_GAP) - ROW_GAP);
/** The presets in a line. */
const presetColumns = (layout: GraphicsLayout, presets: number): number => Math.min(presets, layout === 'side' ? 4 : 2);

/** Everything here grows with a window larger than this. */
const REFERENCE: [number, number] = [1280, 720];

type View = { readonly width: number; readonly height: number };
/** How large a layout can be drawn in a view. */
const fits = (layout: GraphicsLayout, height: number, view: View): number => Math.min(view.width / (WIDTH[layout] + 2 * EDGE), view.height / (height + 2 * EDGE));

/** The layout for a view: the side panel wherever it can be read there, else the one that is drawn larger. */
export const graphicsLayout = (view: View): GraphicsLayout => (fits('side', HEIGHT.side, view) >= Math.min(READABLE, fits('low', HEIGHT.low, view)) ? 'side' : 'low');

/**
 * What a layout `height` px high (0: not known yet) is drawn to fit in a view: its own size in a large one, and in a
 * small one just what it takes, so that its text is no smaller than it has to be.
 */
export function graphicsReference(layout: GraphicsLayout, own: readonly [number, number], height: number, view: View): [number, number] {
  const grown = Math.min(view.width / own[0], view.height / own[1]);
  const scale = Math.min(Math.max(grown, 1), fits(layout, height > 0 ? height : HEIGHT[layout], view));
  return [view.width / scale, view.height / scale];
}

const text = (value: string, more: Partial<UiWidget> = {}): UiWidget => ({ type: 'text', style: 'graphicsText', text: value, ...more });
const hint = (value: string, more: Partial<UiWidget> = {}): UiWidget => ({ type: 'text', style: 'graphicsHint', text: value, ...more });
const button = (id: string, label: string, more: Partial<UiWidget> = {}): UiWidget => ({ id, type: 'button', style: 'graphicsButton', text: label, size: [null, ROW + 2], onClick: does(id), ...more });
const row = (children: UiWidget[], more: Partial<UiWidget> = {}): UiWidget => ({ type: 'stack', direction: 'row', gap: 8, align: 'center', stretch: 'x', children, ...more });
const column = (children: UiWidget[], more: Partial<UiWidget> = {}): UiWidget => ({ type: 'stack', direction: 'column', gap: 12, align: 'stretch', children, ...more });

const title: UiWidget = { type: 'text', style: 'graphicsTitle', text: 'Graphics' };
/** What the picture costs now. */
const COST = '{$flow.menu.line}';

/** The presets, the picked one marked behind its button. */
const presets = (columns: number): UiWidget => ({
  id: 'presets',
  type: 'list',
  direction: 'grid',
  columns,
  gap: 8,
  align: 'stretch',
  items: flow('presets'),
  itemKey: 'id',
  template: {
    type: 'panel',
    size: [null, ROW + 2],
    children: [
      { type: 'panel', stretch: 'both', style: 'graphicsPicked', opacity: item('mark') },
      button('preset', '{$item.name}', { stretch: 'both', enabled: item('free') }),
    ],
  },
});

const tabs: UiWidget = {
  id: 'tabs',
  type: 'list',
  direction: 'row',
  gap: 4,
  items: flow('tabs'),
  itemKey: 'id',
  template: {
    id: 'tab',
    type: 'button',
    direction: 'column',
    gap: 3,
    align: 'stretch',
    style: 'graphicsTab',
    onClick: does('tab'),
    children: [{ type: 'text', text: '{$item.name}' }, { type: 'panel', size: [null, 3], style: 'graphicsMark', opacity: item('mark') }],
  },
};

/** An arrow beside a value (the keys change it on the row itself). */
const arrow = (id: 'less' | 'more', sign: string, right: number): UiWidget => ({ id, type: 'button', style: 'graphicsStep', text: sign, focusable: false, anchor: [1, 0.5], pivot: [1, 0.5], offset: [-right, 0], size: [STEP, STEP], enabled: item(id), onClick: does(id) });

/** The settings of the group in view; the longest group's room is kept, so that turning a page moves nothing. */
const rows: UiWidget = {
  type: 'panel',
  size: [null, flow('rowsHigh')],
  children: [
    {
      id: 'rows',
      type: 'list',
      direction: 'column',
      gap: ROW_GAP,
      align: 'stretch',
      stretch: 'x',
      items: flow('rows'),
      itemKey: 'key',
      template: {
        type: 'panel',
        size: [null, ROW],
        children: [
          {
            id: 'row',
            type: 'button',
            stretch: 'both',
            direction: 'row',
            align: 'center',
            gap: STEP,
            style: 'graphicsRow',
            onClick: does('next'),
            children: [
              text('{$item.label}', { grow: 1 }),
              {
                type: 'stack',
                direction: 'column',
                gap: 4,
                align: 'center',
                size: [VALUE, null],
                children: [
                  { type: 'text', style: 'graphicsValue', text: '{$item.text}', visible: { bind: '!$item.changed' } },
                  { type: 'text', style: 'graphicsChanged', text: '{$item.text}', visible: item('changed') },
                  { type: 'bar', size: [96, 3], style: 'graphicsTrack', fillStyle: 'graphicsMark', value: item('share'), min: 0, max: 1 },
                ],
              },
            ],
          },
          arrow('less', '‹', VALUE + STEP + 6),
          arrow('more', '›', 4),
        ],
      },
    },
  ],
};

/** A text in room for so many lines: a longer one moves nothing below it. */
const lines = (value: string, count: number): UiWidget => ({ type: 'panel', size: [null, count * LINE], children: [hint(value, { stretch: 'x' })] });
/** What the setting in hand does. */
const help = (count: number): UiWidget => lines('{$flow.menu.help}', count);
const about = (count: number): UiWidget => lines('{$flow.menu.about}', count);
const reset = (more: Partial<UiWidget> = {}): UiWidget => button('reset', 'Restore defaults', { enabled: flow('touched'), ...more });
const back = (more: Partial<UiWidget> = {}): UiWidget => button('back', 'Back', more);
/** One of several buttons that share a line evenly. */
const SHARE: Partial<UiWidget> = { size: [1, ROW + 2], grow: 1 };

const bodies: Readonly<Record<GraphicsLayout, (columns: number) => UiWidget[]>> = {
  side: (columns) => [row([{ ...title, grow: 1 }, hint(COST)]), presets(columns), about(2), tabs, rows, help(3), row([reset(SHARE), back(SHARE)])],
  low: (columns) => [
    row(
      [
        column([title, presets(columns), about(3), { type: 'stack', grow: 1, children: [] }, lines(COST, 1), reset(), back()], { size: [252, null] }),
        column([tabs, rows, help(2)], { grow: 1, gap: 10 }),
      ],
      { gap: 20, align: 'stretch' },
    ),
  ],
};

function screen(layout: GraphicsLayout, columns: number): UiDocument {
  const side = layout === 'side';
  return {
    uiDocumentId: graphicsDocumentId(layout),
    name: `Graphics menu: ${layout}`,
    modal: true,
    scale: { reference: REFERENCE, mode: 'expand' },
    initialFocus: 'row',
    onCancel: does('back'),
    root: {
      type: 'panel',
      stretch: 'both',
      children: [column(bodies[layout](columns), { anchor: side ? [0, 0.5] : [0.5, 0.5], pivot: side ? [0, 0.5] : [0.5, 0.5], ...(side ? { offset: [DOCK, 0] as [number, number] } : {}), size: [WIDTH[layout], null], style: 'graphicsPanel' })],
    },
  };
}

/** The menu's documents for a game with so many levels (one preset more: the machine's own), dressed by the project's `themes`. */
export function graphicsDocuments(levels: number, themes: readonly UiTheme[] = []): UiDocument[] {
  const styles = Object.fromEntries(Object.entries(STYLES).map(([name, own]) => [name, themes.find((t) => t.styles[name] !== undefined)?.styles[name] ?? own]));
  return (['side', 'low'] as const).map((layout) => ({ ...screen(layout, presetColumns(layout, levels + 1)), styles }));
}
