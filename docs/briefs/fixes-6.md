# Fix batch 6: UI forms, clipping and scroll, drag and drop, atlas images, seams, volumes, driver values (owner, 2026-12-14)

From TOP Reborn's requests U5–U10 and T1 (`~/projects/top-reborn-client/docs/engine-gap.md`, filed 2026-12-12 after
that day's triage and missed until 2026-12-14; read only) and the lead's code read (below each row; file:line are
leads, verify them). Lean run (`docs/briefs/lean-agent-brief.md`): each fix with its unit tests (counts, never
timings), one `tools/gate.sh check` before the merge, merge, deploy. Scope fixed; anything new is one line under the
roadmap's "noted for after". The engine stays generic: no TOP-shaped behaviour. Order: S0 first, then the rows top to
bottom. Each row: state, one line, commit.

| # | Fix | From | State |
|---|---|---|---|
| S0 | Split before growing: `game-host/src/ui-layer.ts` (~1,780 lines) moves its input-field code (keydown, refill, submit, ~430–470 and ~576) into `ui-input.ts`, with drag to come in `ui-drag.ts`; behaviour unchanged, its tests green | AGENTS.md size rule | done — field wiring, refill, submit text and the pad keyboard in `ui-input.ts`, image/icon drawing in `ui-image.ts`, DOM writes in `ui-node.ts`; ui-layer 1,779 → 1,699 lines, 70437cb7d |
| T1 | A playtest driver's `observe({uiValues})` and `wait(n, {uiValues})`, and `observe.uiValues` in the spec, passed through to `gameObserve` with the same limits as `tl_game_observe` (`mcp-adapter/src/playtest.ts` ~59–79, ~491; `tools.ts` ~396) | TOP T1 | done — spec `observe.uiValues` (every observation), driver `observe({uiValues})`, `wait(n, {uiValues})` (instead of the spec's; bad options `playtest_driver_options`), CLI `--ui-values`; limits by `uiValuesProblem`; 3 tests, ba40049b4 |
| U8 | `master` and `voice` in the saved settings' engine bindings (`project-model/src/save-schema.ts` ~102, add-only), applied by the shell (`game-host/src/shell.ts` ~373) through the host's existing master gain; `ctx.audio` bus volume takes `master`; the bus observation reports it; the repeated bus-name literals use one `AudioBusName` | TOP U8 | done — `master`/`voice` bindings (`SETTINGS_VOLUME_BINDINGS`, one list for the shell, saves and the 0–1 shape); `setBusVolume('master')` via `AudioMixBusName`; heard master = settings × script, 0 muted; observation `buses.master`; pre-master state byte-equal (tested on the old code); 3 new tests, 3 extended, 016e12bb4 |
| U10 | The image widget takes `rect?: UiBindable<[x, y, w, h]>` (a region of its texture, as rich-text icons already do, `ui-documents.ts` ~92, `ui-layer.ts` ~1151), checked at validation and when a bound value arrives; one helper for both; `rect` with `tint` refused as `slice` is | TOP U10 | done — image `rect?: UiBindable<UiImageRect>` (one `uiImageRectProblem` for it, icon rects and bound values; refused with slice, tint, saveSlot); one `regionBackground` helper draws image regions and icons; `fit` takes the region's aspect (a centred child box in a size container); nothing until the image's size is known; 2 tests; drawn pixels unverified (no browser), 51d07bccb |
| U5 | Forms (see the verdict, 2–3 and 7–13): input `onChange`, `onCancel` (Esc only), `keys: [code]` passed on as UI events; new event kinds `change`, `cancel`, `key`; a password's events never carry its text (length only); refill from a bound value only when the bound value changes (fixes the wipe and the focus-off-and-back loss, `ui-layer.ts` ~576); a button action that submits a named input through its existing submit path (a password still once and secret); `ctx.ui.setText(doc, widget, text)` working while focused; playtest and input frames can type text into a focused field through the pad keyboard's write path (a password recorded as its length only) | TOP U5 (P0) | done — input onChange/onCancel/keys, change/cancel/key events (password: length), submit action, ctx.ui.setText, lastBound refill, relay frame text (typed: n); 15 new tests fail without it; browser unverified, e1713e327 |
| U6 | 9-sliced images without hairline seams at fractional UI scales and DPRs: one sliced-image helper for `ui-css.ts` ~41 and `ui-layer.ts` ~690 (taking a source rect, shared with U10); lay the document out so slice edges land on device pixels (CSS `zoom` or scaled lengths instead of `transform: scale`, ~932), or, if that still seams, a per-widget canvas at device pixels cached by image, rect, slice, size and DPR; hit and observation rects stay right. Proven by unit tests of the layout math plus pictures opened at 1, 1.25 and 1.5 scale | TOP U6 | done — 9-slices drawn into a canvas at device size (shared LRU cache, byte cap), no seams in the pictures at 0.8/1/1.25/1.5 × DPR 1/1.25, 2584b56da |
| U7 | Clip and scroll: widget/style `clip: true`; a stack/list `scroll?: UiBindable<number>` and `stickToEnd`; focus moved by keys or pad scrolls the focused child into view; pointer hit rects and observation rects cut to the clipping ancestor (a scrolled-out button is not clickable) | TOP U7 | done — `clip` (panel, stack, grid, list), `scroll`/`stickToEnd` (clipped stack, list) by native scrollTop, held by the host; focus nudge holds until the value moves; hit and observed rects cut; 3 tests; browser drawing unverified, b964b7b88 |
| U9 | Drag and drop: widget flags `draggable`, `dropTarget` (per item in a list template); a drag starts past a move threshold, a ghost follows the pointer, the drop target found by the same hit list; events `dragstart`, `drop` (with where it came from), `dragcancel`; no events while moving; a click without movement stays a click; no pad drag (a game's own pick/put stays) | TOP U9 | done — `draggable`/`dropTarget` (id, off while disabled), `UI_DRAG_THRESHOLD_PX` 6, clone ghost, target by the clipped hit list; dragstart/drop (`from`)/dragcancel; relay press/move/release drive it; 4 tests; ghost look and real-mouse drag unverified, cfa891eed |
| A1 | Answers in `docs/requests/top-reborn-client-2026-12-14.md` (U5–U10, T1) | — | done — U5–U10, T1 with the reviewer's rules, limits and what is unverified; their table (aed375c) already current, e881b0e13 |

Internal calls:
- S0: the image and icon drawing moved too (`ui-image.ts`, verdict 16) so U10's shared region helper lands outside ui-layer; the element writes both need moved to `ui-node.ts`.
- T1: a driver call's `uiValues` replaces the spec's for that call (not merged); `step(frames)` takes none (asked only for observe and wait).
- U8: the volume bindings are one list in project-model (`SETTINGS_VOLUME_BINDINGS`, `isVolumeBinding`) that the shell, the saves defaults and `effectiveField` read; the script typings keep the bus union written out (`... | 'master'`, master last) because the graph editor takes a choice's order and default from the written union.
- U10: an icon `rect` with a zero width or height is now refused (the shared rule); a region is drawn by a child box in the widget (CSS container units for contain/cover) so `fit` needs no measured size; the descriptor test's fixtures use x 1 (its count probe repeats the first value).
- U5: only change, cancel and key join `UiEventKind` now; U9 adds dragstart, drop, dragcancel and `from` with their producers (an event kind nothing raises, with a required field, would be untested). `BehaviorUiEvent` extends `Omit<UiEventRecord, 'secret'>`.
- U5: `keys` may repeat a code (harmless; the descriptor probe's list rule needs it); key and change de-duplication is per document view; a submit action naming its own input does nothing more (re-entry guard); a disabled input is still submitted by a submit action.
- U5: typed text goes to the pad keyboard's field, else the field with the page's focus, else the focused document's focused input; it is appended (typing), cut to `maxLength`. `typed` is counted by the backend from the request (`relayTypedField`), so a no-op still counts; the page puts `relay_text_unfocused` in Problems.
- U5: a password `setText` with text is refused once per field per shown document (`ui_password_text`); setText first sends a pending typed change.
- U6: both `border-image … fill` writers draw through one `slicedImageProps(url, slice)` (ui-css; the image widget's widths now rounded as the style's). CSS `zoom` on the content box (offset snapped to device px, `left/top` ÷ scale) was built and shot in Chromium on a small page of the real UI layer (1280×720 reference, 476×48 button and image widget, 48×48 gradient sliced 12): seams the same as with `transform` wherever a slice edge falls between device pixels (scale 1.25 at DPR 1: the centred button at x 502.5, a dark 1 px column at each slice edge; 1.25 and 1.5 at DPR 1.25, also horizontal lines, even for a button on whole CSS px), clean where it lands on one (1 and 1.5 at DPR 1); worse at 0.8 × DPR 1.25 (clean with `transform`, a grid of lines with `zoom`). Text wrapping unchanged (same lines; heights snap, e.g. 78.75 → 78 px); the pad keyboard 725×242 either way. Not committed; the attempt is kept for the lead as a patch.
- U6 canvas path (lead's call, verdict 15 fallback): `ui-slice-canvas.ts` draws the nine parts at whole device px into an OffscreenCanvas of the widget's device size (layout `offsetWidth/Height` × UI scale × DPR, rounded), an object URL set as `--tl-slice-canvas`; the stylesheet's border image reads `var(--tl-slice-canvas, <CSS 9-slice>)` (the fallback until drawn) and the cascaded image/slice from `--tl-slice-src`/`--tl-slice`, so hover/focus/pressed states, layout, hit, nav and observation rects are untouched (no layout change for U7/U9). One `SliceCanvases` per UI layer shared by its documents, key (image, slice, device w, h), LRU past `UI_SLICE_CANVAS_MAX_BYTES` (64 MiB, RGBA bytes) with URLs revoked; a resize keeps the old drawing until the new one is ready. Not drawn this way: a bar's fill (its width moves with the value; CSS 9-slice stays). Pictures (Chromium, same page as the zoom try): seams gone in every case incl. x 502.5 at 1.25 × DPR 1 and 0.8/1.25/1.5 at DPR 1.25; a widget edge on a fractional device px shows one half-tone outer row/column (its own edge, not a seam); pad keyboard 725×242 in all eight.
- U7: a clipped box's children keep their size (`flex-shrink: 0`: content overflows and is cut, never squeezed); a stack or list scrolls along y unless its direction is `row`; the first focus as a document opens stays in view (the first bound value read does not end that nudge); world-anchored widgets are outside every clip (placed in the document's box); the clip walks and the pointer record walk moved to `ui-clip.ts` (LayerImpl at its 80-member cap).
- U9: a drop's target must be in the dragged widget's document (`from` names no document), and a release back on the dragged widget is a `dragcancel`, not a drop onto itself; a press inside a draggable widget (on a child button) drags the nearest draggable ancestor, and a drop goes to the nearest drop-target ancestor of the topmost hit; a widget that only drags or takes drops joins the hit list (the game no longer sees presses on it) but a relayed click on it does nothing; the relay hands a UI-held left press, its moves and its release to the page as `pointer` effects (the release before its click); the click a drag would make is swallowed until the next host frame; LayerImpl kept at 80 members (projection scratch moved to a module constant).
- A1: TOP's table at aed375c already shows U11/U12 closed, N9 declined and rows for U7–U10, T1, D1; the answer says it is current instead of asking for those changes.
- U5 and U9 widen the UI event kinds once together; the copy of the union in `runtime/src/types-behavior-world.ts`
  (~41) and the generated behaviour typings fold into one definition in the same change.
- U6 lands before U7 and U9 (its layout change moves the rects they clip and hit).
- U6 is judged from pictures (no pixel tests, AGENTS.md); TOP's pixel acceptance becomes a picture an agent opens.
- Format and protocol (UI document fields, event record fields, typed text in recordings, `setText`, the settings
  bindings) go to the independent reviewer before a line is built; its verdict is recorded below and binding.

## Reviewer's verdict

Independent reviewer, 2026-12-14: **approve with changes**. Binding for the builders.

1. **Format:** no version step (all optional, add-only); every field in `COMMON_KEYS`/`TYPE_KEYS` and the validator in
   `ui-documents.ts`, `ui-descriptors.ts`, the tool docs.
2. **Input:** `onChange`, `onCancel`: `UiAction | UiAction[]` (as `onSubmit`). `keys?: string[]`, at most 8
   `KeyboardEvent.code` values from one list `UI_INPUT_KEY_CODES` in project-model (arrows, Tab, PageUp/PageDown, Home,
   End, F1–F12); character keys, Enter, Escape refused; a listed key is `preventDefault`ed.
3. **Submit action:** `{do:'submit', input:'<id>'}` names an input of the same document with `onSubmit`, else
   `reference_missing`; resolved in the same list item first, then the document; calls the existing `submitInput`; no
   blur; a password cleared as today; two fields = two actions = two `submit` events in action order.
4. **Clip/scroll are widget fields, never style:** `clip?: boolean` on panel, stack, grid, list; `scroll?:
   UiBindable<number>` and `stickToEnd?: boolean` on stack and list, both requiring `clip: true`. `scroll` in reference
   px from the start; with `stickToEnd` measured back from the end (0/absent = end); host clamps. `overflow: hidden`
   + native `scrollTop`/`scrollLeft`, not transforms; focus-into-view nudges minimally and holds until the bound value
   changes; no wheel scrolling this batch.
5. **Drag:** `draggable?`, `dropTarget?` booleans in `COMMON_KEYS`, not bindable, require an `id`; `enabled` false turns
   them off; threshold one constant in game-host; must be drivable by relay pointer frames (press, move, release)
   through the hit list, else the row is "unverified".
6. **Image `rect`:** `UiBindable<[x, y, w, h]>`, icon bounds (0–16,384, w,h > 0), one validator shared with
   `UiIcon.rect`; a bound value that fails draws nothing; refused with `slice`, `tint`, `saveSlot`; `fit` uses the
   rect's aspect; the U6 helper takes no rect this batch.
7. **Event kinds:** add `change`, `cancel`, `key`, `dragstart`, `drop`, `dragcancel` to the one `UiEventKind`;
   `BehaviorUiEvent` derived from `UiEventRecord` (only `secret` narrowed); typings regenerated. `change`/`cancel`:
   `name` = action name, `value` = text. `key`: code in `value`, `name` `''`, validated against `UI_INPUT_KEY_CODES`.
   `dragstart`/`dragcancel`: `widget`/`index` = source. `drop`: `widget`/`index` = target + required `from: {widget,
   index?}` (drop only).
8. **Password `change`/`cancel`:** new field `length` (0–256), no `value`, identical as queued, framed and read; not
   `secret` (`withSecret`, `runtime-input.ts:183`, would shift the secrets queue); restrict `withSecret` to `submit`;
   the validator refuses `value` with `length` and `length` on other kinds; `secret` stays submit-only.
9. **`cancel` on Esc and the pad keyboard's close only, not on blur**; blur flushes the pending `change`; Esc in a
   field does not raise the document's `onCancel`.
10. **Rates:** keep the 16-per-frame cap and the 64 queue. `change` coalesced in the host (one dirty flag per field,
    at most one per host frame with the latest text, flushed before that field's `cancel`, `submit` or blur; refused
    = stays dirty, retried). `key`: at most one per code per frame, repeats allowed, dropped on refusal. No drag
    events while moving.
11. **Typed text in tests:** `text?: string` (≤ 256 chars) on `RelayTestFrame` only, a new `RelayEffect {kind:'text'}`,
    never on `ActionFrame`; written into the focused field through the one write path shared with `PadKeyboard.write`
    (value, then the `input` event); no field focused = a reported no-op. Recordings hold only the events it produces;
    a replay never types; results, traces, logs, diagnostics report `typed: <n>`, never the text. Tab stays UI edges.
12. **`ctx.ui.setText(doc, widget, text, index?)` → boolean:** `UiCommand {op:'text', doc, widget, text, index?}` under
    the 64 cap; presentation, raises no `change`. Runtime refuses unknown doc, bad widget name, non-string, over
    `UI_SECRET_MAX_CHARS`. Host truncates to `maxLength`, writes even while focused (caret to end), ignores non-inputs;
    on a password only `''` applies, non-empty dropped with one Problems line without the text; does not move
    `lastBound`.
13. **Refill:** each input keeps `lastBound`, advanced only while not being edited (page `activeElement` is the field,
    or the pad keyboard open on it; not `this.focus !== rec`) and on first build (always fills); not edited and bound
    ≠ `lastBound` → set and write. Accepted and documented: a script mirroring `change` into the bound value may echo
    one stale frame after blur; a non-mirroring script clears with `setText`.
14. **Volumes:** append `'master'`, `'voice'` to `SETTINGS_ENGINE_BINDINGS`, the min/max default (`save-schema.ts:332`),
    the shell's volume state, `setVolume`, `setSetting`. `AudioBusName` unchanged; `AudioMixBusName = AudioBusName |
    'master'` in the runtime for `setBusVolume`, `busVolume`, the `bus` op, the observation; game-host's `AudioBus`
    (`audio.ts:207`) and its op copy (`audio.ts:236`) import it. Master joins `busMix` only when a script sets it
    (existing digests unchanged). Host master gain = muted ? 0 : settings master × script master. Observation adds
    `master`.
15. **U6: CSS `zoom` on the content box** (not scaled lengths, not a canvas). `getBoundingClientRect` and pointer
    coordinates stay in viewport px, so rects, navigation, hit/observation and relay pointer mapping are unchanged;
    tweens use individual `scale`/`translate`. Read rects only via `getBoundingClientRect`. Snap the box offset to
    device pixels (`round(o·dpr)/dpr`; divide its own left/top by `s` or place it with an unzoomed wrapper). Picture:
    the pad keyboard's size unchanged; wrapping may shift slightly (say so). Pictures at scale 0.8, 1, 1.25, 1.5 and
    DPR 1, 1.25. Only if seams remain: one shared canvas cache (image, slice, device size, byte cap defined once),
    reported to the lead before building.
16. **Order and scope:** S0, T1, U8, U10, U5, U6, U7, U9. S0 also moves image/slice rendering out of `ui-layer.ts` if
    needed to stay under 2,000. Noted for after: key modifiers (Shift+Tab), a `blur` event, wheel scrolling, drag
    groups, `rect` with `slice`.
17. **T1:** as written; reuse `GAME_OBSERVE_UI_VALUES_MAX` and `GAME_OBSERVE_UI_KEY_MAX_CHARS`.
