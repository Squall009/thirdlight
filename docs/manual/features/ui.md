# UI documents

HUDs, menus and screens drawn as UI documents, and the UI document
editor. Step by step: [the UI documents guide](../guides/ui-documents.md);
every widget field: [UI documents](../reference/ui.md).

## Project UI (UI documents)

Projects draw their own HUDs, menus and screens as UI documents: JSON widget
trees stored in the project (`setUiDocument`, `setUiTheme` through MCP, or the
visual editor below). The game host draws them over the view in Play and in
exported games.

- Widgets: panel (anchors, pivot, offset, size or stretch), stack, grid, list
  (repeats a template for a bound array), text (rich text `[b] [i]
  [color=#…] [size=N] [icon=name]`, `{path}` values), image (texture,
  9-slice, or a save slot's picture: `saveSlot`; `rect: [x, y, w, h]` or a binding to one shows one region of
  the texture, such as an atlas cell, with `fit` taking the region's aspect: the same rule as an icon's `rect`, not
  with `slice`, `tint` or `saveSlot`, and a bound value that is no rect draws nothing), bar (linear or radial), button, text input (`password: true`
  masks it and binds no value: the text reaches the scripts once, in the step of its submit event, `secret: true`;
  recordings, observations, diagnostics and saves keep its length only, so send it with `{ secret: true }` and keep
  it out of script state). Styles and themes are
  data (colours, project fonts, padding, borders, 9-slice backgrounds, hover /
  focus / pressed / disabled variants); tweens fade, slide, scale or "stamp".
- Scripts: `ctx.ui.set('hud.hp', 3)` publishes values the documents bind to
  (`{ "bind": "hud.hp" }`); `ctx.ui.show/hide` shows documents (layers,
  modal); `ctx.ui.events()` / `ctx.ui.event('buy')` read clicks, submits, an
  input's changes, cancels and keys, drags and drops, and focus changes — they arrive on the next
  input frame, so replays hold.
- Forms: a text input's `onChange` runs when its text changes (typed, deleted, pasted, the pad keyboard): at most
  once a frame with the latest text, and always before the field's submit, cancel or blur, so the last text is never
  lost; an event action carries the text (`{kind: 'change', name, value}`). `onCancel` runs on Escape in the field,
  or when its pad keyboard closes without Done (a blur is no cancel, and Escape in a field does not run the
  document's cancel). `keys: ["ArrowUp", "Tab"]` (up to 8 of the arrows, Tab, PageUp/PageDown, Home, End, F1–F12)
  passes those keys on as `{kind: 'key', value: code}` events, at most one a key a frame, and the page does not act
  on them (Tab stays in the field). A password's change and cancel events carry `length`, never the text. A button
  submits a form with `{do: "submit", input: "<id>"}` actions (an input of the same document with an `onSubmit`; in
  a list, the same item's first): each runs that input's submit as Enter would, the focus staying where it is, so a
  "Log in" button with two actions gives the account's submit and the password's (once, secret), in order.
- A bound `value` fills its input when the document is built, and afterwards only when the bound value itself
  changes while the player is not typing in the field: text the player typed stays when they click elsewhere. A
  script that mirrors the change events into the bound value may see its last mirrored value written once more just
  after the field lets go (one stale frame; accepted). A script that does not mirror clears or sets the field with
  `ctx.ui.setText(doc, widget, text, index?)`: shown at once, while the field is typed in too (the caret goes to the
  end), cut to its `maxLength`, raising no change event; a password takes only `''` (anything else is not set and
  puts one line in Problems). It is presentation: not in the digest, and a replay sets it again.
- Clipping and scrolling: `clip: true` on a panel, stack, grid or list draws its children only inside its box, and
  the pointer and `tl_game_observe` see only that part (a button scrolled out of the box is not clicked and not
  listed; one half out is listed cut to the box). A clipped stack or list scrolls: `scroll` (px, a number or a
  binding) from its start, or with `stickToEnd: true` back from its end (0 or absent: the end shows, and stays shown
  as items arrive, as a chat log). The host holds the value inside the content. Focus moved into it by keys, a pad
  or a script scrolls it just enough to show the focused child, and it stays there until the bound value changes.
  There is no wheel scrolling: a game pages with its own keys or buttons and sets the value.
- Drag and drop: `draggable: true` and `dropTarget: true` (any widget with an `id`, a list template's too; off while
  `enabled` is false). A pointer press on a draggable widget (or inside one) that moves a few px raises
  `{kind: 'dragstart', widget, index?}` and a ghost (a copy of the widget that takes no pointer) follows the pointer;
  the release over a drop target of the same document, found by the same hit list a click uses (a clipped box cuts
  it), raises `{kind: 'drop', widget, index?, from: {widget, index?}}` (the target, and where it came from), and
  anywhere else (outside, a disabled target, back on itself) `{kind: 'dragcancel', widget, index?}` naming the
  dragged one. Nothing is sent while it moves. A press and release without moving stays a click; a drag is never
  one. There is no gamepad drag: a pad game keeps its own pick and put. An input exercise drives it with pointer
  frames (a press, moves, a release). The ghost's look in browsers is unverified (no picture taken).
- Keyboard and gamepad move the focus (spatial or explicit `nav`), Enter / pad
  A presses, Backspace / pad B runs the document's cancel action; the mouse
  hovers and clicks. The mouse takes the focus only when it has moved: a menu that opens under a resting mouse
  leaves the focus with the pad. A menu press belongs to the document focused when it went down: one made while no document had
  the focus (a walk's stick, an A held as a dialogue opens) never acts in the document that opens after it.
- A text field typing holds the game's keys; when it lets the focus go (Enter, Escape, a script or the pad moving
  the focus, the field hidden or removed) the keyboard goes back to the game with no click.
- A pad keyboard: a text input used from a gamepad (A on the focused field while a pad was the device used last)
  opens the engine's on-screen keyboard in the field's document. The D-pad or the left stick moves over the keys, A
  types the key, B deletes (on an empty field it closes the keyboard and nothing is submitted), X shifts, Y types a
  space and Start is done (the field's submit, as Enter). Its hints show the buttons as the pad used last draws them.
  The text goes into the field as typing does (its `maxLength` holds); a password stays masked and keeps its
  guarantees. While it is open the pad that types is held out of the game's input (its buttons, sticks and triggers
  read at rest; other pads play on), and after it closes a button still held stays released until let go. The keys
  are not widgets: no key is in `tl_game_observe`'s elements, moving over them sends no focus event, and the
  observation says only that the keyboard is open (`ui.keyboard: {doc, widget}`). It is styled by the document's or
  its theme's styles named `keyboard` (the panel) and `keyboardKey` (each key; `focus` is the key under the cursor)
  when they exist. `keyboard: "off"` on an input leaves pad typing to the game. In browsers the look is unverified
  on a real pad. A focused document can switch the input to its action
  map (`actionMap: "ui"`: the character does not move while a menu is open).
- World-anchored widgets follow an entity or a point, clamped to the screen
  edge with an indicator when off screen.
- The game shell (`setShell`) shows documents as the title, pause,
  settings, controls, save and load screens and as HUDs; their buttons use
  engine actions (resume, quit to title, save, load, a setting, the engine's
  [graphics menu](graphics-settings.md)…).
- Fonts (TTF, OTF, WOFF2, WOFF) import as `font` assets and are used by name
  in a style's `font`.
- Bound size and gauge angle: each axis of a widget's `size`
  may be `{ "bind": "path" }` — the px number the view model holds (anything
  else sizes that axis to its content; a stretched axis keeps its stretch) —
  and a radial bar's `startAngle` may be bound the same way. In the UI editor,
  type a path into the size field's w or h box, or tick "bind" by Start angle.
- Bindable placement: each axis of `offset`, `opacity` (0–1, multiplied
  with the style's and a fade, like Unity's CanvasGroup alpha) and
  `rotation` (degrees about the pivot, ±3,600) may be a number or
  `{ "bind": "path" }`.
- Scale with the view (`scale {reference: [w, h], mode}`): `fit`, `width`,
  `height`, `cover` (fills the view, cropping the reference) or `expand`
  (fits the reference and grows the box to the view's shape, Unity's
  CanvasScaler expand). `ctx.ui.view()` and `$flow.view` read the view the
  UI is drawn over, `{width, height, aspect, pixelRatio}` (presentation: not
  in the digest or a save; 1280 × 720 at 1 until the host reports one).
- Lists keep their item widgets (and the focus) when only the items' values
  change: by index, or by one field of each item named in `itemKey`; a
  focused item that goes passes the focus to the item now at its index.
  `ctx.ui.focus(doc, widget, index)` focuses a list's item.
- Sounds: `sounds {click, hover, focus}` (audio assets) on a widget, a style
  (its base) and the document (the default for every widget that takes the
  pointer or the focus), played on the `ui` bus. Click plays on any use
  (engine actions too), hover when the pointer comes over an enabled widget,
  focus when the keyboard, a gamepad or a script moves the focus.
- A shell screen may let scripts run under it: `shell.simulate {title:
  "scripts"}` (Game shell → *While shown*) steps the scripts outside behavior
  groups while physics and grouped scripts hold (default `pause`).
- Engine limits: 48 KiB and 512 widgets per document (a document is saved
  in one 64 KiB command), a 64 KiB view model; as many documents and themes
  as the project needs.

### Several players at one machine

In a game of [several players](players.md) a document is there once, over the
whole screen, or once for each player in their part of it. **One per player**
(in the document's settings; `perPlayer`) says which. As long as nothing is
set, a document whose buttons and fields somebody can use is there once, and
on a split screen one that only shows something (a HUD, a prompt) is each
player's.

- **Values.** A script on a player's character publishes for that player
  alone: `ctx.ui.set('hud.hp', hp)` in the character's script gives everybody
  their own health bar, without a change. A script anywhere else publishes
  for everybody. A player without a value of their own sees everybody's, and a
  value set for everybody replaces the ones they had.
- **Showing.** `show`, `hide`, `play`, `focus` and `setText` go the same way
  for a document each player has. One that is there once opens for everybody,
  whoever's script shows it.
- **From anywhere.** `ctx.players.get(2)?.ui.set('hud.message', 'Behind you')`
  is for one player. In a game without player settings the one player's `ui`
  is `ctx.ui`, so a script that serves both kinds needs no two ways.
- **Events** say who did it: `event.player` is a player's number. What a
  player does in a document of their own reaches the scripts on their
  character and those that are on nobody's; what anybody does in a document
  over the whole screen reaches all of them.
- **Menu buttons.** Each player moves through their own documents on their
  own device, so one can look through a bag while the others play on. A
  document over the whole screen (the pause menu) comes first, and whoever
  presses drives it.
- **In their own corner.** A HUD made for the top left corner is in the top
  left corner of every part, so with four players two of them have theirs in
  the middle of the screen. With **Mirror by its side** (`mirror`) it hangs
  from the right in a part at the right of the screen and from the bottom in
  one at the bottom: everybody's is in the corner next to them. Only where
  things hang changes; a stack or a panel with a size is the same inside.
- **On a screen that joins and splits** each player's documents stay in the
  parts set for that many players, whether they share a picture or not. What
  hangs over an object goes to the picture that shows the object; where
  several players' documents show the same thing over it in one picture, it is
  there once.
- **The engine's values** are each player's own as well: the button names in
  `$flow.prompts` are those of their gamepad, `$flow.view` is their part of
  the screen, and what is made for one player's character (a health bar, a
  name over the head) shows each player their own. In a document over the
  whole screen it is about that character, and nothing hangs over one whose
  player is away. `$flow.player` is who the part belongs to (`player`: their
  number, `name`, `health`), and `$flow.players` everybody who plays.

### The UI document editor

- The project window lists the UI documents and themes (`t:ui`, `t:uitheme`):
  Create → **UI document** / **UI theme**, rename in the editor's header,
  delete from the Inspector, double-click to open.
- A document opens in the editor window as a **UI: <name>** tab. Left: the widget hierarchy (add a
  widget of any type into the selected container, delete, move up/down,
  duplicate, move into another container — or drag a row onto a container).
  Centre: the live preview — the same game-host code Play uses — at 16:9, 4:3,
  21:9, portrait or the document's reference size, with a safe-area frame.
  Click selects; drag an anchored widget to move it, drag a grip to resize;
  it snaps to the parent's and siblings' edges and centres or to the grid
  (hold Alt to drag freely). Arrow keys nudge (Shift: 10 px), Delete removes,
  Ctrl+D duplicates.
- Right: the Inspector. **Widget**: anchor presets (they keep the widget where
  it is; Alt-click moves it onto the anchor), layout, container settings,
  text, image / 9-slice, bar, list, input, bindings (a value or a view-model
  path), styles, an own style, click / submit / focus actions, navigation and
  a world anchor. **Document**: its settings, cancel action, own styles,
  tweens (with a play button) and icons. **Theme**: the document's theme
  styles beside the preview (the **UI theme** tab edits a theme on its own).
  **Mock values**: a JSON object of view-model values (as scripts would set
  with `ctx.ui.set`) that the preview's bound bars, lists and texts show;
  "Fill from bindings" adds a sample for every bound path. Mock values stay
  in this browser; they are not project data.
- Every change is one command with undo/redo; a drag is one command when you
  let go.
- **Game shell** (Project Settings → Game shell) picks the UI documents shown as the title,
  pause, settings, controls, save and load screens and as HUDs.
