# Graph: Visual script (part 6, from Parts)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Visual script node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

<a id="graph-behavior--parts"></a>
## Parts

- Wear part (`api.parts.set`): Wear a part in a slot of an object (its model is the rig; the part's "Part for" names that model). True when accepted (`get` reads it back at once); false and a warning in the play log when refused: an unknown object, an object without a model, a slot name that is not an identifier (or past the slots an object may have), or an asset that is not a part of this rig. An empty entity means this object.
- Take off part (`api.parts.clear`): Empty a slot (the object wears nothing there). False and a warning in the play log for an unknown object, an object without a model or a bad slot name. An empty entity means this object.
- Part worn (`api.parts.get`): The part worn in a slot now (what was last set, loaded or not), or null when the slot is empty or the object unknown. An empty entity means this object.

<a id="node-behavior--api-parts-set"></a>
### Wear part (`api.parts.set`)

Wear a part in a slot of an object (its model is the rig; the part's "Part for" names that model). True when accepted (`get` reads it back at once); false and a warning in the play log when refused: an unknown object, an object without a model, a slot name that is not an identifier (or past the slots an object may have), or an asset that is not a part of this rig. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `slot` (string)
- `assetId` "asset" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `slot` | slot | string | `""` | ≤ 256 chars |
| `assetId` | asset | string | `""` | ≤ 256 chars; a model asset |

<a id="node-behavior--api-parts-clear"></a>
### Take off part (`api.parts.clear`)

Empty a slot (the object wears nothing there). False and a warning in the play log for an unknown object, an object without a model or a bad slot name. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `slot` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `slot` | slot | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-parts-get"></a>
### Part worn (`api.parts.get`)

The part worn in a slot now (what was last set, loaded or not), or null when the slot is empty or the object unknown. An empty entity means this object.

Inputs:

- `entityId` "object" (string)
- `slot` (string)

Outputs:

- `value` (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `slot` | slot | string | `""` | ≤ 256 chars |

<a id="graph-behavior--saves"></a>
## Saves

- Save version (`api.saves.version`): The save document's schema version (0: the project declares no save schema).
- Save slot count (`api.saves.slotCount`): How many slots the game offers.
- Write save document (`api.saves.write`): Replace the project's save document (any JSON value); false when it is not JSON or larger than 1 MiB.
- Save document (`api.saves.read`): The project's save document (a copy; null before one is written or loaded).
- Save to slot (`api.saves.save`): Save to a slot at the end of this step (the document and the engine sections of the schema); the outcome arrives in `results()`. `meta.meta`: the game's own fields for the slot card (names → texts; the record at most 4 KiB as JSON). False for a slot the game does not have or a meta that does not fit.
- Load slot (`api.saves.load`): Load a slot: when storage answers, the document is migrated and restored at the end of that step (the outcome in `results()`).
- Delete slot (`api.saves.delete`): Delete a slot (the outcome in `results()`).
- Save slots (`api.saves.slots`): The used slots with what they show (title, chapter, location, play time, when, picture, the game's own `meta` fields).
- Save slots ready (`api.saves.ready`): Whether the slot list has arrived from storage (it is empty before).
- Save results (`api.saves.results`): The outcomes that arrived this step (saves, loads and deletes).
- Save storage (`api.saves.storage`): The player's storage: whether the browser keeps the game's saves under disk pressure (`persisted`, asked for at the first save) and the site's `usage` and `quota` in bytes; null where the browser does not say.
- Play time (`api.saves.playSeconds`): Play time in seconds (restored with a loaded save).
- Setting (`api.saves.setting`): A value of the project settings document (its default until the player changes it).
- Settings document (`api.saves.settings`): The whole project settings document (a copy).
- Set setting (`api.saves.setSetting`): Change a value of the project settings document (kept in the player's browser; an engine setting it drives — volume, quality — applies at once). False when the key is unknown or the value does not fit.

<a id="node-behavior--api-saves-version"></a>
### Save version (`api.saves.version`)

The save document's schema version (0: the project declares no save schema).

Outputs:

- `value` (number)

<a id="node-behavior--api-saves-slot-count"></a>
### Save slot count (`api.saves.slotCount`)

How many slots the game offers.

Outputs:

- `value` (number)

<a id="node-behavior--api-saves-write"></a>
### Write save document (`api.saves.write`)

Replace the project's save document (any JSON value); false when it is not JSON or larger than 1 MiB.

Inputs:

- `in` "" (exec): takes several wires
- `doc` (number): type from field `doc_type`

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `doc_type` | doc type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |
| `doc` | doc | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-saves-read"></a>
### Save document (`api.saves.read`)

The project's save document (a copy; null before one is written or loaded).

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |

<a id="node-behavior--api-saves-save"></a>
### Save to slot (`api.saves.save`)

Save to a slot at the end of this step (the document and the engine sections of the schema); the outcome arrives in `results()`. `meta.meta`: the game's own fields for the slot card (names → texts; the record at most 4 KiB as JSON). False for a slot the game does not have or a meta that does not fit.

Inputs:

- `in` "" (exec): takes several wires
- `slot` (number)
- `title` (string)
- `chapter` (string)
- `location` (string)
- `thumbnail` (boolean)
- `meta` (map)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | slot | number | `0` | -1000000000 – 1000000000 |
| `title` | title | string | `""` | ≤ 256 chars |
| `chapter` | chapter | string | `""` | ≤ 256 chars |
| `location` | location | string | `""` | ≤ 256 chars |
| `thumbnail` | thumbnail | boolean | `false` |  |

<a id="node-behavior--api-saves-load"></a>
### Load slot (`api.saves.load`)

Load a slot: when storage answers, the document is migrated and restored at the end of that step (the outcome in `results()`).

Inputs:

- `in` "" (exec): takes several wires
- `slot` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | slot | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-saves-delete"></a>
### Delete slot (`api.saves.delete`)

Delete a slot (the outcome in `results()`).

Inputs:

- `in` "" (exec): takes several wires
- `slot` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | slot | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-saves-slots"></a>
### Save slots (`api.saves.slots`)

The used slots with what they show (title, chapter, location, play time, when, picture, the game's own `meta` fields).

Outputs:

- `value` (list)

<a id="node-behavior--api-saves-ready"></a>
### Save slots ready (`api.saves.ready`)

Whether the slot list has arrived from storage (it is empty before).

Outputs:

- `value` (boolean)

<a id="node-behavior--api-saves-results"></a>
### Save results (`api.saves.results`)

The outcomes that arrived this step (saves, loads and deletes).

Outputs:

- `value` (list)

<a id="node-behavior--api-saves-storage"></a>
### Save storage (`api.saves.storage`)

The player's storage: whether the browser keeps the game's saves under disk pressure (`persisted`, asked for at the first save) and the site's `usage` and `quota` in bytes; null where the browser does not say.

Outputs:

- `persisted` (boolean)
- `usage` (number)
- `quota` (number)

<a id="node-behavior--api-saves-play-seconds"></a>
### Play time (`api.saves.playSeconds`)

Play time in seconds (restored with a loaded save).

Outputs:

- `value` (number)

<a id="node-behavior--api-saves-setting"></a>
### Setting (`api.saves.setting`)

A value of the project settings document (its default until the player changes it).

Inputs:

- `key` (string)

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |

<a id="node-behavior--api-saves-settings"></a>
### Settings document (`api.saves.settings`)

The whole project settings document (a copy).

Outputs:

- `value` (map)

<a id="node-behavior--api-saves-set-setting"></a>
### Set setting (`api.saves.setSetting`)

Change a value of the project settings document (kept in the player's browser; an engine setting it drives — volume, quality — applies at once). False when the key is unknown or the value does not fit.

Inputs:

- `in` "" (exec): takes several wires
- `key` (string)
- `value` (number): type from field `value_type`

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |
| `value` | value | string | `""` | ≤ 256 chars |

<a id="graph-behavior--assets"></a>
## Assets

- Load assets (`api.assets.load`): Start loading the asset or resource with this id or address, or every one with this label. Returns the handle (0 when the key is not an id, an address or a label). The state is 'loading' until the assets are ready, a later step.
- Release assets (`api.assets.release`): Let go of what a handle loaded (a handle still loading is let go once it arrives). False for an unknown or released handle.
- Assets state (`api.assets.state`): A handle's state: 'loading', 'ready', 'failed', or null for an unknown or released handle.
- Assets ready (`api.assets.ready`): True once a handle's assets are loaded.
- Assets error (`api.assets.error`): Why a failed handle failed ('' otherwise).

<a id="node-behavior--api-assets-load"></a>
### Load assets (`api.assets.load`)

Start loading the asset or resource with this id or address, or every one with this label. Returns the handle (0 when the key is not an id, an address or a label). The state is 'loading' until the assets are ready, a later step.

Inputs:

- `in` "" (exec): takes several wires
- `key` "id, address or label" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | id, address or label | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-assets-release"></a>
### Release assets (`api.assets.release`)

Let go of what a handle loaded (a handle still loading is let go once it arrives). False for an unknown or released handle.

Inputs:

- `in` "" (exec): takes several wires
- `handle` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-assets-state"></a>
### Assets state (`api.assets.state`)

A handle's state: 'loading', 'ready', 'failed', or null for an unknown or released handle.

Inputs:

- `handle` (number)

Outputs:

- `value` (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-assets-ready"></a>
### Assets ready (`api.assets.ready`)

True once a handle's assets are loaded.

Inputs:

- `handle` (number)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-assets-error"></a>
### Assets error (`api.assets.error`)

Why a failed handle failed ('' otherwise).

Inputs:

- `handle` (number)

Outputs:

- `value` (string)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="graph-behavior--players"></a>
## Players

- Player count (`api.players.count`): How many are in the game now.
- Most players (`api.players.max`): The most players the game takes (the project's Players settings; 1 without them).
- Player (`api.players.get`): The player with this number, or null while nobody has it.
- Player of object (`api.players.of`): The player who drives an object, or whose character it hangs under, or null. An empty entity means this object.
- Nearest player (`api.players.nearest`): The player whose character is nearest to a place (`[x, y, z]`), or null while nobody has one.
- Join player (`api.players.join`): Another player joins at this machine, at the start of the next step: they get the character placed for their number or a copy of the project's character prefab, and the first gamepad nobody plays with that they press. Their number, or 0 when nobody can join (the machine or the game is full; the play log says so).
- Remove player (`api.players.leave`): A player leaves, at the start of the next step (false: nobody has that number).
- Drive object (`api.players.drive`): A player drives this object from the next step on (a vehicle, another character), or none (null); false: nobody has that number. A script on the object then reads that player's input. An empty entity means this object.

<a id="node-behavior--api-players-count"></a>
### Player count (`api.players.count`)

How many are in the game now.

Outputs:

- `value` (number)

<a id="node-behavior--api-players-max"></a>
### Most players (`api.players.max`)

The most players the game takes (the project's Players settings; 1 without them).

Outputs:

- `value` (number)

<a id="node-behavior--api-players-get"></a>
### Player (`api.players.get`)

The player with this number, or null while nobody has it.

Inputs:

- `slot` "player" (number)

Outputs:

- `slot` (number)
- `id` (string)
- `name` (string)
- `local` (boolean)
- `entityId` "entity" (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | player | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-players-of"></a>
### Player of object (`api.players.of`)

The player who drives an object, or whose character it hangs under, or null. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `slot` (number)
- `id` (string)
- `name` (string)
- `local` (boolean)
- `entityId` "entity" (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-players-nearest"></a>
### Nearest player (`api.players.nearest`)

The player whose character is nearest to a place (`[x, y, z]`), or null while nobody has one.

Inputs:

- `position` (vector)

Outputs:

- `slot` (number)
- `id` (string)
- `name` (string)
- `local` (boolean)
- `entityId` "entity" (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-players-join"></a>
### Join player (`api.players.join`)

Another player joins at this machine, at the start of the next step: they get the character placed for their number or a copy of the project's character prefab, and the first gamepad nobody plays with that they press. Their number, or 0 when nobody can join (the machine or the game is full; the play log says so).

Inputs:

- `in` "" (exec): takes several wires
- `name` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | name | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-players-leave"></a>
### Remove player (`api.players.leave`)

A player leaves, at the start of the next step (false: nobody has that number).

Inputs:

- `in` "" (exec): takes several wires
- `slot` "player" (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | player | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-players-drive"></a>
### Drive object (`api.players.drive`)

A player drives this object from the next step on (a vehicle, another character), or none (null); false: nobody has that number. A script on the object then reads that player's input. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `slot` "player" (number)
- `entityId` "entity" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | player | number | `1` | -1000000000 – 1000000000 |
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="graph-behavior--ui"></a>
## UI

- Set UI value (`api.ui.set`): Publish a value at a view-model path ("hud.hp", "party.0.name"): a number, text (≤ 1024), true/false, null, a list (≤ 256) or an object (≤ 64 keys). `false` for a bad path or value, or past the view model's 64 KiB.
- UI value (`api.ui.get`): The published value at a path (null when there is none).
- Clear UI value (`api.ui.clear`): Remove a path from the view model (`false` when it was not there).
- Show UI (`api.ui.show`): Show a UI document (on top of its layer; `layer` and `modal` override the document's). `false` when there is no such document.
- Hide UI (`api.ui.hide`): Hide a shown UI document (`false` when it was not shown).
- UI shown (`api.ui.isShown`): The document is shown.
- Play UI tween (`api.ui.play`): Play a tween of a document (on a widget, or the whole document). Presentation only.
- Focus UI widget (`api.ui.focus`): Move the keyboard/gamepad focus to a widget of a shown document; `index` names the list item the widget is in (absent: the first such widget). `false` for an unknown document, a bad widget id or index.
- Set UI input text (`api.ui.setText`): Set a text input's text (cut to its `maxLength`), shown at once, while the field is being typed in too (the caret goes to the end); it raises no change event. `index` names the list item the input is in. A password takes only `''` (clearing it). `false` for an unknown document, a bad widget id or index, or a text longer than 256 characters. Presentation only: not in the digest, and a replay sets i
- UI view (`api.ui.view`): The view the UI is drawn over: its size in CSS px, its aspect (width / height) and the device pixels per CSS px. Read from the page each frame (not simulation state: a replay in another window reads that window's); 1280 × 720 at 1 until the page reported it.
- UI events (`api.ui.events`): The UI events of this step (clicks, submits, an input's changes, cancels and keys, drags and drops, focus changes, shows and hides), in order.
- UI event (`api.ui.event`): The first UI event of this step with this name (a button's or an input's event), or null.

<a id="node-behavior--api-ui-set"></a>
### Set UI value (`api.ui.set`)

Publish a value at a view-model path ("hud.hp", "party.0.name"): a number, text (≤ 1024), true/false, null, a list (≤ 256) or an object (≤ 64 keys). `false` for a bad path or value, or past the view model's 64 KiB.

Inputs:

- `in` "" (exec): takes several wires
- `path` (string)
- `value` (number): type from field `value_type`

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `path` | path | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |
| `value` | value | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-ui-get"></a>
### UI value (`api.ui.get`)

The published value at a path (null when there is none).

Inputs:

- `path` (string)

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `path` | path | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |

<a id="node-behavior--api-ui-clear"></a>
### Clear UI value (`api.ui.clear`)

Remove a path from the view model (`false` when it was not there).

Inputs:

- `in` "" (exec): takes several wires
- `path` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `path` | path | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-ui-show"></a>
### Show UI (`api.ui.show`)

Show a UI document (on top of its layer; `layer` and `modal` override the document's). `false` when there is no such document.

Inputs:

- `in` "" (exec): takes several wires
- `docId` "document" (string)
- `layer` (number)
- `modal` (boolean)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `docId` | document | string | `""` | ≤ 256 chars |
| `modal` | modal | boolean | `false` |  |

<a id="node-behavior--api-ui-hide"></a>
### Hide UI (`api.ui.hide`)

Hide a shown UI document (`false` when it was not shown).

Inputs:

- `in` "" (exec): takes several wires
- `docId` "document" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `docId` | document | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-ui-is-shown"></a>
### UI shown (`api.ui.isShown`)

The document is shown.

Inputs:

- `docId` "document" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `docId` | document | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-ui-play"></a>
### Play UI tween (`api.ui.play`)

Play a tween of a document (on a widget, or the whole document). Presentation only.

Inputs:

- `in` "" (exec): takes several wires
- `docId` "document" (string)
- `tween` (string)
- `widgetId` "widget" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `docId` | document | string | `""` | ≤ 256 chars |
| `tween` | tween | string | `""` | ≤ 256 chars |
| `widgetId` | widget | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-ui-focus"></a>
### Focus UI widget (`api.ui.focus`)

Move the keyboard/gamepad focus to a widget of a shown document; `index` names the list item the widget is in (absent: the first such widget). `false` for an unknown document, a bad widget id or index.

Inputs:

- `in` "" (exec): takes several wires
- `docId` "document" (string)
- `widgetId` "widget" (string)
- `index` "list item" (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `docId` | document | string | `""` | ≤ 256 chars |
| `widgetId` | widget | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-ui-set-text"></a>
### Set UI input text (`api.ui.setText`)

Set a text input's text (cut to its `maxLength`), shown at once, while the field is being typed in too (the caret goes to the end); it raises no change event. `index` names the list item the input is in. A password takes only `''` (clearing it). `false` for an unknown document, a bad widget id or index, or a text longer than 256 characters. Presentation only: not in the digest, and a replay sets i

Inputs:

- `in` "" (exec): takes several wires
- `docId` "document" (string)
- `widgetId` "widget" (string)
- `text` (string)
- `index` "list item" (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `docId` | document | string | `""` | ≤ 256 chars |
| `widgetId` | widget | string | `""` | ≤ 256 chars |
| `text` | text | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-ui-view"></a>
### UI view (`api.ui.view`)

The view the UI is drawn over: its size in CSS px, its aspect (width / height) and the device pixels per CSS px. Read from the page each frame (not simulation state: a replay in another window reads that window's); 1280 × 720 at 1 until the page reported it.

Outputs:

- `width` (number)
- `height` (number)
- `aspect` (number)
- `pixelRatio` "pixel ratio" (number)

<a id="node-behavior--api-ui-events"></a>
### UI events (`api.ui.events`)

The UI events of this step (clicks, submits, an input's changes, cancels and keys, drags and drops, focus changes, shows and hides), in order.

Outputs:

- `value` (list)

<a id="node-behavior--api-ui-event"></a>
### UI event (`api.ui.event`)

The first UI event of this step with this name (a button's or an input's event), or null.

Inputs:

- `name` (string)

Outputs:

- `secret` (boolean)
- `name` (string)
- `length` (number)
- `kind` (string)
- `doc` (string)
- `widget` (string)
- `value` (number): type from field `value_type`
- `index` (number)
- `from_widget` "from widget" (string)
- `from_index` "from index" (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | name | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |

<a id="graph-behavior--stats"></a>
## Stats

- Stats fps (`api.stats.fps`): Frames drawn per second over the window.
- Stats frame ms (`api.stats.frameMs`): The time from one frame to the next (ms).
- Stats cpu ms (`api.stats.cpuMs`): The page thread's work per frame (ms): the simulation's steps when it runs on the page, the frame's host work and the draw calls' submission.
- Stats gpu ms (`api.stats.gpuMs`): The GPU's time per frame (ms) from timestamp queries; null where the browser or GPU has none (not measured).
- Stats draw calls (`api.stats.drawCalls`): Draw calls of the last frame.
- Stats triangles (`api.stats.triangles`): Triangles of the last frame.
- Stats texture bytes (`api.stats.textureBytes`): Texture bytes resident on the GPU (streamed and fixed, images inside models included).
- Stats texture budget bytes (`api.stats.textureBudgetBytes`): The texture budget (bytes): the machine's, under the setting texture_budget_mb where set (an upper bound).
- Stats geometry bytes (`api.stats.geometryBytes`): Geometry bytes of the loaded models.
- Stats entities (`api.stats.entities`): Objects in the simulation.
- Stats quality (`api.stats.quality`): The quality level drawn: its id ("low", "medium", "high", or one of the project's own levels).
- Stats frame rate cap (`api.stats.frameRateCap`): The frame-rate cap the page draws under (30, 60 or 120 fps), or null for none (the display's rate).
- Stats occlusion (`api.stats.occlusion`): Occlusion culling in the last frame (the project's occlusion_culling setting, its quality level's).
- Stats lighting (`api.stats.lighting`): The lighting drawn: its tier, live or saved, settled (reported again as soon as it changes).
- Stats prepared (`api.stats.prepared`): How far the shaders the page builds ahead have come: a loading or title screen can show a bar of `done` over `total` and let the player go on before it is full; the rest are then built while the game runs, one now and then, each perhaps a late frame.
- Stats window ms (`api.stats.windowMs`): The window the times are measured over (ms).
- Stats audio (`api.stats.audio`): Whether the page's sound is on (reported again as soon as it changes): `locked` until the browser lets it start (an editor's Play starts it at once; an exported page opened cold needs the player's first click, tap or key), `unlocked` once it plays, `blocked` when the browser refused it or there is no output device, `unsupported` without Web Audio. A title screen can say "press any key" while it is

<a id="node-behavior--api-stats-fps"></a>
### Stats fps (`api.stats.fps`)

Frames drawn per second over the window.

Outputs:

- `value` (number)

<a id="node-behavior--api-stats-frame-ms"></a>
### Stats frame ms (`api.stats.frameMs`)

The time from one frame to the next (ms).

Outputs:

- `avg` (number)
- `worst` (number)

<a id="node-behavior--api-stats-cpu-ms"></a>
### Stats cpu ms (`api.stats.cpuMs`)

The page thread's work per frame (ms): the simulation's steps when it runs on the page, the frame's host work and the draw calls' submission.

Outputs:

- `avg` (number)
- `worst` (number)

<a id="node-behavior--api-stats-gpu-ms"></a>
### Stats gpu ms (`api.stats.gpuMs`)

The GPU's time per frame (ms) from timestamp queries; null where the browser or GPU has none (not measured).

Outputs:

- `avg` (number)
- `worst` (number)
- `found` (boolean)

<a id="node-behavior--api-stats-draw-calls"></a>
### Stats draw calls (`api.stats.drawCalls`)

Draw calls of the last frame.

Outputs:

- `value` (number)

<a id="node-behavior--api-stats-triangles"></a>
### Stats triangles (`api.stats.triangles`)

Triangles of the last frame.

Outputs:

- `value` (number)

<a id="node-behavior--api-stats-texture-bytes"></a>
### Stats texture bytes (`api.stats.textureBytes`)

Texture bytes resident on the GPU (streamed and fixed, images inside models included).

Outputs:

- `value` (number)

<a id="node-behavior--api-stats-texture-budget-bytes"></a>
### Stats texture budget bytes (`api.stats.textureBudgetBytes`)

The texture budget (bytes): the machine's, under the setting texture_budget_mb where set (an upper bound).

Outputs:

- `value` (number)

<a id="node-behavior--api-stats-geometry-bytes"></a>
### Stats geometry bytes (`api.stats.geometryBytes`)

Geometry bytes of the loaded models.

Outputs:

- `value` (number)

<a id="node-behavior--api-stats-entities"></a>
### Stats entities (`api.stats.entities`)

Objects in the simulation.

Outputs:

- `value` (number)

<a id="node-behavior--api-stats-quality"></a>
### Stats quality (`api.stats.quality`)

The quality level drawn: its id ("low", "medium", "high", or one of the project's own levels).

Outputs:

- `value` (string)

<a id="node-behavior--api-stats-frame-rate-cap"></a>
### Stats frame rate cap (`api.stats.frameRateCap`)

The frame-rate cap the page draws under (30, 60 or 120 fps), or null for none (the display's rate).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-stats-occlusion"></a>
### Stats occlusion (`api.stats.occlusion`)

Occlusion culling in the last frame (the project's occlusion_culling setting, its quality level's).

Outputs:

- `path` (string)
- `tested` (number)
- `culled` (number)

<a id="node-behavior--api-stats-lighting"></a>
### Stats lighting (`api.stats.lighting`)

The lighting drawn: its tier, live or saved, settled (reported again as soon as it changes).

Outputs:

- `tier` (string)
- `live` (boolean)
- `settled` (boolean)
- `nearSettled` "near settled" (boolean)

<a id="node-behavior--api-stats-prepared"></a>
### Stats prepared (`api.stats.prepared`)

How far the shaders the page builds ahead have come: a loading or title screen can show a bar of `done` over `total` and let the player go on before it is full; the rest are then built while the game runs, one now and then, each perhaps a late frame.

Outputs:

- `done` (number)
- `total` (number)

<a id="node-behavior--api-stats-window-ms"></a>
### Stats window ms (`api.stats.windowMs`)

The window the times are measured over (ms).

Outputs:

- `value` (number)

<a id="node-behavior--api-stats-audio"></a>
### Stats audio (`api.stats.audio`)

Whether the page's sound is on (reported again as soon as it changes): `locked` until the browser lets it start (an editor's Play starts it at once; an exported page opened cold needs the player's first click, tap or key), `unlocked` once it plays, `blocked` when the browser refused it or there is no output device, `unsupported` without Web Audio. A title screen can say "press any key" while it is

Outputs:

- `value` (string)

<a id="graph-behavior--display"></a>
## Display

- Frame-rate cap (`api.display.frameRateCap`): The cap in frames per second (30, 60 or 120), or null for none (the display's rate).
- Set frame-rate cap (`api.display.setFrameRateCap`): Cap the frame rate at 30, 60 or 120 fps, or null (or 0) for none (the display's rate); false for any other value (nothing changes).

<a id="node-behavior--api-display-frame-rate-cap"></a>
### Frame-rate cap (`api.display.frameRateCap`)

The cap in frames per second (30, 60 or 120), or null for none (the display's rate).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-display-set-frame-rate-cap"></a>
### Set frame-rate cap (`api.display.setFrameRateCap`)

Cap the frame rate at 30, 60 or 120 fps, or null (or 0) for none (the display's rate); false for any other value (nothing changes).

Inputs:

- `in` "" (exec): takes several wires
- `fps` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `fps` | fps | number | `0` | -1000000000 – 1000000000 |

<a id="graph-behavior--system"></a>
## System

- Browser (`api.system.browser`): `'Chrome'`, `'Firefox'`, `'Safari'`, `'Edge'`, `'desktop'` (the desktop build) or `'other'`.
- Operating system (`api.system.os`): `'Windows'`, `'macOS'`, `'Linux'`, `'Android'`, `'iOS'` or `'other'`.

<a id="node-behavior--api-system-browser"></a>
### Browser (`api.system.browser`)

`'Chrome'`, `'Firefox'`, `'Safari'`, `'Edge'`, `'desktop'` (the desktop build) or `'other'`.

Outputs:

- `value` (string)

<a id="node-behavior--api-system-os"></a>
### Operating system (`api.system.os`)

`'Windows'`, `'macOS'`, `'Linux'`, `'Android'`, `'iOS'` or `'other'`.

Outputs:

- `value` (string)

<a id="graph-behavior--app"></a>
## App

- Can quit (`api.app.canQuit`): True only on a desktop build outside Play.

<a id="node-behavior--api-app-can-quit"></a>
### Can quit (`api.app.canQuit`)

True only on a desktop build outside Play.

Outputs:

- `value` (boolean)

<a id="graph-behavior--lighting"></a>
## Lighting

- Lighting tier (`api.lighting.tier`): The lighting tier: 'low' (saved light only, always on WebGL 2), 'medium' or 'high' (live).
- Lighting live (`api.lighting.live`): The static surfaces' light is computed live on this device.
- Lighting settled (`api.lighting.settled`): The lighting has caught up (live: nothing left to light again; saved: the saved light read).
- Lighting just settled (`api.lighting.justSettled`): True in the first step after the lighting settled (the event: a loading screen may lift then); false in every other step.

<a id="node-behavior--api-lighting-tier"></a>
### Lighting tier (`api.lighting.tier`)

The lighting tier: 'low' (saved light only, always on WebGL 2), 'medium' or 'high' (live).

Outputs:

- `value` (string)

<a id="node-behavior--api-lighting-live"></a>
### Lighting live (`api.lighting.live`)

The static surfaces' light is computed live on this device.

Outputs:

- `value` (boolean)

<a id="node-behavior--api-lighting-settled"></a>
### Lighting settled (`api.lighting.settled`)

The lighting has caught up (live: nothing left to light again; saved: the saved light read).

Outputs:

- `value` (boolean)

<a id="node-behavior--api-lighting-just-settled"></a>
### Lighting just settled (`api.lighting.justSettled`)

True in the first step after the lighting settled (the event: a loading screen may lift then); false in every other step.

Outputs:

- `value` (boolean)

<a id="graph-behavior--dialogue"></a>
## Dialogue

- Start dialogue (`api.dialogue.start`): Start a conversation (at its Start, a named entry, or any node); bindings are values its lines and conditions read as $name. Returns the conversation number, or 0 (unknown dialogue, entry or node, or one is running).
- Stop dialogue (`api.dialogue.stop`): End the running conversation.
- Dialogue running (`api.dialogue.isRunning`): A conversation is running (this one, when given).
- Dialogue state (`api.dialogue.current`): The conversation now (null when none).
- Advance dialogue (`api.dialogue.advance`): Advance: reveal the rest of the line, or go on after it.
- Choose option (`api.dialogue.choose`): Pick an option of the choice shown (0 = the first shown).
- Resume dialogue (`api.dialogue.resume`): Continue after a Signal node that waits.
- Set dialogue skip (`api.dialogue.setSkip`): Skip lines already seen (until an unseen line or a choice).
- Set dialogue auto (`api.dialogue.setAuto`): The player's auto-advance (null: the project's setting).
- Set text speed (`api.dialogue.setTextSpeed`): The player's text speed in characters per second (0: whole lines at once; null: the project's setting).
- Dialogue events (`api.dialogue.events`): The dialogue events of the previous step (line starts and ends, choices, picks, signals, starts and ends), in order.
- Dialogue event (`api.dialogue.event`): The first dialogue event of the previous step of this kind (and signal name), or null.
- Dialogue variable (`api.dialogue.get`): A dialogue variable (null when unset).
- Set dialogue variable (`api.dialogue.set`): Set a dialogue variable (conditions and effects read and write them); false for a bad name or value.
- Line seen (`api.dialogue.seen`): The line (or option) was seen: "dialogueId/nodeId".

<a id="node-behavior--api-dialogue-start"></a>
### Start dialogue (`api.dialogue.start`)

Start a conversation (at its Start, a named entry, or any node); bindings are values its lines and conditions read as $name. Returns the conversation number, or 0 (unknown dialogue, entry or node, or one is running).

Inputs:

- `in` "" (exec): takes several wires
- `dialogueId` "dialogue" (string)
- `entry` (string)
- `node` (string)
- `bindings` (map)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `dialogueId` | dialogue | string | `""` | ≤ 256 chars |
| `entry` | entry | string | `""` | ≤ 256 chars |
| `node` | node | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-dialogue-stop"></a>
### Stop dialogue (`api.dialogue.stop`)

End the running conversation.

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

<a id="node-behavior--api-dialogue-is-running"></a>
### Dialogue running (`api.dialogue.isRunning`)

A conversation is running (this one, when given).

Inputs:

- `conversation` (number)

Outputs:

- `value` (boolean)

<a id="node-behavior--api-dialogue-current"></a>
### Dialogue state (`api.dialogue.current`)

The conversation now (null when none).

Outputs:

- `conversation` (number)
- `dialogueId` "dialogue" (string)
- `nodeId` "node" (string)
- `kind` (string)
- `speaker` (string)
- `text` (string)
- `revealed` (number)
- `total` (number)
- `options` (list)
- `found` (boolean)

<a id="node-behavior--api-dialogue-advance"></a>
### Advance dialogue (`api.dialogue.advance`)

Advance: reveal the rest of the line, or go on after it.

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

<a id="node-behavior--api-dialogue-choose"></a>
### Choose option (`api.dialogue.choose`)

Pick an option of the choice shown (0 = the first shown).

Inputs:

- `in` "" (exec): takes several wires
- `index` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `index` | index | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-dialogue-resume"></a>
### Resume dialogue (`api.dialogue.resume`)

Continue after a Signal node that waits.

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

<a id="node-behavior--api-dialogue-set-skip"></a>
### Set dialogue skip (`api.dialogue.setSkip`)

Skip lines already seen (until an unseen line or a choice).

Inputs:

- `in` "" (exec): takes several wires
- `on` (boolean)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `on` | on | boolean | `false` |  |

<a id="node-behavior--api-dialogue-set-auto"></a>
### Set dialogue auto (`api.dialogue.setAuto`)

The player's auto-advance (null: the project's setting).

Inputs:

- `in` "" (exec): takes several wires
- `on` (boolean)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `on` | on | boolean | `false` |  |

<a id="node-behavior--api-dialogue-set-text-speed"></a>
### Set text speed (`api.dialogue.setTextSpeed`)

The player's text speed in characters per second (0: whole lines at once; null: the project's setting).

Inputs:

- `in` "" (exec): takes several wires
- `charsPerSecond` "chars per second" (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `charsPerSecond` | chars per second | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-dialogue-events"></a>
### Dialogue events (`api.dialogue.events`)

The dialogue events of the previous step (line starts and ends, choices, picks, signals, starts and ends), in order.

Outputs:

- `value` (list)

<a id="node-behavior--api-dialogue-event"></a>
### Dialogue event (`api.dialogue.event`)

The first dialogue event of the previous step of this kind (and signal name), or null.

Inputs:

- `name` (string)

Outputs:

- `kind` (string)
- `conversation` (number)
- `dialogueId` "dialogue" (string)
- `nodeId` "node" (string)
- `speaker` (string)
- `text` (string)
- `name` (string)
- `value` (string)
- `index` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `kind` | kind | enum | `"start"` | `start`, `lineStart`, `lineEnd`, `choice`, `chosen`, `signal`, `end` |
| `name` | name | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-dialogue-get"></a>
### Dialogue variable (`api.dialogue.get`)

A dialogue variable (null when unset).

Inputs:

- `name` (string)

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | name | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |

<a id="node-behavior--api-dialogue-set"></a>
### Set dialogue variable (`api.dialogue.set`)

Set a dialogue variable (conditions and effects read and write them); false for a bad name or value.

Inputs:

- `in` "" (exec): takes several wires
- `name` (string)
- `value` (number): type from field `value_type`

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | name | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |
| `value` | value | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-dialogue-seen"></a>
### Line seen (`api.dialogue.seen`)

The line (or option) was seen: "dialogueId/nodeId".

Inputs:

- `key` (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |

<a id="graph-behavior--modes"></a>
## Modes

- Current mode (`api.modes.current`): The current game mode ('' when the project has none).
- Previous mode (`api.modes.previous`): The mode before the current one ('' at the start of a run).
- Mode is (`api.modes.is`): The current mode is this one.
- Switch mode (`api.modes.switch`): Switch to a game mode at the next step (its input maps, camera, UI documents and ticking groups together; no scene load). `false` for a mode the project does not have or a bad transition.
- Mode events (`api.modes.events`): This step's enter and exit events (the step a switch applied in), in order.
- Mode entered (`api.modes.entered`): A mode was entered this step (this one, or any when empty).
- Mode exited (`api.modes.exited`): A mode ended this step (this one, or any when empty).
- Time in mode (`api.modes.time`): Seconds since the current mode was entered.

<a id="node-behavior--api-modes-current"></a>
### Current mode (`api.modes.current`)

The current game mode ('' when the project has none).

Outputs:

- `value` (string)

<a id="node-behavior--api-modes-previous"></a>
### Previous mode (`api.modes.previous`)

The mode before the current one ('' at the start of a run).

Outputs:

- `value` (string)

<a id="node-behavior--api-modes-is"></a>
### Mode is (`api.modes.is`)

The current mode is this one.

Inputs:

- `modeId` "mode" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `modeId` | mode | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-modes-switch"></a>
### Switch mode (`api.modes.switch`)

Switch to a game mode at the next step (its input maps, camera, UI documents and ticking groups together; no scene load). `false` for a mode the project does not have or a bad transition.

Inputs:

- `in` "" (exec): takes several wires
- `modeId` "mode" (string)
- `blendTime` "blend time" (number)
- `fade` (string)
- `fadeTime` "fade time" (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `modeId` | mode | string | `""` | ≤ 256 chars |
| `blend` | blend | enum | `"cut"` | `cut`, `linear`, `eased`, `none` |
| `fade` | fade | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-modes-events"></a>
### Mode events (`api.modes.events`)

This step's enter and exit events (the step a switch applied in), in order.

Outputs:

- `value` (list)
