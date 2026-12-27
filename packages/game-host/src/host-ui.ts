/**
 * The project's UI on the page of a running game: the layer its documents are drawn in, what the simulation says of
 * them, the size of the view they lie over, and the places of the widgets that hang in the world.
 *
 * In a game with player settings that is one layer over the whole screen and one in each player's part of it
 * (player-ui-layers.ts). What names a button or a key there (a glyph in a text, an input prompt) names it as on the
 * device of the player who reads it.
 */
import { resolvePlayerScreen } from '@thirdlight/project-model';
import type { InputGlyph, Runtime } from '@thirdlight/runtime';

import { actionPrompts, type InputConfigLike } from './bindings';
import type { HostDom } from './dom';
import { glyphDataUrl, padButtonGlyph, padFamily, promptLabel } from './glyphs';
import type { HostMaps } from './host-maps';
import { placedCharacters } from './host-players';
import { slotPictures } from './host-saves';
import { createHostSeats } from './host-seats';
import type { GameHostConfig, HostInputOwner, HostRenderAdapter } from './host-types';
import { createPlayerUiLayers, type PlayerUiLayer, type UiSeat } from './player-ui-layers';
import type { ProjectSaveService } from './project-saves';
import type { InputBindingsController, PadStyleHolder } from './rebind';
import { createUiLayer, pageUiView, type UiLayer, type UiLayerDeps } from './ui-layer';

type Prompts = ReturnType<typeof actionPrompts>;

/** The input prompts generated from the declared actions: those of the active maps, named as on the device in use. */
export class HostPrompts {
  private readonly made = new Map<number | undefined, { readonly key: string; readonly list: Prompts; readonly text: string }>();

  constructor(
    private readonly o: {
      /** The bindings the game runs with. */
      readonly config: () => InputConfigLike;
      readonly bindings: () => InputBindingsController | null;
      readonly input: Pick<HostInputOwner, 'activeDevice'>;
      readonly maps: Pick<HostMaps, 'mode'>;
    },
  ) {}

  /** With a `player`: as that player reads them. */
  private of(player: number | undefined): { readonly list: Prompts; readonly text: string } {
    const b = this.o.bindings();
    const { mode } = this.o.maps;
    const key = `${b?.revision() ?? 0}|${this.o.input.activeDevice?.() ?? 'keyboard'}|${mode?.join(',') ?? ''}`;
    const known = this.made.get(player);
    if (known !== undefined && known.key === key) return known;
    const glyph = (name: string): string => (player === undefined ? b?.glyph(name) : b?.playerGlyph(player, name))?.label ?? '';
    const list = actionPrompts(this.o.config(), b !== null ? glyph : undefined, mode ?? ['gameplay']);
    const now = { key, list, text: list.map((p) => p.text).join(' · ') };
    this.made.set(player, now);
    return now;
  }

  list(player?: number): Prompts {
    return this.of(player).list;
  }

  text(player?: number): string {
    return this.of(player).text;
  }
}

/** `$flow.input`: the device used last (with a `player`: theirs), its pad family and style, what the pad can do past its buttons, the rebind listening and every action's keys/pad glyph. */
function flowInputValues(b: InputBindingsController, player?: number): Record<string, unknown> {
  const own = player === undefined ? null : b.playerDevice(player);
  const d = own ?? b.device();
  const pad = own ?? b.gamepad();
  const l = b.listening();
  return {
    device: d.kind,
    family: d.family ?? null,
    padStyle: b.padStyle(),
    rumble: pad.rumble === true,
    triggers: pad.triggers === true,
    touchpad: pad.touchpad === true,
    connectable: pad.connectable === true,
    connecting: pad.connecting === true,
    connectFailed: pad.connectFailed === true,
    profile: b.profile(),
    listening: l === null ? null : { ...l },
    actions: b.actions().map((a) => ({
      name: a.name,
      map: a.map,
      changed: a.changed === true,
      keys: b.glyph(a.name, 'keyboardMouse')?.label ?? '',
      pad: b.glyph(a.name, 'gamepad')?.label ?? '',
      glyph: (player === undefined ? b.glyph(a.name) : b.playerGlyph(player, a.name))?.label ?? '',
    })),
  };
}

/**
 * The UI's links to the input: whether a pad is the device used last, the pad keyboard's typing pad hold and glyphs,
 * and the game surface a text field gives the keyboard back to.
 */
export function padKeyboardInput(input: HostInputOwner, focusGame: (() => void) | undefined, padStyle: PadStyleHolder): Pick<UiLayerDeps, 'padInUse' | 'holdPad' | 'padGlyph' | 'focusGame'> {
  return {
    ...(focusGame !== undefined ? { focusGame } : {}),
    padInUse: () => input.activeDevice?.() === 'gamepad',
    holdPad: (on) => input.holdPad?.(on),
    padGlyph: (button) => padButton(button, padFamily(padStyle.now(), input.activeDeviceInfo?.().gamepadId ?? null)),
  };
}

function padButton(button: number, family: Parameters<typeof padButtonGlyph>[1]): { readonly label: string; readonly url: string } {
  const g = padButtonGlyph(button, family);
  return { label: g.label, url: glyphDataUrl(g.icon, g.label) };
}

/** Whether the simulation took what the UI queued (a refusal is logged with why). */
function queued(r: { ok: true } | { ok: false; error: { message: string } } | undefined, what: string): boolean {
  if (r !== undefined && r.ok === false) console.warn(`[game-host] ${what} refused:`, r.error.message);
  return r === undefined || r.ok;
}

export interface HostUiDeps {
  readonly config: Pick<GameHostConfig, 'ui' | 'container' | 'input' | 'snapshot'>;
  /** Null: a headless page, which draws no UI. */
  readonly dom: HostDom | null;
  readonly runtime: Runtime;
  readonly adapter: () => HostRenderAdapter | null;
  readonly bindings: InputBindingsController | null;
  readonly maps: HostMaps;
  readonly prompts: HostPrompts;
  /** What every UI layer of the page draws with. */
  readonly drawn: Omit<UiLayerDeps, 'dom' | 'container' | 'documents' | 'queueEvent' | 'engineAction'>;
  readonly saves: () => ProjectSaveService | null;
  readonly engineAction: UiLayerDeps['engineAction'];
  /** The host's own `$flow` values (the input's and the prompts are added here). */
  readonly flow: () => Readonly<Record<string, unknown>>;
}

export interface HostUi {
  /** The project's UI (null: it has none, or there is no page to draw it on). */
  readonly layer: Omit<UiLayer, 'updateAnchors'> | null;
  /** Tell the simulation the size of the view the UI lies over, and of each player's part, where one changed (`ctx.ui.view()`). */
  tellViews(): void;
  /** Once per host frame: what the simulation's UI changed, then the layer's own frame (bindings, `$flow` values, the view size). */
  frame(): void;
  /** The world-anchored widgets follow the frame just rendered. */
  anchors(): void;
}

export function createHostUi(o: HostUiDeps): HostUi {
  const { config, runtime, bindings: b, maps } = o;
  const { input, snapshot } = config;
  const label = (g: InputGlyph | null): ReturnType<NonNullable<UiLayerDeps['glyph']>> => (g === null || b === null ? null : { label: promptLabel(g), icon: g.icon, url: b.glyphImage(g) });

  const seats =
    snapshot.players === undefined
      ? null
      : createHostSeats({ runtime: () => runtime, adapter: o.adapter, screen: resolvePlayerScreen(snapshot.players.screen), page: () => pageUiView() });

  const perPlayer = new Set((snapshot.uiDocuments ?? []).flatMap((d) => (d.perPlayer === true ? [d.uiDocumentId] : [])));

  /** What names a device, as each player reads it (undefined: everybody). */
  const named = new Map<number | undefined, { readonly key: string; readonly value: Readonly<Record<string, unknown>> }>();
  const inputFlow = (player?: number): Readonly<Record<string, unknown>> => {
    const l = b?.listening() ?? null;
    const [list, text] = [o.prompts.list(player), o.prompts.text(player)];
    const key = `${b?.revision() ?? 0}|${l === null ? '' : `${l.action}:${l.index}:${l.part ?? ''}`}|${text}`;
    const known = named.get(player);
    if (known !== undefined && known.key === key) return known.value;
    const value = { ...(b !== null ? { input: flowInputValues(b, player) } : {}), prompts: text, promptList: list };
    named.set(player, { key, value });
    return value;
  };

  const make = (dom: HostDom, documents: UiLayerDeps['documents']): UiLayer | PlayerUiLayer => {
    const deps: UiLayerDeps = {
      ...o.drawn,
      dom,
      container: config.container,
      documents,
      // Image widgets may show a save slot's picture (a load screen's slot cards).
      ...slotPictures(o.saves),
      queueEvent: (event) => queued(runtime.queueUiEvent?.(event), 'UI event'),
      // The dialogue UI's buttons (advance, choose, skip, auto, backlog) ride on the next input frame.
      dialogueInput: (sent) => queued(runtime.queueDialogueInput?.(sent), 'dialogue input'),
      engineAction: o.engineAction,
      flowValues: () => ({ ...o.flow(), ...inputFlow() }),
      // {action:name} glyphs in UI texts.
      ...(b !== null ? { glyph: (action: string) => label(b.glyph(action)), glyphKey: () => String(b.revision()) } : {}),
      // A focused document's map wins over the game mode's maps.
      setActiveMaps: (names) => maps.setUi(names),
    };
    if (seats === null) return createUiLayer(deps);
    return createPlayerUiLayers(deps, {
      perPlayer,
      players: () => runtime.players?.view() ?? [],
      placed: placedCharacters(snapshot, runtime),
      seats,
      page: () => pageUiView(),
      of: (slot) => ({
        ...(b !== null ? { glyph: (action: string) => label(b.playerGlyph(slot, action)) } : {}),
        // (Nobody's own device: the first player's, which is the one used last.)
        padInUse: () => {
          const device = b?.playerDevice(slot) ?? null;
          return device === null ? o.drawn.padInUse?.() === true : device.kind === 'gamepad';
        },
        holdPad: (on) => input.holdPad?.(on, slot),
        padGlyph: (button) => {
          const family = b?.playerDevice(slot)?.family;
          return family === undefined ? (o.drawn.padGlyph?.(button) ?? null) : padButton(button, family);
        },
        setActiveMaps: (names) => maps.setUi(names, slot),
      }),
      flow: inputFlow,
    });
  };

  const documents = config.ui?.documents ?? [];
  const layer = documents.length > 0 && o.dom !== null ? make(o.dom, documents) : null;

  /** The sizes as the simulation was told them, and the parts then. */
  const told = new Map<number | undefined, string>();
  let toldOf: readonly UiSeat[] = [];
  const tell = (width: number, height: number, pixelRatio: number, player?: number): void => {
    const key = `${width}x${height}@${pixelRatio}`;
    if (key !== told.get(player) && runtime.setUiView?.(width, height, pixelRatio, player) === true) told.set(player, key);
  };
  const tellViews = (): void => {
    const v = layer?.view() ?? pageUiView();
    tell(v.width, v.height, v.pixelRatio);
    const parts = seats?.() ?? toldOf;
    // (Who comes again is told again.)
    if (parts !== toldOf) for (const slot of [...told.keys()]) if (slot !== undefined && !parts.some((p) => p.slot === slot)) told.delete(slot);
    toldOf = parts;
    // Where everybody looks at one picture with one interface over it, that is the view of each of them.
    const own = perPlayer.size > 0 || parts.some((p) => p.view !== parts[0]!.view);
    for (const { slot, part } of parts) if (slot !== null) tell(own ? part.width : v.width, own ? part.height : v.height, v.pixelRatio, slot);
  };

  return {
    layer,
    tellViews,
    frame() {
      tellViews();
      if (layer === null) return;
      const out = runtime.takeUiOutput?.() ?? null;
      if (out !== null) layer.applyOutput(out);
      layer.frame();
    },
    anchors() {
      const project = o.adapter()?.projectToScreen;
      if (layer !== null && project !== undefined) layer.updateAnchors(project);
    },
  };
}
