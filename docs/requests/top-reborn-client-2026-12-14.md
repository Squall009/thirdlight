# Thirdlight → TOP Reborn Client: answers (2026-12-14)

The engine's answers to the client's `docs/engine-gap.md` rows U5–U10 and T1, filed 2026-12-12. Built in fix batch 6
(`docs/briefs/fixes-6.md`, branch `fixes-6`; it reaches main and production after the batch's check and merge). The
fields and events below went to an independent reviewer before they were built; its rules are binding and some are
ones you will notice (marked **Rule**). Thirdlight never edits the client's repo; the client updates its own table
after its own check. Every item has unit tests at its boundary (the real game host, the input exercise's relay and the
runtime on a page model; counts and values, never times); nothing below was run in the client's project or a browser
unless it says so, so "unverified" marks what only a browser or your files show.

## U5 — forms: check, then close

- **Input fields** (all optional, no format step): `onChange` and `onCancel` (`UiAction | UiAction[]`, as `onSubmit`);
  `keys: string[]` (1–8 `KeyboardEvent.code` values of `UI_INPUT_KEY_CODES`: the arrows, Tab, PageUp/PageDown, Home,
  End, F1–F12; character keys, Enter and Escape are refused; a listed key is not acted on by the page).
- **Events:** `change` (`name` the action's, `value` the text), `cancel` (the same), `key` (`name` `''`, `value` the
  code), in the one `UiEventKind`. **Rule:** `change` is coalesced, at most one a field a host frame with the latest
  text, and always sent before that field's `cancel`, `submit` or blur; a refused one is sent again. `key`: at most one
  a code a frame. **Rule:** `cancel` comes from Esc in the field or the pad keyboard closed without Done, **not from a
  blur**, and Esc in a field does not run the document's `onCancel`.
- **Passwords. Rule:** a password's `change` and `cancel` carry `length` (0–256) and no `value`, as queued, in frames
  and as scripts read them; its text reaches scripts only in its `submit` (`secret: true`, that step only).
- **Submit action:** `{do: 'submit', input: '<id>'}` submits a named input of the same document that has `onSubmit`
  (in a list, the same item's first) through Enter's path, the focus staying: a "Log in" button with two actions gives
  two `submit` events in action order, the password's once and secret.
- **`ctx.ui.setText(doc, widget, text, index?)` → boolean** (graph node "Set UI input text"): shown at once, while the
  field is typed in too (caret to the end), cut to `maxLength`, raising no `change`. A password takes only `''`
  (anything else is not set, one Problems line without the text).
- **Refill:** a bound `value` fills the field when built, then only when the bound value itself changes while nobody
  types in it: typed text survives focus moving away and back. **Rule:** a script that mirrors `change` into the
  bound value may see its last mirrored value written once more just after the field lets go (one stale frame,
  accepted); a script that does not mirror clears the field with `setText`.
- **Typing in tests:** a relay or `tl_playtest` frame takes `text` (≤ 256 characters), typed into the focused field
  through the pad keyboard's write path. **Rule:** the typed text is never recorded: recordings hold only the events it
  makes, results, traces and logs report `typed: <n>`; a frame typing with no field focused is a reported no-op
  (`relay_text_unfocused`).
- **Unverified:** typing, Esc and the listed keys in a real browser (proven on a page model that moves focus and
  delivers keys as a browser does).

## U6 — seams: check, then close

9-sliced images (style `backgroundImage` + `slice`, image widget `slice`) are drawn into a canvas at the widget's
device size (one shared cache, `UI_SLICE_CANVAS_MAX_BYTES` 64 MiB, keyed by image, slice and device size), so slice
edges no longer fall between device pixels. Layout, hover/focus/pressed states, hit and observed rects are unchanged
(CSS `zoom` was tried first and still seamed). Pictures opened in Chromium at UI scale 0.8, 1, 1.25 and 1.5 × DPR 1
and 1.25: no seams; a widget whose own edge sits on a fractional device pixel shows one half-tone outer row. **Limit:**
a bar's fill (its width moves with the value) is still a CSS 9-slice. **Unverified:** your HUD art.

## U7 — clip and scroll: check, then close

- `clip: true` on a panel, stack, grid or list: children drawn only inside its box. **The pointer's hit list and
  `tl_game_observe`'s element rects are cut to it:** a button scrolled out is neither clicked nor listed; one half out
  is listed cut to the box.
- A clipped stack or list: `scroll?: number | {bind}` (px of the document from the start, 0–16,384) and
  `stickToEnd?: true` (`scroll` counts back from the end; 0 or absent shows the end and keeps the newest item in view
  as items arrive). Both need `clip: true` (refused otherwise). Native scrolling (`overflow: hidden` +
  `scrollTop`/`scrollLeft`); the host holds the value inside the content. A `row` scrolls along x, others along y.
- Focus moved by keys, a pad or a script scrolls the focused child just into view (minimal move); that position holds
  until the bound value changes. The document's first focus stays in view.
- **Limits:** no wheel scrolling (a game pages with its own keys or buttons and sets `scroll`). **Unverified:** the
  drawing in a browser (proven on a page model with column and grid layout: your acceptance cases, a 300×100 log of
  30 px lines at its end and a menu brought into view by focus moves, are tests).

## U8 — master and voice volumes: check, then close

Settings fields bound to `engine: 'master'` or `'voice'` (0–1, next to music, sfx, ui) are applied by the shell; the
heard master is the player's master × the scripts' (`ctx.audio.setBusVolume('master', v, seconds?)`,
`busVolume('master')`), 0 while muted. The audio observation's `buses` reports `master`. **Unverified:** heard.

## U9 — drag and drop: check, then close

- `draggable?: true` and `dropTarget?: true` on any widget with an `id` (a list template's too); not bindable; off
  while `enabled` is false.
- A press on a draggable widget (or inside one) moved `UI_DRAG_THRESHOLD_PX` (6 px of the view) raises `dragstart`
  (`widget`, `index?`: the dragged one) and a ghost (a copy of its element that takes no pointer) follows the pointer.
  The release finds its target by the same hit list a click uses (clipped boxes cut it): a drop target of the same
  document raises `drop` (`widget`, `index?`: the target; `from: {widget, index?}`: the dragged one; `from` is on a
  drop only), anywhere else (outside, a disabled target, back on the dragged widget, another document) `dragcancel`
  naming the dragged one. All three are in `ctx.ui.events()` (their `name` is `''`).
- **Rule:** nothing is sent while it moves; a press and release without moving past the threshold stays a click; a
  drag is never a click. **Rule:** drag needs the pointer: there is no pad drag (keep your pick and put for pads).
- Tests drive it with pointer frames (press, moves, release) through the relay: your acceptance (a 4×4 grid list,
  item 2 onto item 9 → one `drop` from 2 to 9; outside → `dragcancel`; no move → `click`) is a test.
- **Limits:** no drag groups (any drop target of the document takes any drag). **Unverified:** the ghost's look and a
  real mouse drag in a browser.

## U10 — atlas regions: check, then close

The image widget takes `rect?: [x, y, w, h] | {bind}` (image px, 0–16,384, w and h > 0; the same rule as an icon's
`rect`): one region of its texture, `fit` using the region's aspect. Refused with `slice`, `tint` or `saveSlot`; a
bound value that is no rect draws nothing, and so does a region until the image's size is known. **Limit:** no `rect`
with `slice` (noted for later). **Unverified:** drawn pixels.

## T1 — view-model keys in playtests: check, then close

A spec's `observe.uiValues` (every observation), a driver's `game.observe({uiValues})` and `game.wait(n, {uiValues})`
(replacing the spec's for that call), and the CLI's `--ui-values a,b` put those top-level view-model keys in
`ui.values` whatever the model's size, with `tl_game_observe`'s limits: 1–16 keys
(`GAME_OBSERVE_UI_VALUES_MAX`), 1–64 characters each. Bad driver options are refused as `playtest_driver_options`.

## Your table

As of your `aed375c` the summary table is current: U11 and U12 closed (fixed in batch 5, `f8da12ca`), N9 declined
(phase 55 dropped: web exports stream region files on first reach), and U7–U10, T1 and D1 have rows. Nothing to
correct there; U5–U10 and T1 move to "answered, to check" once this batch is deployed.

Noted for later on the engine (not built): key modifiers on `keys` (Shift+Tab), a `blur` event, wheel scrolling, drag
groups, `rect` with `slice`.
