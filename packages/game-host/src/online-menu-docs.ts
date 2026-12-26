/**
 * The engine's own screens for playing online, as UI documents: joining a
 * server, hosting a game, what goes on in one, the notices over the game and
 * the button that opens it all. They are drawn like a project's own
 * documents, by a layer of their own over them, and read `$flow.online` (what
 * `OnlineMenu.values` gives); every button is an event for it.
 *
 * Their style names begin with `online`: a project's theme that has a style
 * of the same name dresses them in it.
 */
import type { UiAction, UiDocument, UiStyle, UiTheme, UiWidget } from '@thirdlight/runtime';

/** The screens, one document each. */
export type OnlinePage = 'main' | 'password' | 'joining' | 'host' | 'session';
export const onlineDocumentId = (page: OnlinePage): string => `tl-online-${page}`;
export const ONLINE_NOTICES_ID = 'tl-online-notices';
export const ONLINE_CORNER_ID = 'tl-online-corner';

/** Rows of a list on one page of it: a screen fits a low window with the largest list and all its fields. */
export const GAMES_SHOWN = 4;
export const OPTIONS_SHOWN = 4;

const STYLES: Readonly<Record<string, UiStyle>> = {
  onlineScreen: { background: '#0a0d12b8' },
  onlinePanel: { background: '#1b2330f6', color: '#f4f1e8', padding: [22, 26, 22, 26], radius: 12, shadow: '#00000080' },
  onlineTitle: { fontSize: 26, bold: true },
  onlineText: { fontSize: 17, lineHeight: 1.35 },
  onlineHint: { fontSize: 15, lineHeight: 1.35, color: '#f4f1e8b0' },
  onlineNote: { fontSize: 17, lineHeight: 1.35, color: '#ffd480' },
  onlineField: { background: '#0e131b', color: '#f4f1e8', fontSize: 18, padding: [8, 12, 8, 12], radius: 8, borderWidth: 2, borderColor: '#ffffff24', focus: { borderColor: '#f4f1e8' } },
  onlineButton: { background: '#ffffff14', color: '#f4f1e8', fontSize: 18, align: 'center', padding: [8, 16, 8, 16], radius: 8, borderWidth: 2, borderColor: '#ffffff00', hover: { background: '#ffffff26' }, focus: { background: '#ffffff26', borderColor: '#f4f1e8' }, disabled: { opacity: 0.45 } },
  onlineNotice: { background: '#1b2330e0', color: '#f4f1e8', fontSize: 17, padding: [6, 14, 6, 14], radius: 8 },
  onlineCorner: { background: '#1b2330e0', color: '#f4f1e8', fontSize: 17, padding: [8, 16, 8, 16], radius: 8, borderWidth: 2, borderColor: '#ffffff30', hover: { borderColor: '#f4f1e8a0' } },
  onlineCornerPicked: { background: '#f4f1e8', color: '#1b2330', fontSize: 17, padding: [8, 16, 8, 16], radius: 8, borderWidth: 2, borderColor: '#f4f1e8' },
};

const flow = (path: string): { bind: string } => ({ bind: `$flow.online.${path}` });
const does = (name: string): UiAction => ({ do: 'event', name });

const WIDTH = 600;
const LABEL = 130;

const title = (text: string): UiWidget => ({ type: 'text', style: 'onlineTitle', text });
const text = (value: string, more: Partial<UiWidget> = {}): UiWidget => ({ type: 'text', style: 'onlineText', text: value, ...more });
const hint = (value: string, more: Partial<UiWidget> = {}): UiWidget => ({ type: 'text', style: 'onlineHint', text: value, ...more });
const NOTE: UiWidget = { id: 'note', type: 'text', style: 'onlineNote', text: '{$flow.online.note}', visible: flow('note') };
const button = (id: string, label: string, more: Partial<UiWidget> = {}): UiWidget => ({ id, type: 'button', style: 'onlineButton', text: label, onClick: does(id), ...more });
const row = (children: UiWidget[], more: Partial<UiWidget> = {}): UiWidget => ({ type: 'stack', direction: 'row', gap: 10, align: 'center', stretch: 'x', children, ...more });
/** A field with its name before it: a change is an event of its id. */
const field = (id: string, label: string, more: Partial<UiWidget> = {}): UiWidget[] => [
  { type: 'text', style: 'onlineText', text: label, size: [LABEL, null] },
  { id, type: 'input', style: 'onlineField', size: [120, null], grow: 1, value: flow(id), onChange: does(id), ...more },
];
/** A whole number with a button to either side. */
const stepper = (id: string, value: string): UiWidget[] => [
  button(`${id}Less`, '−', { size: [44, null] }),
  { type: 'text', style: 'onlineText', text: value, size: [52, null], css: { align: 'center' } },
  button(`${id}More`, '+', { size: [44, null] }),
];

function screen(page: OnlinePage, initialFocus: string, children: UiWidget[]): UiDocument {
  return {
    uiDocumentId: onlineDocumentId(page),
    name: `Online: ${page}`,
    modal: true,
    // As wide as it is high in a wide window, and a phone's whole width.
    scale: { reference: [720, 720], mode: 'expand' },
    initialFocus,
    onCancel: does('back'),
    root: { type: 'panel', stretch: 'both', style: 'onlineScreen', children: [{ type: 'stack', anchor: [0.5, 0.5], pivot: [0.5, 0.5], size: [WIDTH + 52, null], direction: 'column', gap: 12, align: 'stretch', style: 'onlinePanel', children }] },
  };
}

const main = screen('main', 'address', [
  title('Play online'),
  NOTE,
  row(field('name', 'Your name', { maxLength: 32, placeholder: 'Player' })),
  row([...field('address', 'Address', { maxLength: 256, placeholder: '192.168.1.20 or play.example.com', onSubmit: does('join') }), button('join', 'Join')]),
  { ...row([hint('Games on your network', { grow: 1 }), button('moreGames', 'More', { visible: flow('moreGames') })]), visible: flow('canHost') },
  hint('Looking for games…', { visible: flow('looking') }),
  {
    id: 'games',
    type: 'list',
    direction: 'column',
    gap: 6,
    align: 'stretch',
    visible: flow('canHost'),
    items: flow('games'),
    template: {
      id: 'game',
      type: 'button',
      direction: 'row',
      gap: 14,
      align: 'center',
      style: 'onlineButton',
      enabled: { bind: '$item.fits' },
      onClick: does('game'),
      children: [text('{$item.name}', { grow: 1, css: { align: 'left' } }), hint('{$item.about}'), text('{$item.players}')],
    },
  },
  hint('A game in a browser can join others. The game for the desktop can host them too.', { visible: { bind: '!$flow.online.canHost' } }),
  row([button('back', 'Back', { grow: 1 }), button('host', 'Host a game', { grow: 1, visible: flow('canHost') })]),
]);

const password = screen('password', 'password', [
  title('{$flow.online.address}'),
  NOTE,
  row([{ type: 'text', style: 'onlineText', text: 'Password', size: [LABEL, null] }, { id: 'password', type: 'input', style: 'onlineField', size: [120, null], grow: 1, password: true, maxLength: 128, onSubmit: does('password') }]),
  row([button('back', 'Back', { grow: 1 }), button('enter', 'Join', { grow: 1, onClick: { do: 'submit', input: 'password' } })]),
]);

const joining = screen('joining', 'back', [title('{$flow.online.doing}'), button('back', 'Cancel')]);

const host = screen('host', 'start', [
  title('Host a game'),
  NOTE,
  row(field('hostName', 'Name', { maxLength: 64, placeholder: '{$flow.online.gameName}' })),
  row(field('hostPassword', 'Password', { maxLength: 128, placeholder: 'none: anybody on the network can join' })),
  row([
    { type: 'text', style: 'onlineText', text: 'Players', size: [LABEL, null] },
    ...stepper('players', '{$flow.online.maxPlayers}'),
    { type: 'text', style: 'onlineText', text: 'Port', grow: 1, css: { align: 'right' } },
    { id: 'port', type: 'input', style: 'onlineField', size: [96, null], maxLength: 5, value: flow('port'), onChange: does('port') },
  ]),
  { ...row([{ type: 'text', style: 'onlineText', text: 'Go on from the last game', grow: 1 }, button('continue', '{$flow.online.continue}', { size: [140, null] })]), visible: flow('keepsSaves') },
  {
    id: 'options',
    type: 'list',
    direction: 'column',
    gap: 8,
    align: 'stretch',
    items: flow('options'),
    template: {
      type: 'stack',
      direction: 'row',
      gap: 10,
      align: 'center',
      children: [
        text('{$item.label}', { grow: 1 }),
        button('optionNext', '{$item.text}', { size: [220, null], visible: { bind: '$item.picks' }, onFocus: does('optionAbout') }),
        button('optionLess', '−', { size: [44, null], visible: { bind: '$item.counts' } }),
        { id: 'option', type: 'input', style: 'onlineField', size: [122, null], maxLength: 32, visible: { bind: '$item.counts' }, value: { bind: '$item.text' }, onChange: does('option'), onFocus: does('optionAbout') },
        button('optionMore', '+', { size: [44, null], visible: { bind: '$item.counts' } }),
        { id: 'optionText', type: 'input', style: 'onlineField', size: [220, null], maxLength: 256, visible: { bind: '$item.types' }, value: { bind: '$item.text' }, onChange: does('option'), onFocus: does('optionAbout') },
      ],
    },
  },
  hint('{$flow.online.about}', { visible: flow('about') }),
  button('moreOptions', 'More settings', { visible: flow('moreOptions') }),
  row([button('back', 'Back', { grow: 1 }), button('start', 'Start', { grow: 1 })]),
]);

const session = screen('session', 'back', [
  title('{$flow.online.server}'),
  text('{$flow.online.message}', { visible: flow('message') }),
  hint('{$flow.online.line}'),
  { id: 'players', type: 'grid', columns: 1, gap: 2, children: [{ type: 'list', direction: 'grid', columns: 2, gap: 6, items: flow('playing'), template: { type: 'text', style: 'onlineText', text: '{$item}' } }] },
  hint('Others on your network find this game by themselves, or type {$flow.online.addresses}', { visible: flow('addresses') }),
  row([button('leave', '{$flow.online.leave}', { grow: 1 }), button('back', 'Back to the game', { grow: 1 })]),
]);

const notices: UiDocument = {
  uiDocumentId: ONLINE_NOTICES_ID,
  name: 'Online: notices',
  scale: { reference: [720, 720], mode: 'expand' },
  root: { type: 'panel', stretch: 'both', children: [{ type: 'list', anchor: [0.5, 0], pivot: [0.5, 0], offset: [0, 14], direction: 'column', gap: 6, align: 'center', items: flow('notices'), template: { type: 'text', style: 'onlineNotice', text: '{$item}' } }] },
};

const corner: UiDocument = {
  uiDocumentId: ONLINE_CORNER_ID,
  name: 'Online: the button that opens it',
  scale: { reference: [720, 720], mode: 'expand' },
  root: {
    type: 'panel',
    stretch: 'both',
    children: (['onlineCorner', 'onlineCornerPicked'] as const).map((style, i) => ({ id: i === 0 ? 'open' : 'openPicked', type: 'button' as const, anchor: [1, 1] as [number, number], pivot: [1, 1] as [number, number], offset: [-16, -16] as [number, number], style, text: '{$flow.online.corner}', visible: { bind: i === 0 ? '!$flow.online.picked' : '$flow.online.picked' }, onClick: does('open') })),
  },
};

/** Every document of the online screens, dressed by the project's `themes`. */
export function onlineDocuments(themes: readonly UiTheme[] = []): UiDocument[] {
  const styles = Object.fromEntries(Object.entries(STYLES).map(([name, own]) => [name, themes.find((t) => t.styles[name] !== undefined)?.styles[name] ?? own]));
  return [main, password, joining, host, session, notices, corner].map((d) => ({ ...d, styles }));
}
