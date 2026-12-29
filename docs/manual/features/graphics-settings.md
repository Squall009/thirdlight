# Graphics settings for players

Every game has graphics settings its players can change: presets (Low,
Medium and High, or a project's own) and every visual setting by itself
over them. The engine has a menu for them that is in each game's pause menu
without any work, and a project may restyle it, open it from a button of its
own, or build a menu of its own on the same settings.

- Every setting with its values:
  [Graphics settings](../reference/graphics-settings.md).
- What a quality level holds beyond them, and how a device's level is found:
  [Quality levels](debugging.md#quality-levels).

<a id="the-menu"></a>
## The menu in a game

A player opens it with **Graphics** in the pause menu. It lies over the
running picture without darkening it, so what a setting does is seen at once.
The game stands still meanwhile, unless it is played online: then it goes on,
and nothing pressed in the menu reaches it.

- **The presets.** *Automatic*, then the project's quality levels, the lowest
  first. Automatic is the project's starting level, or the highest one the
  player's graphics card can hold. The line under them says what is picked,
  how many changes the player made to it and which preset is recommended.
- **The settings**, in up to four groups: *Display* (full screen,
  brightness, resolution scale,
  dynamic resolution, frame rate limit, pixel density, anti-aliasing, texture
  memory), *Light and shadows* (shadow resolution, lamp shadows, contact
  shadows, ambient occlusion, bounced light, reflections), *Effects* (bloom,
  depth of field, vignette, fog and water quality) and *World* (detail
  distance, distant detail, surface textures, surface relief, model detail,
  grass and ground cover). A setting the player changed is shown in the
  accent colour. What the one in hand does stands below them.
- **What the picture costs now**: frames a second, and the graphics card's
  milliseconds a frame where the browser lets a page measure them. After a
  change that needs other shaders (a preset, most of *Light and shadows* and
  *Effects*) *Preparing…* stands there until they are built: the picture stays
  as it was and then changes in one go.
- **Restore defaults** takes back the preset and every change.

It is used with the mouse or a finger, with the arrow keys and Enter, or with
a gamepad. Up and down go through the settings, left and right change the one
in hand, Enter (A) takes its next choice; Escape (B, or Start) closes the
menu. In a window with no
room for the panel at the side (a phone held sideways, a small frame on a web
page) the menu is laid out wide and low.

The rules a player's choice follows:

- **A choice lies over the preset.** The rest stays the preset's, so a player
  on Medium who turns bloom off has Medium without bloom.
- **Picking a preset gives that preset as it is.** Changes made before go,
  except the ones that belong to the machine and the eyes and not to a preset:
  the brightness, the frame rate limit, the texture memory and sharp pixels.
- **Full screen is what the window is.** The player's keys change it too (F11,
  and Alt+Enter in a desktop build), and the menu shows it. A browser gives a
  page the whole screen only after a click, a key or a pad button, and starts
  the next visit in its window. A desktop build starts as it was left. Where
  the page may not take the whole screen the setting is left out.
- **Brightness bends the dark parts** of the finished 3D picture: black stays
  black, white stays white, and the interface is left as it is. At 100% it
  costs nothing. A picture taken of the game (a screenshot tool of the page, a
  save's picture) is without it.
- **The game remembers.** The choices are kept in the player's browser (a
  desktop build: with its data), per project, and are drawn from the first
  frame of the next start. They are no part of a save.
- **Only what does something is there.** A game without water has no *Water
  quality*, one whose looks have no bloom has no *Bloom*, and settings that
  need WebGPU are left out where the game draws with WebGL 2. A setting of
  something that comes with a later scene appears once that scene was loaded.
- **Only the picture changes**, never the game: the simulation, its
  recordings and the collision of a voxel world do not depend on it. (With a
  longer *detail distance* more of a voxel world is loaded.)

<a id="in-a-project"></a>
## In your project

You need to do nothing: a new project's game has the menu.

- **A game with no menus of its own** (no [game shell](gameplay.md) and no
  [game modes](game-modes.md)) has the engine's pause panel, with *Resume* and
  *Graphics*, on Escape and the gamepad's Start. It has none when an action of
  the project's input map is on one of those (the game does something with
  the key), or when the project turns it off (below).
- **A game with a shell or modes** has *Graphics* in the engine's pause panel,
  which it shows where the project names no pause screen.
- **A pause screen of your own** needs a button: give one the engine action
  `graphics` in the UI editor (*On click → Engine action → graphics*). It
  works on any document of any game, a title screen's too:

```json
{ "type": "button", "text": "Graphics", "onClick": { "do": "engine", "action": "graphics" } }
```

  The Shooter starter's pause screen does this. While the menu is open, the
  document below it is hidden, and it comes back with the focus where it was.

<a id="project-settings-quality"></a>
### Project Settings → Quality

- **Players start at**: a preset, or Automatic (the device's own).
- **Graphics menu in the game → In the pause menu**: off takes *Graphics* out
  of the engine's pause panel, and that panel out of a game with no menus of
  its own. A button with the `graphics` action still opens the menu.
- **Presets**: one table of every setting at every preset. A project that
  changes nothing has the engine's Low, Medium and High; the first change
  makes the presets the project's own, and *Use the engine's presets* goes
  back. A bright value is the preset's own, with a × to take it away; a
  dimmed one follows the preset's lighting tier, the project's settings or
  the scene's look. *Other…* takes a value between the ones listed. The
  fields over the columns name the presets; the buttons under them move a
  preset lower or higher and remove it; *+ Preset* adds one above the others.
- **Players change it**: which settings the menu offers, one by one or a
  whole group. What is not offered stays as the preset has it.
- **More of each preset**: its lighting tier, budgets, techniques and how
  strong its effects are, which are no player's choice.
- **At every preset**: the project's rendering settings (frame-rate cap,
  texture budget, sharp pixels and others).

A preset turns an effect of a scene's look off or weaker. It never turns one
on that the look does not have, and neither does the menu: only anti-aliasing
that the player names is drawn in every scene.

**API:** `setEnvironment` without `sceneId`. It replaces the project's part of
the environment whole, so send its other fields (`qualityLevels`, `presets`,
`quality`) with it:

```json
{ "op": "setEnvironment", "args": { "environment": {
  "graphicsMenu": { "inPauseMenu": true, "hidden": ["textureMemory", "vignette"] }
} } }
```

<a id="restyle-the-menu"></a>
## The engine's menu in your colours

The menu is drawn as a UI document, with style names that begin with
`graphics`. A style of the same name in one of the project's UI themes takes
the place of the engine's, whole: it holds the colours, the font, the corners
and the hover, focus, pressed and disabled looks of that part.

| Style | What it dresses |
|---|---|
| `graphicsPanel` | the panel |
| `graphicsTitle` | its title |
| `graphicsText`, `graphicsHint` | the settings' names; the help and the other small texts |
| `graphicsButton`, `graphicsPicked` | the presets, *Restore defaults* and *Back*; the frame round the picked preset |
| `graphicsTab`, `graphicsMark` | a group's name; the line under the open one, and the filled part of a setting's bar |
| `graphicsRow` | a setting's line |
| `graphicsValue`, `graphicsChanged` | a value; one the player changed |
| `graphicsStep`, `graphicsTrack` | the arrows beside a value; the bar under it |

A font set on `graphicsPanel` holds for everything in it. The theme needs no UI
document that uses it: a project with no screens of its own can have one for
the engine's menu alone. The Shooter starter's theme *Menus* gives the menu
the colours of its pause screen.

<a id="a-menu-of-your-own"></a>
## A menu of your own

The same settings are there for your own UI documents. They need no save
schema and no script.

- **Change one**: the engine action `setSetting` with a setting's key (or
  `quality`) and a `value`, or a `step` of 1 or -1 through its choices, which
  goes round at the end.
  Full screen is `fullscreen` (`value` `on` or `off`, or a `step` for the
  other), so any button can have it, and brightness `brightness`.
- **Show it**: bindings under `$flow.graphics`:

| Binding | What it is |
|---|---|
| `$flow.graphics.settings.<key>` | the setting's value as a player reads it ("High", "67%", "Off") |
| `$flow.graphics.on.<key>` | whether a switch is on |
| `$flow.graphics.preset`, `$flow.graphics.recommended` | the name of the preset drawn, and of the recommended one |
| `$flow.graphics.picked.<level id>` | whether that level is the one drawn |
| `$flow.graphics.automatic` | no preset is picked |
| `$flow.graphics.custom` | the player changed something of the preset |

A button that goes through the shadow resolutions, and one for the preset
High that is off while High is drawn:

```json
{ "type": "button", "text": "Shadows: {$flow.graphics.settings.shadows}",
  "onClick": { "do": "engine", "action": "setSetting", "setting": "shadows", "step": 1 } },
{ "type": "button", "text": "High", "enabled": { "bind": "!$flow.graphics.picked.high" },
  "onClick": { "do": "engine", "action": "setSetting", "setting": "quality", "value": "high" } }
```

`quality` takes a level's id, or `auto` for Automatic. In the UI editor the
action offers the project's levels and each setting's values.

**From scripts**: a field of the [save schema's settings](saves.md) bound to
a setting (its `engine` is the setting's key or `quality`), read with
`ctx.saves.setting(key)` and written with `ctx.saves.setSetting(key, value)`.
A switch is a bool, any other setting a choice of its values or, where it has
a range, a number inside it. In Project Settings → Saves, picking the engine
setting a field drives gives the field its shape. It always reads what is drawn
now, whoever changed it.

All of these (the engine's menu, the actions, the fields) change one record,
so they agree, and the last change of any of them holds.

<a id="what-wins"></a>
## What wins over what

From the weakest: the project's own rendering settings, the preset, what the
player chose, and the page's address (`?quality=low`, `?renderScale=0.75`,
see [Performance](performance.md)). The menu shows a preset the address names,
and its preset buttons are off then.

## For tests and agents

- `tl_game_observe` reports `graphics`: `preset` (the level drawn),
  `automatic`, `chosen` (what the player set over it) and, while the engine's
  menu is open, `menu` (its group and what has the focus). `paused` and
  `pausePanel` say whether the pause is open. `tl_input_exercise` drives the
  menus like any other: they take the pointer and the menu keys.
- `tl_game_control {command: "setQuality", level: "low"}` draws the play at a
  level, without the player's changes, to compare levels. It is no player's
  choice: nothing of it is kept, and the next change in a menu ends it.
- The menu and its choices are no input of the simulation, so a recording
  made with one preset replays the same with another.
