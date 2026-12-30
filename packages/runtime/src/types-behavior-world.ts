/**
 * The script API types (part two): cameras, UI, environment, dialogue, game
 * modes, lifecycle, timelines, sockets, signals, game state, the generic
 * primitives, animators and tag queries.
 */

import type { NetLinkStats } from './net-stats';
import type { UiEventRecord } from './ui';
import { type HealthEventRecord } from './types-behavior';

/** A blend a script names for the camera change it makes (absent: the camera's own). */
export interface CameraBlendOptions {
  /** `cut`, `linear` or `eased`. */
  blend?: 'cut' | 'linear' | 'eased';
  /** Seconds (0–30). */
  time?: number;
}

/** A virtual camera's live rig values (`ctx.camera.get`). */
export interface BehaviorCameraState {
  readonly rig: 'follow' | 'orbitPoint' | 'topDown' | 'fixed' | 'rail' | 'track' | 'firstPerson';
  readonly enabled: boolean;
  readonly priority: number;
  /** It is the live camera. */
  readonly live: boolean;
  /** The target entity ('' for none). */
  readonly target: string;
  readonly distance: number;
  /** Degrees (a snapped rig: the step it turns to). */
  readonly yaw: number;
  readonly pitch: number;
  /** A rail camera's place along its path (0–1). */
  readonly progress: number;
  readonly railSpeed: number;
  readonly fovY: number;
  readonly letterbox: number;
  /** A first person camera: how far it leans now, −1 (left) to 1 (right), as walls leave room. */
  readonly lean?: number;
}

/** One UI event of this step (from the input frame), as a script reads it. */
export interface BehaviorUiEvent extends Omit<UiEventRecord, 'secret'> {
  /**
   * A password input's submit: `value` is its text, in this step only (a replay reads as many `*`). Recordings,
   * observations, diagnostics and saves never hold it; keep it out of script state and send it with `{ secret: true }`.
   */
  readonly secret?: true;
  /** Whose it is, by number: the first player at the machine it happened at (1 in a game of one player). A server of an online game hears everybody's. */
  readonly player: number;
}

/** How a change to an environment preset happens (`ctx.environment.set`). */
export interface EnvironmentChangeOptions {
  /** Seconds the blend takes (0–600; 0 or absent: at once). */
  blend?: number;
  /** How the blend progresses. */
  easing?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
  /** Per-field changes over the preset: { sky?, fog?, post?, lights?, lightmap? }, each merged over the preset's (a light list adds entries). */
  override?: { readonly [part: string]: unknown };
}

/**
 * `ctx.environment` — switch or blend the look (sky, fog,
 * light colours and intensities, exposure and grading) between the project's
 * environment presets at run time. `''` names the base look (the project
 * environment with the level's look). The blend is simulation state: it
 * replays, runs alike in the simulation worker and can be saved.
 */
export interface BehaviorEnvironment {
  /**
   * Switch to a preset ('' = the base look), blending over `blend` seconds from the look now (an interrupted blend continues from where it is). False when there is no such preset or an option is refused.
   * @graphNode Set environment
   * @graphLabel presetId preset
   * @graphLabel blend blend (seconds)
   */
  set(presetId: string, options?: EnvironmentChangeOptions): boolean;
  /**
   * Hold a mix of two presets: t = 0 shows a, 1 shows b (a timeline or a script drives t; '' = the base look). Stops a running blend.
   * @graphNode Blend environments
   * @graphDefault t 0.5
   */
  blend(a: string, b: string, t: number): boolean;
  /**
   * The preset the last change went to ('' = the base look), how far its blend is (0–1) and whether one is running.
   * @graphPure
   * @graphNode Environment state
   */
  state(): { target: string; progress: number; blending: boolean };
  /**
   * How much of a preset is in the look now (0–1; '' = the base look).
   * @graphPure
   * @graphNode Environment weight
   * @graphLabel presetId preset
   */
  weight(presetId: string): number;
  /**
   * The project's environment preset ids.
   * @graphPure
   * @graphNode Environment presets
   */
  presets(): readonly string[];
  /**
   * Change the scene's global wind: any of its fields (direction [x, z], strength, gust, gustFrequency, turbulence, speed m/s, scale m, noise texture), added to the last change's, blending over `blend` seconds; null goes back to the scene's own wind. Wind zones keep laying their values over it. False when a value or an option is refused.
   * @graphNode Set wind
   * @graphLabel blend blend (seconds)
   */
  setWind(wind: WindChange | null, options?: { blend?: number; easing?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' }): boolean;
}

/** A change of the global wind (`ctx.environment.setWind`): any of the wind's fields. */
export interface WindChange {
  /** Horizontal direction [x, z], each -1–1, not both 0. */
  direction?: readonly [number, number];
  /** Base strength (0–10; 0: still air). */
  strength?: number;
  /** Extra strength at the gust pattern's peaks (0–10). */
  gust?: number;
  /** Gusts per second (0–10): the pattern's speed when `speed` is not given. */
  gustFrequency?: number;
  /** Small-scale variation (0–1). */
  turbulence?: number;
  /** Metres per second the gust pattern travels (0–100). */
  speed?: number;
  /** Metres the gust pattern spans (0.5–10000). */
  scale?: number;
  /** A texture asset id: the gust pattern (its red channel). */
  noise?: string;
}

/** `ctx.ui.view()`: the view the UI is drawn over. */
export interface BehaviorUiView {
  /** CSS px. */
  readonly width: number;
  readonly height: number;
  /** width / height. */
  readonly aspect: number;
  /** Device pixels per CSS px. */
  readonly pixelRatio: number;
}

/** A frame time over the stats window: the mean and the slowest frame, in ms. */
export interface BehaviorStatsTime {
  readonly avg: number;
  readonly worst: number;
}

/** Occlusion culling in the last frame: what hidden draws the view left out. */
export interface BehaviorStatsOcclusion {
  /** The path it culls on: 'hiz' (a depth pyramid on the GPU, WebGPU) or 'off'. */
  readonly path: 'off' | 'hiz';
  /** Draws tested against what is in front of them. */
  readonly tested: number;
  /** Draws left out of the view because something in front hides them. */
  readonly culled: number;
}

/** The lighting the page draws, as `ctx.stats.lighting` reports it. */
export interface BehaviorStatsLighting {
  /** The quality level's lighting tier: low (saved light only, always on WebGL 2), medium or high (live). */
  readonly tier: 'low' | 'medium' | 'high';
  /** Whether the static surfaces' light is computed live on this device. */
  readonly live: boolean;
  /** Whether it has caught up: live, nothing left to light again; saved, the saved light read. */
  readonly settled: boolean;
  /**
   * Whether the voxel light round the camera has settled (the light volume's bricks within about 8 m lit to their
   * settle count, nothing near still to be looked at; a brick waiting for a slot in the volume's pool is not waited
   * for), and the near voxel materials' textures resident (or on a full pool's mean-colour fallback, counted); true where
   * no volume is drawn and no texture set streams. What `ctx.scenes.ready` waits for besides
   * the voxels drawn round the focus, until the scene was first ready after its load.
   */
  readonly nearSettled: boolean;
}

/**
 * `ctx.lighting`: the lighting the page draws on this device — the quality
 * level's lighting tier and whether the light has settled after a load or a
 * change (a lamp switched, a block dug, time of day). Presentation, as
 * `ctx.stats`: measured by the page, not in the digest or a save.
 */
export interface BehaviorLighting {
  /**
   * The lighting tier: 'low' (saved light only, always on WebGL 2), 'medium' or 'high' (live).
   * @graphNode Lighting tier
   */
  readonly tier: 'low' | 'medium' | 'high';
  /**
   * The static surfaces' light is computed live on this device.
   * @graphNode Lighting live
   */
  readonly live: boolean;
  /**
   * The lighting has caught up (live: nothing left to light again; saved: the saved light read).
   * @graphNode Lighting settled
   */
  readonly settled: boolean;
  /**
   * True in the first step after the lighting settled (the event: a loading screen may lift then); false in every other step.
   * @graphNode Lighting just settled
   */
  readonly justSettled: boolean;
}

/** What the page prepares ahead of drawing it (shaders for the most part), as `ctx.stats.prepared` reports it. */
export interface BehaviorStatsPrepared {
  /** Prepared so far. */
  readonly done: number;
  /** Asked for so far; grows as scenes load. */
  readonly total: number;
}

/** How far `ctx.app.compileShaders()` is, as `ctx.stats.shaders` reports it. */
export interface BehaviorStatsShaders {
  /** Compiled so far. */
  readonly done: number;
  /** All there are to compile for the quality level drawn (known as soon as the list is read; it does not grow). */
  readonly total: number;
  /** All of them are compiled (false until a script asked). */
  readonly ready: boolean;
}

/**
 * `ctx.stats` (and `$flow.stats` in UI documents): how the game runs on this
 * device, measured by the page over its last stats window. Presentation, not
 * simulation state: not in the digest or a save; a replay on another device
 * reads that device's. All zero until the first window ends.
 */
/** Whether the page's sound is on (`ctx.stats.audio`). */
export type BehaviorStatsAudio = 'locked' | 'unlocked' | 'blocked' | 'unsupported';

export interface BehaviorStats {
  /** Frames drawn per second over the window. */
  readonly fps: number;
  /** The time from one frame to the next (ms). */
  readonly frameMs: BehaviorStatsTime;
  /** The page thread's work per frame (ms): the simulation's steps when it runs on the page, the frame's host work and the draw calls' submission. */
  readonly cpuMs: BehaviorStatsTime;
  /** The GPU's time per frame (ms) from timestamp queries; null where the browser or GPU has none (not measured). */
  readonly gpuMs: BehaviorStatsTime | null;
  /** Draw calls of the last frame. */
  readonly drawCalls: number;
  /** Triangles of the last frame. */
  readonly triangles: number;
  /** Texture bytes resident on the GPU (streamed and fixed, images inside models included). */
  readonly textureBytes: number;
  /** The texture budget (bytes): the machine's, under the setting texture_budget_mb where set (an upper bound). */
  readonly textureBudgetBytes: number;
  /** Geometry bytes of the loaded models. */
  readonly geometryBytes: number;
  /** Objects in the simulation. */
  readonly entities: number;
  /** The quality level drawn: its id ("low", "medium", "high", or one of the project's own levels). */
  readonly quality: string;
  /** The frame-rate cap the page draws under (30, 60 or 120 fps), or null for none (the display's rate). */
  readonly frameRateCap: number | null;
  /** Occlusion culling in the last frame (the project's occlusion_culling setting, its quality level's). */
  readonly occlusion: BehaviorStatsOcclusion;
  /** The lighting drawn: its tier, live or saved, settled (reported again as soon as it changes). */
  readonly lighting: BehaviorStatsLighting;
  /**
   * How far the shaders the page builds ahead have come: a loading or title screen can show a bar of `done` over
   * `total` and let the player go on before it is full; the rest are then built while the game runs, one now and
   * then, each perhaps a late frame.
   */
  readonly prepared: BehaviorStatsPrepared;
  /** How far the compile a script asked for is (`ctx.app.compileShaders()`): a start menu waits for `ready`. */
  readonly shaders: BehaviorStatsShaders;
  /** The window the times are measured over (ms). */
  readonly windowMs: number;
  /**
   * Whether the page's sound is on (reported again as soon as it changes): `locked` until the browser lets it start
   * (an editor's Play starts it at once; an exported page opened cold needs the player's first click, tap or key),
   * `unlocked` once it plays, `blocked` when the browser refused it or there is no output device, `unsupported`
   * without Web Audio. A title screen can say "press any key" while it is `locked`.
   */
  readonly audio: BehaviorStatsAudio;
  /**
   * Each network endpoint's latest connection: state, round trip, messages and bytes each way, events waiting
   * (counted by the simulation, not the page; empty before a connection opens).
   * @graphNode skip connections are read from code
   */
  readonly net: readonly NetLinkStats[];
}

/**
 * `ctx.display`: the frame-rate cap — the most frames per second the page
 * draws, so a game that needs no more than 30 or 60 does not drain a phone's
 * battery at the display's 120 Hz. Game time is unaffected (the simulation
 * keeps its fixed step). Presentation, not simulation state: not in the
 * digest or a save; a game keeps a player's choice in its settings document
 * (a settings field bound to `frameRateCap`). Starts at the project's
 * `frame_rate_cap` setting.
 */
export interface BehaviorDisplay {
  /**
   * The cap in frames per second (30, 60 or 120), or null for none (the display's rate).
   * @graphNode Frame-rate cap
   */
  readonly frameRateCap: number | null;
  /**
   * Cap the frame rate at 30, 60 or 120 fps, or null (or 0) for none (the display's rate); false for any other value (nothing changes).
   * @graphNode Set frame-rate cap
   */
  setFrameRateCap(fps: number | null): boolean;
}

/** What `ctx.app.quit()` returns. */
export type AppQuitResult = { readonly ok: true } | { readonly ok: false; readonly code: 'cannot_quit' };

/**
 * `ctx.app`: whether this build can close itself, and the request to do so.
 * `canQuit` is true only on a desktop build outside Play; a browser export and
 * Play read false.
 */
export interface BehaviorApp {
  /**
   * True only on a desktop build outside Play.
   * @graphNode Can quit
   */
  readonly canQuit: boolean;
  /**
   * Request that the application quit after this step finishes and pending
   * saves settle. Calling it again in the same run returns `{ ok: true }` and
   * adds no second request. Outside a desktop build it records nothing and
   * returns `{ ok: false, code: 'cannot_quit' }`.
   * @graphNode skip returns an ok/code union that has no graph type yet
   */
  quit(): AppQuitResult;
  /**
   * Compile every shader of the game now, for the quality level drawn, instead of each when it is first seen: for a
   * title or loading screen. The page works through the list its export ships (and what this machine met beyond it
   * in earlier runs), on the browser's own threads; `ctx.stats.shaders` says how far it is, exactly. Asked once, it
   * also covers a quality level chosen later. In the editor's Play there is no list: it is ready at once.
   * @graphNode Compile all shaders
   */
  compileShaders(): void;
}

/**
 * `ctx.ui` — the project UI. Scripts publish view-model values
 * that UI documents bind to (`{ "bind": "hud.hp" }`, `{hud.hp}` in a text),
 * show and hide documents, and read the UI events of the step (clicks,
 * submits, focus changes: part of the input frame, so replays hold). The
 * game host draws the documents; the view model and the shown documents are
 * simulation state.
 *
 * In a game with several players a script on a player's character (or on
 * anything under it) publishes for that player alone, and shows and hides
 * what each player has in their own part of the screen (a document's
 * `perPlayer`) for them alone. Every other script does it for everybody, in
 * place of what any of them had there. A player without a value of their own
 * sees everybody's; `player.ui` is one player's from any script.
 */
export interface BehaviorUi {
  /**
   * Publish a value at a view-model path ("hud.hp", "party.0.name"): a number, text (≤ 1024), true/false, null, a list (≤ 256) or an object (≤ 64 keys). `false` for a bad path or value, or past the view model's 64 KiB.
   * @graphNode Set UI value
   */
  set(path: string, value: unknown): boolean;
  /**
   * The published value at a path (null when there is none).
   * @graphPure
   * @graphNode UI value
   */
  get(path: string): unknown;
  /**
   * Remove a path from the view model (`false` when it was not there).
   * @graphNode Clear UI value
   */
  clear(path: string): boolean;
  /**
   * Show a UI document (on top of its layer; `layer` and `modal` override the document's). `false` when there is no such document.
   * @graphNode Show UI
   * @graphLabel docId document
   */
  show(docId: string, options?: { layer?: number; modal?: boolean }): boolean;
  /**
   * Hide a shown UI document (`false` when it was not shown).
   * @graphNode Hide UI
   * @graphLabel docId document
   */
  hide(docId: string): boolean;
  /**
   * The document is shown.
   * @graphPure
   * @graphNode UI shown
   * @graphLabel docId document
   */
  isShown(docId: string): boolean;
  /**
   * Play a tween of a document (on a widget, or the whole document). Presentation only.
   * @graphNode Play UI tween
   * @graphLabel docId document
   */
  play(docId: string, tween: string, widgetId?: string): boolean;
  /**
   * Move the keyboard/gamepad focus to a widget of a shown document; `index` names the list item the widget is in (absent: the first such widget). `false` for an unknown document, a bad widget id or index.
   * @graphNode Focus UI widget
   * @graphLabel docId document
   * @graphLabel widgetId widget
   * @graphLabel index list item
   */
  focus(docId: string, widgetId: string, index?: number): boolean;
  /**
   * Set a text input's text (cut to its `maxLength`), shown at once, while the field is being typed in too (the caret goes to the end); it raises no change event. `index` names the list item the input is in. A password takes only `''` (clearing it). `false` for an unknown document, a bad widget id or index, or a text longer than 256 characters. Presentation only: not in the digest, and a replay sets it again.
   * @graphNode Set UI input text
   * @graphLabel docId document
   * @graphLabel widgetId widget
   * @graphLabel index list item
   */
  setText(docId: string, widgetId: string, text: string, index?: number): boolean;
  /**
   * Ask the host to fetch and decode UI texture assets ahead of use so screens open without pop-in or stylesheet churn. Returns `false` for a non-list, more than 64 entries, or an invalid asset id. Presentation only: not in the digest.
   * @graphNode skip takes a list of asset ids
   */
  preloadImages(assetIds: readonly string[]): boolean;
  /**
   * The view the UI is drawn over: its size in CSS px, its aspect (width / height) and the device pixels per CSS px. Read from the page each frame (not simulation state: a replay in another window reads that window's); 1280 × 720 at 1 until the page reported it.
   * @graphPure
   * @graphNode UI view
   */
  view(): BehaviorUiView;
  /**
   * The UI events of this step (clicks, submits, an input's changes, cancels and keys, drags and drops, focus changes, shows and hides), in order. One of a player's own document has their number as `player`; the scripts of the other players' characters do not get it.
   * @graphPure
   * @graphNode UI events
   */
  events(): readonly BehaviorUiEvent[];
  /**
   * The first UI event of this step with this name (a button's or an input's event), or null.
   * @graphPure
   * @graphNode UI event
   */
  event(name: string): BehaviorUiEvent | null;
}

/** A value of a dialogue variable or binding. */
export type DialogueVariableValue = number | string | boolean | null;

/** One dialogue event (seen by scripts in the step after it happened). */
export interface BehaviorDialogueEvent {
  /** start, lineStart, lineEnd, choice (options shown), chosen, signal, end. */
  readonly kind: 'start' | 'lineStart' | 'lineEnd' | 'choice' | 'chosen' | 'signal' | 'end';
  /** The conversation (the number `start` returned). */
  readonly conversation: number;
  readonly dialogueId: string;
  /** The node (a line, a choice, a signal; '' for start/end). */
  readonly nodeId: string;
  /** lineStart: the speaker id ('' for narration). */
  readonly speaker: string;
  /** lineStart: the line as shown (rich text); chosen: the option's text. */
  readonly text: string;
  /** signal: its name; end: why (end, stopped, loop). */
  readonly name: string;
  /** signal: its value. */
  readonly value: string;
  /** chosen: the option's index among those shown; else -1. */
  readonly index: number;
  /** The player it was held with, by number: the first one at the machine it was read at (1 in a game of one player; on an online game's server, where everybody's are heard, 0 when nobody is left of it). */
  readonly player: number;
}

/** The conversation now. */
export interface BehaviorDialogueState {
  readonly conversation: number;
  readonly dialogueId: string;
  readonly nodeId: string;
  /** line, choice, signal (waiting for resume), wait. */
  readonly kind: 'line' | 'choice' | 'signal' | 'wait';
  readonly speaker: string;
  /** The line as shown (rich text; '' when not on a line). */
  readonly text: string;
  /** Visible characters of the line so far, and in all. */
  readonly revealed: number;
  readonly total: number;
  /** The options shown, in order (a choice), as their texts. */
  readonly options: readonly string[];
}

/** One line (or a chosen option) in the backlog. */
export interface BehaviorDialogueHistoryEntry {
  readonly dialogueId: string;
  readonly nodeId: string;
  readonly speaker: string;
  /** The speaker's display name ('' for narration or a chosen option). */
  readonly name: string;
  readonly text: string;
  /** A line, or the option the player picked. */
  readonly choice: boolean;
}

/**
 * `ctx.dialogue` — conversations (dialogue graphs of the
 * project). A script starts one; the engine runs it in the simulation (the
 * typewriter reveal, voice clips on the voice bus with music and effects
 * ducked, auto-advance, skip-if-seen, choices, conditions and effects on the
 * dialogue variables) and shows it in the dialogue UI document. Player input
 * (advance, choose, skip, auto, backlog) arrives as input-frame entries, so
 * replays hold. Calls take effect at the end of the step; events are seen in
 * the next step.
 */
export interface BehaviorDialogue {
  /**
   * Start a conversation (at its Start, a named entry, or any node); bindings are values its lines and conditions read as $name. Returns the conversation number, or 0 (unknown dialogue, entry or node, or one is running).
   * @graphNode Start dialogue
   * @graphLabel dialogueId dialogue
   */
  start(dialogueId: string, options?: { entry?: string; node?: string; bindings?: Readonly<Record<string, DialogueVariableValue>> }): number;
  /**
   * End the running conversation.
   * @graphNode Stop dialogue
   */
  stop(): boolean;
  /**
   * A conversation is running (this one, when given).
   * @graphPure
   * @graphNode Dialogue running
   */
  isRunning(conversation?: number): boolean;
  /**
   * The conversation now (null when none).
   * @graphPure
   * @graphNode Dialogue state
   */
  current(): BehaviorDialogueState | null;
  /**
   * Advance: reveal the rest of the line, or go on after it.
   * @graphNode Advance dialogue
   */
  advance(): boolean;
  /**
   * Pick an option of the choice shown (0 = the first shown).
   * @graphNode Choose option
   */
  choose(index: number): boolean;
  /**
   * Continue after a Signal node that waits.
   * @graphNode Resume dialogue
   */
  resume(): boolean;
  /**
   * Skip lines already seen (until an unseen line or a choice).
   * @graphNode Set dialogue skip
   */
  setSkip(on: boolean): void;
  /**
   * The player's auto-advance (null: the project's setting).
   * @graphNode Set dialogue auto
   */
  setAuto(on: boolean | null): void;
  /**
   * The player's text speed in characters per second (0: whole lines at once; null: the project's setting).
   * @graphNode Set text speed
   */
  setTextSpeed(charsPerSecond: number | null): void;
  /**
   * The dialogue events of the previous step (line starts and ends, choices, picks, signals, starts and ends), in order.
   * @graphPure
   * @graphNode Dialogue events
   */
  events(): readonly BehaviorDialogueEvent[];
  /**
   * The first dialogue event of the previous step of this kind (and signal name), or null.
   * @graphPure
   * @graphNode Dialogue event
   */
  event(kind: 'start' | 'lineStart' | 'lineEnd' | 'choice' | 'chosen' | 'signal' | 'end', name?: string): BehaviorDialogueEvent | null;
  /**
   * A dialogue variable (null when unset).
   * @graphPure
   * @graphNode Dialogue variable
   */
  get(name: string): DialogueVariableValue;
  /**
   * Set a dialogue variable (conditions and effects read and write them); false for a bad name or value.
   * @graphNode Set dialogue variable
   */
  set(name: string, value: DialogueVariableValue): boolean;
  /**
   * Every dialogue variable.
   * @graphNode skip a map of values; use Dialogue variable
   */
  variables(): Readonly<Record<string, DialogueVariableValue>>;
  /**
   * The line (or option) was seen: "dialogueId/nodeId".
   * @graphPure
   * @graphNode Line seen
   */
  seen(key: string): boolean;
  /**
   * The backlog: the lines shown and options picked, oldest first.
   * @graphNode skip a list of records; UI documents bind dialogue.backlog
   */
  history(): readonly BehaviorDialogueHistoryEntry[];
}

/** One enter or exit of a game mode switch (`ctx.modes.events()`). */
export interface BehaviorModeEvent {
  /** enter (the mode became current) or exit (it ended). */
  readonly kind: 'enter' | 'exit';
  /** The mode entered or left. */
  readonly mode: string;
  /** The mode on the other side of the switch ('' at a run start). */
  readonly other: string;
}

/** How a switch looks (absent fields: the target mode's own transition, then the camera's blend). */
export interface BehaviorModeTransition {
  /** The camera blend into the mode's camera: cut, linear or eased. */
  blend?: 'cut' | 'linear' | 'eased';
  /** Seconds of the camera blend (0–30). */
  blendTime?: number;
  /** A UI document shown from the switch for `fadeTime` seconds (its show/hide tweens make the fade). */
  fade?: string;
  /** Seconds the fade document stays (0.05–10; default 0.5). */
  fadeTime?: number;
}

/**
 * `ctx.modes` — the project's game modes. A mode decides the
 * active input maps, the live camera, the UI documents shown and the behavior
 * groups that tick; a switch changes them together in one step, without a
 * scene load. `switch` applies at the next step boundary; the enter/exit
 * events are read in the step the switch applied (intent phase), like UI
 * events. A game without modes answers '' / false.
 */
export interface BehaviorModes {
  /**
   * The current game mode ('' when the project has none).
   * @graphPure
   * @graphNode Current mode
   */
  current(): string;
  /**
   * The mode before the current one ('' at the start of a run).
   * @graphPure
   * @graphNode Previous mode
   */
  previous(): string;
  /**
   * The current mode is this one.
   * @graphPure
   * @graphNode Mode is
   * @graphLabel modeId mode
   */
  is(modeId: string): boolean;
  /**
   * Switch to a game mode at the next step (its input maps, camera, UI documents and ticking groups together; no scene load). `false` for a mode the project does not have or a bad transition.
   * @graphNode Switch mode
   * @graphLabel modeId mode
   */
  switch(modeId: string, transition?: BehaviorModeTransition): boolean;
  /**
   * This step's enter and exit events (the step a switch applied in), in order.
   * @graphPure
   * @graphNode Mode events
   */
  events(): readonly BehaviorModeEvent[];
  /**
   * A mode was entered this step (this one, or any when empty).
   * @graphPure
   * @graphNode Mode entered
   * @graphLabel modeId mode
   */
  entered(modeId?: string): boolean;
  /**
   * A mode ended this step (this one, or any when empty).
   * @graphPure
   * @graphNode Mode exited
   * @graphLabel modeId mode
   */
  exited(modeId?: string): boolean;
  /**
   * Seconds since the current mode was entered.
   * @graphPure
   * @graphNode Time in mode
   */
  time(): number;
}

/**
 * `ctx.lifecycle` — the engine's run lifecycle: respawn the
 * character at a player spawn and restart the run. Winning, losing and what a
 * death means are the game's own rules (scripts); this is only the mechanism.
 */
export interface BehaviorLifecycle {
  /**
   * Move a player character (a controller's object: `entityId`, absent: this script's own character, else the first player's) to a player spawn and stop it, facing the spawn's Yaw when it has one — the active spawn, or the one named (which becomes the active one). Applied after this step's intent phase (a later phase: the next step). `false` without that character or for an unknown spawn.
   * @graphNode Respawn player
   * @graphLabel spawnId spawn
   * @graphLabel entityId player
   */
  respawn(spawnId?: string, entityId?: string): boolean;
  /**
   * Make a player spawn (an object with the Player spawn component) the one respawn uses.
   * @graphNode Set spawn point
   * @graphLabel spawnId spawn
   */
  setSpawn(spawnId: string): boolean;
  /**
   * The active player spawn ('' when there is none: respawn then uses where the player started).
   * @graphPure
   * @graphNode Spawn point
   */
  spawnPoint(): string;
  /**
   * Deprecated: the engine does not know what a run restart is. Restarts the run at the next step (scenes,
   * objects, scripts, cameras, UI and the start mode as at the start) and writes one Problems line per Play;
   * reload scenes with `ctx.scenes.reload` and reset what the game keeps itself.
   * @deprecated Use `ctx.scenes.reload(sceneId)`.
   * @graphNode Restart run (deprecated)
   */
  restart(): boolean;
}

/** One timeline event (seen in the step after it happened). */
export interface BehaviorTimelineEvent {
  /** started, ended or marker (a marker of the timeline was reached). */
  readonly kind: 'started' | 'ended' | 'marker';
  readonly handle: number;
  /** The timeline's id. */
  readonly timeline: string;
  /** marker: its name ('' otherwise). */
  readonly name: string;
  /** ended: finished, skipped or stopped ('' otherwise). */
  readonly reason: '' | 'finished' | 'skipped' | 'stopped';
  readonly stepIndex: number;
}

/**
 * `ctx.timeline` — play project timelines (sequences of camera
 * cuts, moves, animation, sound, dialogue, effects, signals, fades) as an
 * engine system in the simulation step. Calls take effect at the end of the
 * step; events (started, ended, marker) are seen in the next step, so a
 * script never waits: it reacts to the events or to the timeline's signals.
 */
export interface BehaviorTimeline {
  /**
   * Play a timeline, binding its slots to objects (`{ slot: entityId }`; unbound slots use the timeline's defaults). Returns its handle (0 when refused: no such timeline, or 8 already playing).
   * @graphNode Play timeline
   * @graphLabel timelineId timeline
   */
  play(timelineId: string, bindings?: Readonly<Record<string, string>>): number;
  /**
   * Pause a playing timeline (it holds its current state).
   * @graphNode Pause timeline
   */
  pause(handle: number): boolean;
  /**
   * Resume a paused timeline.
   * @graphNode Resume timeline
   */
  resume(handle: number): boolean;
  /**
   * Stop a timeline where it is (no end states: the sounds and effects it started stop, the cameras go back).
   * @graphNode Stop timeline
   */
  stop(handle: number): boolean;
  /**
   * Skip to the end: every track's end state at once (cameras, transforms, music, activation; remaining signals fire unless a key says drop).
   * @graphNode Skip timeline
   */
  skip(handle: number): boolean;
  /**
   * Jump to a time (seconds): the moves, fades and cameras there; keys in between do not fire.
   * @graphNode Seek timeline
   * @graphDefault seconds 0
   */
  seek(handle: number, seconds: number): boolean;
  /**
   * A play's state: playing, paused, waiting (for input or a dialogue), ended (recently), or null.
   * @graphPure
   * @graphNode Timeline state
   */
  state(handle: number): 'playing' | 'paused' | 'waiting' | 'ended' | null;
  /**
   * A play's time in seconds (counted in fixed steps).
   * @graphPure
   * @graphNode Timeline time
   */
  time(handle: number): number;
  /**
   * Whether any play of this timeline is running.
   * @graphPure
   * @graphNode Timeline playing
   * @graphLabel timelineId timeline
   */
  isPlaying(timelineId: string): boolean;
  /**
   * The timeline events of the previous step (started, ended, marker), in order.
   * @graphNode skip a list of records; the Timeline ended and Timeline marker nodes check one
   */
  events(): readonly BehaviorTimelineEvent[];
  /**
   * True in the step after a play ended (finished, skipped or stopped).
   * @graphPure
   * @graphNode Timeline ended
   */
  ended(handle: number): boolean;
  /**
   * True in the step after a marker with this name was reached (of the play `handle`, or of any play when 0).
   * @graphPure
   * @graphNode Timeline marker
   * @graphDefault handle 0
   */
  marker(name: string, handle?: number): boolean;
}

/**
 * `ctx.camera` — the virtual cameras (the `virtualCamera`
 * component): which is live, their rig values, shake and screen↔world
 * projection. Changes take effect at the end of the step (the camera brain
 * resolves the live camera after every script has run); reads and the
 * projection use the camera as resolved at the end of the previous step.
 * The projection uses normalized screen coordinates — x 0 (left) to 1
 * (right), y 0 (top) to 1 (bottom) — and the viewport aspect the host
 * reports.
 *
 * Where each player at the machine has their own picture
 * (`content.players.screen`), a script on a player's character (or anything
 * under it) changes and reads that player's view, and the coordinates are
 * those of their part of the screen; every other script changes all of them
 * and reads the first player's. `ctx.players.get(2).camera` is one player's
 * from anywhere.
 */
export interface BehaviorCamera {
  /**
   * Enable a virtual camera and bring it in front of the cameras of its priority (it goes live unless a higher priority is enabled). `false` when there is no such camera.
   * @graphNode Activate camera
   * @graphLabel cameraId camera
   */
  activate(cameraId: string, options?: CameraBlendOptions): boolean;
  /**
   * Disable a virtual camera (the view blends to the next one, or to the default pose when none is left).
   * @graphNode Deactivate camera
   * @graphLabel cameraId camera
   */
  deactivate(cameraId: string, options?: CameraBlendOptions): boolean;
  /**
   * Set a camera's priority (−1000–1000; the enabled camera with the highest is live).
   * @graphNode Set camera priority
   * @graphLabel cameraId camera
   */
  setPriority(cameraId: string, priority: number): boolean;
  /**
   * Point a camera at another target entity ('' for none).
   * @graphNode Set camera target
   * @graphLabel cameraId camera
   * @graphLabel entityId target
   */
  setTarget(cameraId: string, entityId: string): boolean;
  /**
   * Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset, how fast it turns (rotateSpeed: degrees a second at full input; pointerSpeed: degrees for 100 pixels of mouse movement), and a first person camera's lean (−1 left to 1 right; null gives it back to its lean action).
   * @graphNode Set camera rig
   * @graphLabel cameraId camera
   */
  set(
    cameraId: string,
    params: {
      distance?: number;
      yaw?: number;
      pitch?: number;
      progress?: number;
      railSpeed?: number;
      fovY?: number;
      letterbox?: number;
      point?: readonly number[];
      targetOffset?: readonly number[];
      rotateSpeed?: number;
      tiltSpeed?: number;
      pointerSpeed?: number;
      lean?: number | null;
    },
  ): boolean;
  /**
   * Turn a camera by whole steps (an orbit-a-point camera: its turn step; positive turns left).
   * @graphNode Turn camera
   * @graphLabel cameraId camera
   * @graphDefault steps 1
   */
  turn(cameraId: string, steps: number): boolean;
  /**
   * Shake the view: up to `amplitude` metres (and `rotation` degrees), `frequency` times a second (default 8), fading out over `seconds`. Seeded: the same run shakes the same way (`seed` picks another pattern).
   * @graphNode Shake camera
   * @graphDefault amplitude 0.2
   * @graphDefault seconds 0.5
   * @graphDefault frequency 8
   * @graphDefault rotation 0
   * @graphDefault seed 0
   */
  shake(amplitude: number, seconds: number, frequency?: number, rotation?: number, seed?: number): void;
  /**
   * Kick the view and let it swing back within `seconds` (default 0.3): a shot's recoil, a blow. `up`, `side` (to the right) and `roll` (tilted to the right) are degrees at its height, an eighth of the way in. Kicks add up. What a script aims through the view (`screenToRay`) goes where the kicked view looks. For a recoil the player has to pull back down, turn the camera itself too (`set` its pitch). `false` for a wrong argument.
   * @graphNode Kick camera
   * @graphDefault up 1
   * @graphDefault side 0
   * @graphDefault seconds 0.3
   * @graphDefault roll 0
   */
  kick(up: number, side?: number, seconds?: number, roll?: number): boolean;
  /**
   * Change see-through (each field optional; the rest stay as the project or an earlier call set them): what stands between the camera and a subject thins to a dither in a soft circle round it. Whether it is on is the live camera's choice (its occlusion mode) until a call names `enabled`, which then holds over every camera; `enabled: null` gives it back to the cameras. `subjects` are entity ids (as many as you like; the view fades round the nearest few); null or an empty list goes back to the live camera's target. Radius and softness are shares of the view's height and of the radius, maxFade stays below 1, depthMargin is metres nearer the camera than the subject's body along each pixel's own view ray, fadeTime seconds, padding the metres the camera-to-body volume is widened by when the subject's occluders are found (only what stands in that volume fades). Lasts until the next call or a new run. `false` (nothing changed) for a wrong argument.
   * @graphNode Set see-through
   * @graphDefault enabled true
   */
  setSeeThrough(params: { enabled?: boolean | null; subjects?: readonly string[] | null; radius?: number; softness?: number; maxFade?: number; depthMargin?: number; fadeTime?: number; padding?: number }): boolean;
  /**
   * The live virtual camera, or null while none is (the view holds the default pose).
   * @graphPure
   * @graphNode Live camera
   */
  live(): string | null;
  /**
   * A blend between two cameras is in progress.
   * @graphPure
   * @graphNode Camera blending
   */
  blending(): boolean;
  /**
   * A virtual camera's live rig values, or null when there is no such camera.
   * @graphPure
   * @graphNode Camera state
   * @graphLabel cameraId camera
   */
  get(cameraId: string): BehaviorCameraState | null;
  /**
   * Where a world point appears on screen (x, y 0–1 from the top left), how far in front of the camera it is, and whether it is in view.
   * @graphPure
   * @graphNode World to screen
   */
  worldToScreen(position: readonly number[]): { x: number; y: number; depth: number; onScreen: boolean };
  /**
   * The ray from the camera through a screen point (x, y 0–1 from the top left): its origin and unit direction.
   * @graphPure
   * @graphNode Screen to ray
   * @graphDefault x 0.5
   * @graphDefault y 0.5
   */
  screenToRay(x: number, y: number): { origin: readonly [number, number, number]; direction: readonly [number, number, number] };
}

/**
 * `ctx.sockets` — objects riding on named nodes (bones or any
 * node) of other objects' models. The simulation places an attached object
 * at the end of every step, after the animators, so it follows the target's
 * animation in Play, the worker and the export alike.
 */
export interface BehaviorSockets {
  /**
   * Attach an object to a node of the target's model, with an optional offset in the node's space (position [x, y, z], rotation quaternion [x, y, z, w], scale [x, y, z]). Without a target the object's own Socket component is used. False (and a warning in the play log) when refused: an unknown object, target or node, a loop, or a physics body.
   * @graphNode Attach to socket
   * @graphLabel entityId object
   * @graphLabel targetId target
   * @graphLabel node node
   */
  attach(entityId: string, targetId?: string, node?: string, position?: readonly number[], rotation?: readonly number[], scale?: readonly number[]): boolean;
  /**
   * Detach an object from its socket: it stays where the node left it (keepWorld, the default) or snaps back to its transform from before the attach. False when it was not attached.
   * @graphNode Detach from socket
   * @graphLabel entityId object
   * @graphDefault keepWorld true
   */
  detach(entityId: string, keepWorld?: boolean): boolean;
  /**
   * The socket an object rides on (the target object and the node's name), or null.
   * @graphPure
   * @graphNode Socket of
   * @graphLabel entityId object
   */
  attachedTo(entityId: string): { readonly target: string; readonly nodeName: string } | null;
  /**
   * A node's world position and rotation now (the target's model posed by its animator), or null when the target, its model or the node is missing — e.g. where a muzzle or a hand is.
   * @graphPure
   * @graphNode Node pose
   * @graphLabel targetId target
   * @graphLabel node node
   */
  nodePose(targetId: string, node: string): { readonly position: readonly [number, number, number]; readonly rotation: readonly [number, number, number, number] } | null;
}

/** `ctx.signals`. */
export interface BehaviorSignals {
  /**
   * Send a named signal; switches, doors and scripts see it in the next step.
   * @graphNode Emit signal
   * @graphLabel name signal
   */
  emit(name: string): void;
  /**
   * Emitted in the previous step (by a switch, a trigger or a script).
   * @graphPure
   * @graphNode Signal received
   * @graphLabel name signal
   */
  on(name: string): boolean;
}

/** `ctx.game`. */
export interface BehaviorGameState {
  /**
   * The current value of one of the run's counters (0 when it was never added to).
   * @graphPure
   * @graphNode Counter value
   * @graphLabel name counter
   */
  counter(name: string): number;
  /**
   * Add to one of the run's named counters; HUD documents read them (`$flow.counters.<name>`).
   * A name is a letter or _, then up to 31 letters, digits or _ (what a save keeps): any other
   * name is refused (false, one Problems line) and no counter changes.
   * @graphNode Add to counter
   * @graphLabel name counter
   * @graphDefault amount 1
   */
  add(name: string, amount: number): boolean;
  /**
   * A player character's health (a controller's object: `entityId`, absent: this script's own character, else the first player's), or null when it has none.
   * @graphPure
   * @graphNode Player health
   * @graphLabel entityId player
   */
  health(entityId?: string): { current: number; max: number } | null;
  /**
   * Show or hide an entity (and its children) until the next run; it still collides and triggers.
   * @graphNode Set visible
   * @graphDefault visible true
   */
  setVisible(entityId: string, visible: boolean): void;
}

/**
 * `ctx.health` — the health of any object with a Health
 * component. Changes apply at once (a later `get` in the same step sees them);
 * each is an event (`damaged`, `healed`, and `died` when it reaches 0) that
 * scripts owning the object read in the next step's `ctx.events` (all of them:
 * `events()`). What reaching 0 means is the game's rule: the engine only
 * reports it.
 */
export interface BehaviorHealth {
  /**
   * The object's health now, or null when it has no Health component.
   * @graphPure
   * @graphNode Health of
   * @graphLabel entityId object
   */
  get(entityId: string): { current: number; max: number } | null;
  /**
   * Take `amount` (> 0) from the object's health, not below 0 (a `damaged` event, and `died` when it reaches 0). `source` names what did it (an object id or any text). False without health, when it is already at 0, or for a bad amount.
   * @graphNode Damage
   * @graphLabel entityId object
   * @graphDefault amount 1
   */
  damage(entityId: string, amount: number, source?: string): boolean;
  /**
   * Give `amount` (> 0) back, not above its maximum (a `healed` event). False without health, at its maximum, or for a bad amount.
   * @graphNode Heal
   * @graphLabel entityId object
   * @graphDefault amount 1
   */
  heal(entityId: string, amount: number): boolean;
  /**
   * Every object's health events of the previous step (damaged, healed, died), in the order they happened.
   * @graphPure
   * @graphNode Health events
   */
  events(): readonly HealthEventRecord[];
}

/** `ctx.patrol` — objects with a Patrol component. */
export interface BehaviorPatrol {
  /**
   * The way a patroller walks now (a unit vector) and whether it walks at all; null for an object without a patrol.
   * @graphPure
   * @graphNode Patrol state
   * @graphLabel entityId object
   */
  get(entityId: string): { direction: readonly [number, number, number]; active: boolean } | null;
  /**
   * Stop a patroller where it is, or let it walk on. False for an object without a patrol.
   * @graphNode Set patrol active
   * @graphLabel entityId object
   * @graphDefault active true
   */
  setActive(entityId: string, active: boolean): boolean;
  /**
   * Turn a patroller around now (a `turned` event). False for an object without a patrol, or a waypoint loop (it only goes forward).
   * @graphNode Turn patroller
   * @graphLabel entityId object
   */
  turn(entityId: string): boolean;
}

/** `ctx.hitbox` — objects with a Hitbox component. */
export interface BehaviorHitbox {
  /**
   * Switch a hitbox off (it touches nothing: its contacts end) or on again. False for an object without a hitbox.
   * @graphNode Set hitbox active
   * @graphLabel entityId object
   * @graphDefault active true
   */
  setActive(entityId: string, active: boolean): boolean;
  /**
   * The objects a hitbox (or the character) touches now, sorted by id.
   * @graphPure
   * @graphNode Touching
   * @graphLabel entityId object
   */
  touching(entityId: string): readonly string[];
}

/** `ctx.collectible` — objects with a Collectible component. */
export interface BehaviorCollectible {
  /**
   * Whether a collectible has been collected (and not come back yet).
   * @graphPure
   * @graphNode Is collected
   * @graphLabel entityId object
   */
  collected(entityId: string): boolean;
  /**
   * Bring a collected collectible back now (shown, collectable again; a `restored` event). False when it is not collected.
   * @graphNode Restore collectible
   * @graphLabel entityId object
   */
  restore(entityId: string): boolean;
}

/** How an object with a physics body or a character body moves (`ctx.body.get`). */
export interface BodyMotion {
  /** m/s. */
  readonly velocity: readonly [number, number, number];
  /** rad/s about each world axis. */
  readonly spin: readonly [number, number, number];
  /** kg (its parts' included). */
  readonly weight: number;
  /** It came to rest: nothing moves it until something touches it (a person: nobody pushes it, and it stands where it belongs). */
  readonly asleep: boolean;
}

/**
 * `ctx.body` — the objects with a Physics body component (crates, barrels,
 * balls: what falls, rolls and is pushed), and those with a Character body
 * component (people and animals that can be bumped into). What a call does is
 * done at once; the body moves with it in the next physics step. Where a body
 * is, its object's transform says (`ctx.world`), and what it hits arrives as
 * `impact` events (`ctx.events`). An object with a physics body that a script
 * owns the transform of, or a timeline moves at the moment, is no loose body:
 * every call answers false or null.
 */
export interface BehaviorBody {
  /**
   * How an object with a physics body or a character body moves now, what it weighs and whether it is at rest, or null when it is neither.
   * @graphPure
   * @graphNode Body motion
   * @graphLabel entityId object
   */
  get(entityId: string): BodyMotion | null;
  /**
   * Push an object with a physics body by `impulse` [x, y, z] in kg·m/s (a 20 kg crate pushed with 100 goes 5 m/s faster), at the world point `at` (what is hit off its middle turns; absent: its middle). An impulse of 0 only wakes it. Somebody with a character body staggers with it and catches themselves (an adult pushed with 300 goes 4 m/s and stops after 1.8 m). False when it is neither, does not give way, stands over ground that is not loaded, or for a bad vector.
   * @graphNode Push body
   * @graphLabel entityId object
   */
  push(entityId: string, impulse: readonly [number, number, number], at?: readonly [number, number, number]): boolean;
  /**
   * Give an object with a physics body a velocity [x, y, z] (m/s), and a spin (rad/s about each world axis; absent: it keeps its own) — a throw. False when it is no loose body, stands over ground that is not loaded, or for a bad vector.
   * @graphNode Set body velocity
   * @graphLabel entityId object
   */
  setVelocity(entityId: string, velocity: readonly [number, number, number], spin?: readonly [number, number, number]): boolean;
  /**
   * Put an object with a physics body at `position` [x, y, z] (m, in the world), at rest, turned as `rotation` (a quaternion [x, y, z, w]; absent: as it is). False when it is no loose body or for a bad point.
   * @graphNode Place body at
   * @graphLabel entityId object
   */
  place(entityId: string, position: readonly [number, number, number], rotation?: readonly [number, number, number, number]): boolean;
  /**
   * Throw everything loose within `radius` metres away from a point — an explosion, a shock wave: objects with a physics body, people and animals with a character body, and player characters. `speed` (m/s) is what a thing of 100 kg right at the centre gets; it fades to nothing at `radius`, and lighter things fly faster, heavier ones slower. `lift` (0–1; absent: 0.3) is how much of the throw goes up, so that what stands on the ground flies instead of sliding. Walls do not shield. Answers what was thrown, by id.
   * @graphNode Blast
   * @graphLabel center centre
   * @graphDefault radius 5
   * @graphDefault speed 10
   */
  blast(center: readonly [number, number, number], radius: number, speed: number, lift?: number): readonly string[];
  /**
   * Switch bumping off for an object with a character body (one who lies on the ground or is carried: everybody walks through it, its collider is out of the way of rays from the next step on, and it does not walk back to where it belongs) or on again. A saved game keeps it. False for an object without a character body.
   * @graphNode Set body active
   * @graphLabel entityId object
   * @graphDefault active true
   */
  setActive(entityId: string, active: boolean): boolean;
}

/** `ctx.character` — the player characters (the objects with a Character controller; several in local co-op): push, place, walk, turn and switch them off and on. */
export interface BehaviorCharacter {
  /**
   * Add `velocity` [x, y, z] (m/s, each at most 100 either way) to a player character's velocity at its next move (`entityId`, absent: this script's own character, else the first player's) — a push, a launch, a knock back or a bounce; its own acceleration then brings it back to what the input asks. A positive y lifts it off the ground. Impulses in one step add up. False without that character or for a bad vector.
   * @graphNode Character impulse
   * @graphLabel velocity velocity
   * @graphLabel entityId player
   */
  impulse(velocity: readonly [number, number, number], entityId?: string): boolean;
  /**
   * Have a player character let go of the ledge or wall it holds, at its next move (`entityId`, absent: this script's own character, else the first player's): it falls from where it is, and holds nothing for a moment. A game's own rule for how long hands hold (stamina, a wet rope) calls it; what it holds is in `ctx.physics.characterState().parkour`. A character that holds nothing is not changed. False without that character.
   * @graphNode Let go of ledge
   * @graphLabel entityId player
   */
  letGo(entityId?: string): boolean;
  /**
   * Put a player character at `position` [x, y, z] (m; on a plane, its coordinate along the plane's normal is the plane's) from rest, facing `facing` degrees about +Y (0 faces +Z, 90 faces +X; absent: it keeps its way) — a `character_place` after this step's intent phase (called in a later phase: the next step's). It ends a walk under way. False without that character or for a bad point.
   * @graphNode Place character at
   * @graphLabel entityId player
   */
  place(position: readonly [number, number, number], facing?: number, entityId?: string): boolean;
  /**
   * Have a player character's own controller walk it to `position` (its acceleration, collisions, slopes and animator speed as with the player's input; the player's input does not move it meanwhile): on the ground plane (the mark's height is where the ground is). It slows down near the mark and arrives within `arrive` m (absent: 0.1), then turns to `facing` degrees if given. A walk that gets no closer for a second is blocked and ends there. Returns the walk's handle for `walkState` (0 when refused: no such character, a bad point). A new walk, a placement or `stop` ends the one under way.
   * @graphNode Walk character to
   * @graphLabel entityId player
   */
  walkTo(position: readonly [number, number, number], options?: CharacterWalkOptions): number;
  /**
   * A walk's state: walking, arrived, blocked (it got no closer), stopped (a new walk, a placement, `stop` or the end of its scene), or null for an unknown handle.
   * @graphPure
   * @graphNode Character walk state
   */
  walkState(handle: number): 'walking' | 'arrived' | 'blocked' | 'stopped' | null;
  /**
   * Stop a player character's walk where it is. False when it was not walking.
   * @graphNode Stop character walk
   * @graphLabel entityId player
   */
  stop(entityId?: string): boolean;
  /**
   * Turn a player character to `facing` degrees about +Y (0 faces +Z, 90 faces +X) at its controller's turn speed. False without that character.
   * @graphNode Turn character
   * @graphLabel entityId player
   */
  turn(facing: number, entityId?: string): boolean;
  /**
   * Switch a player character's controller off (it stays where it is: no input, no gravity — a cutscene, a dialogue) or back on; a `character_enable`. Lasts until changed or the run restarts. False without that character.
   * @graphNode Enable character control
   * @graphLabel entityId player
   */
  setEnabled(enabled: boolean, entityId?: string): boolean;
  /**
   * Put a player character in a stance its controller has — standing, crouched or lying down — as if its input had switched it on: it lasts until its stance keys, a jump or another call changes it (a stance key held meanwhile counts again once it was let go). It gets up only where it has room; until then it stays low and keeps trying. `ctx.physics.characterState` reads its stance and height. False without that character, or for a stance its controller does not have.
   * @graphNode Set character stance
   * @graphLabel entityId player
   */
  setStance(stance: 'stand' | 'crouch' | 'prone', entityId?: string): boolean;
  /**
   * Lock a player character (`entityId`, absent or null: this script's own character, else the first player's) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }` — or free it (null), at the next step boundary: it snaps onto the plane and from then on walks, jumps and is pushed only along it; freed, it moves in all three axes again from where it is. The same as `ctx.physics.setPlane` on its object. Lasts until changed or the run restarts. False without that character, a 3D world or for a bad plane.
   * @graphNode Set character plane
   * @graphLabel entityId player
   * @graphDefault axis z
   */
  setPlane(entityId: string | null | undefined, plane: { axis: 'x' | 'z'; origin: number } | null): boolean;
}

/** `ctx.character.walkTo`'s options. */
export interface CharacterWalkOptions {
  /** At the run speed. */
  run?: boolean;
  /** How near the mark counts as arrived (m, 0.01–100; absent: 0.1). */
  arrive?: number;
  /** Degrees about +Y to face once arrived (absent: as it walked in). */
  facing?: number;
  /** The player controller's object (absent: this script's own character, else the first player's). */
  entityId?: string;
}

/**
 * A look override (`ctx.look.set`): an emissive glow and a tint
 * multiplied into the object's own colour, on every mesh under the object.
 */
export interface BehaviorLookValue {
  /** The glow colour ('#rrggbb'). */
  emissive?: string;
  /** How strongly it glows (0–4; absent with a glow colour: 1). */
  emissiveIntensity?: number;
  /** A colour ('#rrggbb') multiplied into the object's own colour. */
  tint?: string;
}

/** `ctx.look` — per-object look overrides the renderer applies (both renderers). */
export interface BehaviorLook {
  /**
   * Give an object (and every mesh under it) a look override — a glow (emissive colour and intensity) and/or a tint — replacing any it had, until cleared or a new run. False for an object not loaded or a bad value.
   * @graphNode Set look
   * @graphLabel entityId object
   */
  set(entityId: string, look: BehaviorLookValue): boolean;
  /**
   * Give an object its own look back. False when it had no override.
   * @graphNode Clear look
   * @graphLabel entityId object
   */
  clear(entityId: string): boolean;
  /**
   * The object's look override now, or null when it has none.
   * @graphPure
   * @graphNode Look of
   * @graphLabel entityId object
   */
  get(entityId: string): BehaviorLookValue | null;
}

/** One entity's animator, as a script sees it: the states of its model's clips, or of its sprite's animations. */
export interface BehaviorAnimatorHandle {
  /**
   * Set a float/int/bool parameter; false for an unknown name or a wrong type.
   * @graphNode Set animator parameter
   * @graphLabel name parameter
   */
  set(name: string, value: number | boolean): boolean;
  /**
   * Set a trigger (it resets when a transition uses it).
   * @graphNode Set animator trigger
   * @graphLabel name trigger
   */
  trigger(name: string): boolean;
  /**
   * A parameter's value (undefined for an unknown name).
   * @graphPure
   * @graphNode Animator parameter
   * @graphLabel name parameter
   */
  get(name: string): number | boolean | undefined;
  /**
   * The current state's name (of the base layer, or of override layer `layer` — 1 is the first).
   * @graphPure
   * @graphNode Animator state
   */
  state(layer?: number): string;
  /**
   * Go to a state by name over `fade` seconds (0: at once; a sprite's states always change at once), on layer `layer` (0: the base layer, 1 the first override layer), the state starting at normalized time `time` (0–1 of its length; 0: its beginning). False for an unknown state or layer, or a time below 0.
   * @graphNode Play animator state
   * @graphLabel state state
   */
  play(state: string, fade?: number, layer?: number, time?: number): boolean;
  /**
   * The object the look-at constraint turns the head toward (its origin), or null for nothing (the head turns back at its turn speed). False when the animator has no look-at.
   * @graphNode Set look target
   * @graphLabel targetId target
   */
  setLookTarget(targetId: string | null): boolean;
  /**
   * A world point [x, y, z] the look-at constraint turns the head toward (in place of a target object). False when the animator has no look-at or the point is not three finite numbers.
   * @graphNode Set look point
   */
  setLookPoint(point: readonly [number, number, number]): boolean;
  /**
   * The look-at constraint's weight (0–1; 0: the clip pose alone — the head turns back at its turn speed). False when the animator has no look-at or the weight is outside 0–1.
   * @graphNode Set look weight
   * @graphDefault weight 1
   */
  setLookWeight(weight: number): boolean;
  /**
   * Set this animator's playback speed (× every clip and crossfade; 1 as authored, 0.5 half speed, 0 holds the pose; 0–10). False for a value outside 0–10.
   * @graphNode Set animation speed
   * @graphDefault speed 1
   */
  setSpeed(speed: number): boolean;
  /**
   * This animator's playback speed.
   * @graphPure
   * @graphNode Animation speed
   */
  speed(): number;
  /**
   * Set a morph target's weight (0–1) by its name in the model (over the controller's parameter binding of that target, if any).
   * @graphNode Set morph weight
   * @graphLabel name morph target
   */
  setMorph(name: string, weight: number): boolean;
  /**
   * A morph target's weight now (0 when nothing sets it).
   * @graphPure
   * @graphNode Morph weight
   * @graphLabel name morph target
   */
  morph(name: string): number;
}

export interface BehaviorAnimatorControl {
  /** The entity's animator, or null when it has none (or is not loaded). */
  of(entityId: string): BehaviorAnimatorHandle | null;
  /** The entity's sprite, or null when it has none (or is not loaded). */
  sprite(entityId: string): BehaviorSpriteHandle | null;
}

/**
 * A sprite's playback (`ctx.sprite(id)`): the animations of its sprite sheet,
 * which way the figure faces, and the sheet itself. Its colours are fields of
 * its component (`ctx.entity(id).set('sprite', { tint })`). Where the object
 * has an animator, its states say what plays (`ctx.animator(id)`): `play`,
 * `queue`, `stop`, `show` and `setSpeed` then change nothing (a warning once,
 * false); turning the figure and changing its sheet stay.
 */
export interface BehaviorSpriteHandle {
  /**
   * Play an animation of its sheet from the start. The one that plays already goes on, unless `restart` starts it again. Without a name it goes on where it was held, or starts again when it had ended. What waited in the queue goes. False when the sheet has no such animation: the picture stays.
   * @graphNode Play sprite animation
   * @graphLabel name animation
   */
  play(name?: string, restart?: boolean): boolean;
  /**
   * Play an animation when the one that plays now reaches its end (a looping one: the end of this round), after those that wait already; at once while nothing plays. False when the sheet has no such animation.
   * @graphNode Queue sprite animation
   * @graphLabel name animation
   */
  queue(name: string): boolean;
  /**
   * Hold the picture it shows. `play()` goes on from there.
   * @graphNode Hold sprite picture
   */
  stop(): void;
  /**
   * Show one frame of its sheet instead of an animation, until one is played (an item's picture, a lever's other side).
   * @graphNode Show sprite frame
   * @graphLabel frame frame
   */
  show(frame: string): boolean;
  /**
   * Set the playback speed: 1 as the sheet has it, 0 holds the picture. False for a value outside 0–10.
   * @graphNode Set sprite speed
   * @graphDefault speed 1
   */
  setSpeed(speed: number): boolean;
  /**
   * The playback speed.
   * @graphPure
   * @graphNode Sprite speed
   */
  speed(): number;
  /**
   * Where the figure faces: `object` (as its object is turned), `movement` (the way it last moved), or one side every view sees: `front`, `front-right`, `right`, `back-right`, `back`, `back-left`, `left`, `front-left`. False for another word.
   * @graphNode Set sprite direction
   */
  setDirection(direction: string): boolean;
  /**
   * Turn the figure to a direction on the ground (world x and z, any length), until `setDirection` says otherwise. Every view shows the side it then sees. False for 0, 0.
   * @graphNode Turn sprite to
   */
  face(x: number, z: number): boolean;
  /**
   * Show another sprite sheet (another costume): it goes on in the animation of the same name, else at the start of that sheet's first. False when the game has no such sheet.
   * @graphNode Set sprite sheet
   * @graphLabel sheetId sheet
   */
  setSheet(sheetId: string): boolean;
  /**
   * The id of the sprite sheet it shows.
   * @graphPure
   * @graphNode Sprite sheet
   */
  sheet(): string;
  /**
   * The name of its animation ("" while it shows one frame).
   * @graphPure
   * @graphNode Sprite animation
   */
  animation(): string;
  /**
   * Which step of its animation shows, from 0.
   * @graphPure
   * @graphNode Sprite step
   */
  step(): number;
  /**
   * Seconds into its animation, as at speed 1.
   * @graphPure
   * @graphNode Sprite time
   */
  time(): number;
  /**
   * Whether its animation plays: false once one that does not loop has reached its end, while it is held, and while one frame shows.
   * @graphPure
   * @graphNode Sprite playing
   */
  playing(): boolean;
}

/** An event an animator's clip or a sprite's animation passed. */
export interface AnimatorEventRecord {
  readonly entityId: string;
  readonly name: string;
  /** The clip's name, or the sprite's animation. */
  readonly clip: string;
  /** The step in which it was passed. */
  readonly stepIndex: number;
}

/**
 * What a behavior script can ask about tags (`ctx.tags`, in
 * `instantiate` and every `step`). Built once when the scene loads from the
 * effective masks (own mask OR every folder above's); calls never allocate
 * per frame beyond the first query of a given mask.
 */
export interface BehaviorTagQuery {
  /**
   * The mask of the named tags (names ignore case). Throws on an unknown name.
   * @graphPure
   * @graphNode Tag mask
   * @graphLabel names tags (comma separated)
   */
  mask(...names: string[]): number;
  /**
   * The entity's effective tag mask (0 for an unknown entity).
   * @graphPure
   * @graphNode Tags of
   */
  of(entityId: string): number;
  /**
   * Whether the entity carries any (default) or all of the mask's bits.
   * @graphPure
   * @graphNode Has tags
   */
  has(entityId: string, mask: number, match?: 'any' | 'all'): boolean;
  /**
   * The entities carrying any (default) or all of the mask's bits, in scene order.
   * @graphPure
   * @graphNode Find by tags
   */
  query(mask: number, match?: 'any' | 'all'): readonly string[];
}