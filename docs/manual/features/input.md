# Input

Named input actions, pointer input and 3D queries, collision layers, what a
gamepad does past its buttons (rumble, adaptive triggers, a touchpad), and
rebinding with glyphs. Step by step: [the input guide](../guides/input.md);
the fields: [the input document](../reference/content-blocks-environment.md#content-input).

## Input actions

The game reads named **actions**, not keys (File → Project Settings… → Input): `move`
(A/D, ←/→, D-pad, left stick), `jump` (Space, pad A), `attack` (J, pad X),
`interact` (E, pad Y), and for menus `pause` (Esc, Start), `submit` (Enter,
pad A), `cancel` (Backspace, pad B), `navigate` (arrows/WASD, stick). "+ key"
listens for the next key (an axis asks for two or four keys), "+ pad" for
the next gamepad button, and "+ gamepad" lists what else fits the action (a
stick, [how far a trigger is pulled](#past-the-buttons), a swipe over the
touchpad); × removes a binding; new actions can be added. The
first edit makes the controls the project's own; "Reset to defaults" goes
back. The character controller moves and jumps with the actions it names
(`moveAction`, `jumpAction`; defaults `move` and `jump`). In a game of
[several players](players.md) everybody reads the same actions, each on their
own device. They are actions like any other: their keys, pad
buttons and stick axes, dead zone, `invert`, `scale` and hold bindings all
count, and only what they bind moves the character (an action with no pad
binding does not read the pad). Players rebind
the pad on the game shell's Controls screen (see [The game shell](gameplay.md#the-game-shell-menus-and-hud-as-ui-documents)). Scripts read
`ctx.input.value(name)`, `.vector(name)`, `.pressed(name)`, `.held(name)`,
`.released(name)`; the actions are part of the recorded input, so replays
match. `ctx.input.anyPressed()` answers any key, mouse or pad button that
went down this step, bound to an action or not — `{device, code}` (device
`keyboard`, `mouse` or `gamepad`; code a key's `KeyboardEvent.code` such as
`KeyK`, `left`/`right`/`middle`, or `button0`…`button31` of any standard
pad) or null: a "press any key" prompt. MCP: `setInput {input}` through `tl_command`; `tl_input_exercise`
frames may carry `actions: {name: {v, p}}`.

## Pointer input and 3D queries

The mouse (or pen/touch) is part of the game's input.

**Pointer bindings.** In the **Input** window, **+ pointer** adds what fits
the action: a mouse button (left/right/middle; each is heard while others are
held) to a button or 1D axis, the
pointer's movement along x or y (up positive) or the wheel (notches) to a 1D
axis, the pointer's **position** (x, y 0–1 from the top left) or **movement**
to a 2D axis. Movement and wheel are amounts per step (a second step in the
same frame sees 0). A movement is **counted in** percent of the view (the
default: the same share of the screen on every display, right for dragging and
panning) or in **hundreds of pixels** (right for looking around with a locked
cursor: a hand's movement turns the view alike whatever the window's size).
While the cursor is locked, a movement counted in pixels is the mouse's own,
without the system's pointer acceleration where the browser can give it. A binding of the
right button keeps the browser's context menu off the view; a wheel binding
keeps the wheel from scrolling the page.

**Cursor.** Each map has a **cursor** setting (free or locked; default free),
the project's own maps included. While a menu is open the ui map's setting
applies. During play, without game modes, the gameplay map's applies; with
modes, the first of the current mode's maps that sets one (ui after the
others). A script may
ask for another with `ctx.input.setCursor('free' | 'locked' | 'auto')`
(`auto` = the map's setting; a new run starts with none). Locked uses the
browser's pointer lock — browsers want a click in the view first, so the
game asks again on the next click — and the pointer then sits at the view's
centre (only its movement counts). A lock the browser grants only after a
menu has freed the cursor is let go at once. The cursor is hidden while locked and
while a gamepad was used last; it shows again when the mouse moves.

**Scripts.** `ctx.input.pointer()` → `{ x, y, dx, dy, wheel, over, entered,
left, locked }` (null before the pointer is first seen);
`pointerPressed/Released/Held(button?)` (default left; a click between two
steps still presses). Pointer samples are part of the step's input, so a
replay (and `tl_input_exercise`, which takes an optional `pointer: { x, y,
dx?, dy?, wheel?, buttons?, pressed?, released?, over?, locked? }` per
frame — masks 1 left, 2 right, 4 middle) reproduces them; a frame without a
pointer keeps the last position and held buttons. Its `actions` are
passed through too.

**Picks and queries.** The physics queries (`ctx.physics.raycast`,
`overlapSphere`, `overlapBox`, `overlapCapsule`, `overlapCircle`, in the
world with `[x, y, z]` arrays or on a plane with `{x, y}` points) are in
[Physics: queries](physics.md#queries). Through the camera:
`pickAt(x, y, maxDistance = 1000, filter?)` casts the active camera's ray
through a screen point (the default pose's when no virtual camera is live;
`ctx.camera.screenToRay/worldToScreen` use the same view), `pickAtPointer`
through the pointer (null while it is off the view). A filter is `{ tags?,
layers?, exclude? }`; picks count with the queries (1,024 a step). A scene without a player
still has physics when it has colliders (they answer the queries).
Hover edges on objects are the script's own: compare this step's pick with
the last one.

**Collision layers.** **File → Project tags** also lists the project's
collision layers ("default" is implicit; up to 15 more). A collider's
**Collision layers** field lists the layers it is in (absent: "default");
queries see only the layers their filter names. Layers do not change what
collides with the player. A layer a collider still lists cannot be removed.
MCP: `setCollisionLayers {layers}`; collider `{ layers: [...] }`.

**Observing.** `tl_game_observe` (and `__thirdlightObserve()`) report
`pointer: { x, y, buttons, over, locked }`, `cursor: { mode, locked, hidden }`
and `hidden` (the objects scripts hid). Headless browsers may refuse pointer
lock; the `data-tl-pointer-lock` attribute on the game canvas shows whether
the browser granted it.

## Past the buttons

A gamepad also shakes and tells how far its triggers are pulled. The triggers
of a DualSense (PlayStation 5) push back, and it has a touchpad.

**How far a trigger is pulled.** A 1D axis bound to a trigger (**+ gamepad**:
*left trigger pull*, *right trigger pull*, or both as one axis) goes from 0 to
1 with the finger. Below the action's dead zone (0.05 unless it has its own)
it is 0; past half way the action also counts as pressed. A button action on
a trigger is only pressed or not.

**Rumble.** `ctx.input.rumble(strong, weak, seconds)` shakes the player's
gamepad: the strong motor slowly and heavily, the weak one fast and finely,
0–1 each, for at most 10 seconds. Rumbles at the same time do not add up: the
strongest is felt. `stopRumble()` ends them.

**Triggers that push back** (adaptive triggers). Places and strengths are 0–1,
the side is `'left'`, `'right'` or `'both'`:

| Call | The trigger |
|---|---|
| `setTriggerResistance(side, from, strength)` | pushes back from a place on: a brake, a bow |
| `setTriggerClick(side, from, to, strength)` | pushes back between two places and then gives way: a gun |
| `setTriggerVibration(side, from, strength, frequency)` | shakes from a place on, so many times a second (at most 200): an automatic, an engine |
| `clearTrigger(side)` | moves freely |

An effect stays until the next one, so ask for it when something is taken in
hand, or at every step: the gamepad is told only what is new. Let a click give
way at half the way when an axis action fires there.

**The touchpad** of a DualSense. A button action can be bound to a swipe up,
down, left or right (a quick stroke; pressed for one step), a 2D axis to the
finger's movement (percent of the touchpad's width a step, up positive: right
for turning a view or moving a cursor). Scripts read the fingers themselves:
`ctx.input.touch(0)` is the first, `{ id, x, y, dx, dy }` with x and y 0–1
from the top left, or null; `touches()` has both. The touchpad pressed in is
button 17, which a DualShock 4 has too.

Each of these is there for every player (`player.input`), on the gamepad
they have in hand: who takes another one goes on with it there, and who plays
on the keyboard feels nothing. While the game is paused or its page is hidden
nothing is felt either. What was asked for a player ends when they leave the
game: whoever gets their number begins with a gamepad at rest.

The visual script nodes are **Rumble**, **Stop rumble**, **Trigger
resistance**, **Trigger click**, **Trigger vibration**, **Clear trigger** and
**Touchpad finger**. A script cannot tell whether a gamepad shook: asked of
one that cannot, nothing happens, and a recording plays the same with any
gamepad.

### Which gamepad does what

| | Buttons, sticks, how far the triggers are pulled | Rumble | Triggers that push back, fingers on the touchpad |
|---|---|---|---|
| Xbox and most others | every browser | Chrome, Edge, Safari on a Mac | – |
| DualSense, as the browser has it | every browser | Chrome and Edge on a Mac or Linux, Safari on a Mac; not on Windows | – |
| DualSense, used directly | – | Chrome and Edge on a computer, desktop builds | the same |

**Used directly** means that the game talks to the DualSense itself, by cable
or Bluetooth. A desktop build does so by itself. In a browser the player
allows it once: a button of your menu with the engine action `connectPad` has
the browser show its list, and from then on the browser remembers. (By cable
a DualSense tells no number of its own, so the browser may ask again once it
was unplugged.) A game that asks for none of this never opens the gamepad.

`ctx.input.device()` says what the gamepad in hand can do now: `rumble`,
`triggers`, `touchpad`; `connectable` when it would do more once the player
allows it, `connecting` while the browser is about to ask, `connectFailed`
when it did not work. Menus read the same as `$flow.input.rumble` and so on,
so a button shows only where it is of use:

```json
{ "id": "connect", "type": "button", "text": "Use the gamepad's triggers and touchpad",
  "visible": { "bind": "$flow.input.connectable" },
  "onClick": { "do": "engine", "action": "connectPad" } }
```

**How strong, by the player.** The engine keeps two strengths on the player's
machine, `rumble` and `triggerEffects` (0–1; 1 as long as nobody changed
them). A menu's buttons turn them with the engine action `setSetting`
(`setting: "rumble"`, a `value`, or `step` 1 or −1 for a tenth more or less)
and show them from `$flow.shell.rumble` and `$flow.shell.triggerEffects`. In
a game with a [save schema](saves.md#project-save-documents) a settings field
can drive them instead. Give players both: not everybody likes a trigger that
pushes back. The pause screen of the **Shooter starter** has them, and its
weapons use all of this ([the guide](../guides/first-person-shooter.md)).

What to know before you count on it:

- **A browser asks only after a click or a key.** To it a gamepad's button is
  neither. When the player presses your button with the gamepad, `connecting`
  is true and the browser asks at their next click or key (for 20 seconds):
  say so on the screen.
- **The page has to come over https**, or from `localhost`. A page inside
  another one needs `allow="gamepad; hid"` on the frame around it. Play in
  the editor has it.
- **On Linux** a browser may open the gamepad only when the system lets it.
  Steam brings the rule for that. Without Steam, put this line into
  `/etc/udev/rules.d/70-dualsense.rules` and plug the gamepad in again (the
  DualSense Edge has the product `0df2`):
  `KERNEL=="hidraw*", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="0ce6", MODE="0660", TAG+="uaccess"`
- **On Bluetooth** a DualSense that was used directly keeps reporting in its
  own way until it is switched off, and on Windows other games in a browser
  do not read it before that.
- **Through Steam Input** it is an Xbox gamepad to the game: it rumbles and
  no more ([desktop builds](../guides/desktop-export.md#a-dualsense)).
- **Not in it**: the fine haptics of a DualSense (sound for its grips, by
  cable only), its light bar, its speaker and its motion sensors.

**Trying it without one.** `tl_input_exercise`'s virtual gamepad takes
`touches: [{ x, y }]`; `tl_game_observe` lists under `gamepads` what each
player's gamepad is made to do.

## Input rebinding and glyphs

- **Players rebind in the built-in settings screen**: every action is listed
  for keys/mouse and for the pad (composites one row per direction); choose
  a row, press the new key or button (Esc cancels, 10 s timeout). An input
  already used by another action of the same map is swapped. "Reset controls
  to defaults" restores the project's bindings. Changes are saved in the
  browser per player profile (`bindings:<profile>` in the game's storage
  namespace) and load at start.
- **Scripts** read `ctx.input.device()` / `usingGamepad()`, `bindings()`,
  `glyph(action)` (label, icon id, the project's image) and ask for
  `ctx.input.rebind(action, { index, part, device, policy: 'swap' | 'refuse' |
  'allow', cancelKey, timeout })`, `cancelRebind()`, `resetBindings(action?)`,
  `useBindingProfile(name)`; outcomes arrive in `rebindEvents()`. A game's own
  rebinding screen is built on these. Replays stay valid: the simulation only
  sees action values and the binding information travels in the recorded input.
- **Hold instead of tap**: a key, pad button or mouse button binding takes a
  `hold` time (seconds) in Project Settings → Input.
- **Pad keyboard**: a UI text input used from a gamepad opens the engine's on-screen keyboard (see
  [UI](ui.md)). While it is open the pad that typed is held out of the input frames (its buttons, sticks and
  triggers read at rest, its presses are not `anyPressed`; other pads are not held), and when it closes a button
  still down stays released until it is let go. An input exercise's virtual pad is held the same way. The menu edges
  include the pad's X and Y (`west`, `north`) for it.
- **One pad**: a gamepad binding may name a pad (`pad`, its slot 0–3); absent:
  the pad used last. A game with [player settings](players.md#whose-device-is-whose)
  names none: each player's bindings read their own gamepad.
- **Glyphs**: the engine has a neutral SVG icon set (key caps, face buttons by
  position, bumpers/triggers, D-pad, sticks, mouse buttons); pad labels follow
  the pad family (Xbox, PlayStation, Switch, generic) detected from the pad.
- **Pad button style**: a settings field driving the engine setting `padStyle` (an enum of `PAD_STYLES`: `auto`,
  `xbox`, `playstation`, `switch`, `generic`; see [Saves](saves.md)) lets the player choose the labels pads show,
  for a pad that reports another vendor's id (Steam Input presents a DualSense as an Xbox pad). `auto` (and no such
  field) shows the detected family. It changes labels and icons only — glyphs, `{action:…}` texts, prompts, the pad
  keyboard and an input exercise's virtual pad — never button indices, bindings or which button confirms or cancels;
  a change shows at once, without a device change. `ctx.input.device().family` is the family shown; with a style
  chosen a gamepad also carries `detectedFamily`. A shell game's UI document sets it with the engine action
  `setSetting` `padStyle` (a `value`, or `step` through the list).
  Projects replace icons with their own textures in Project Settings → Input's Glyphs
  list (e.g. `xbox:pad-south`, `pad-south`, `key:Space`).
- Observation: Play observe and the export's `window.__thirdlightObserve()`
  report `inputBindings` (device used last, profile, listening, changed
  actions, each action's glyph, `padStyle`, the `family` shown and the `detectedFamily`).
  `$flow.input` also has `family` and `padStyle`.
- **Project UI** (UI documents): a button's engine action `rebind` (with
  `input`: the action, optional `device`, `index`, `part`, `policy`),
  `cancelRebind` or `resetBindings`; `{action:jump}` in a text shows the
  action's glyph for the device in use, in a dialogue line too (one
  character of its typewriter reveal); a pad axis reads as its stick ("Right stick", where the controls screen and
  `ctx.input.glyph` say "Right stick X"). A document's text may name only the
  project's actions (the engine's defaults while it has no input settings):
  `setUiDocument` refuses another by name, and input settings that drop an
  action a text names are refused the same way; `$flow.input.actions` lists every
  action's key and pad labels for a settings document.
- Limits: no count of actions, maps or glyphs; the input settings are one
  command, at most 64 KiB (`INPUT_SETTINGS_MAX_BYTES`); 8 binding requests per
  step from scripts.
