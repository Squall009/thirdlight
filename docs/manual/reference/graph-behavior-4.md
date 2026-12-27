# Graph: Visual script (part 4, from Set animation speed (`api.animator.setSpeed`))

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Visual script node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

<a id="node-behavior--api-animator-set-speed"></a>
### Set animation speed (`api.animator.setSpeed`)

Set this animator's playback speed (× every clip and crossfade; 1 as authored, 0.5 half speed, 0 holds the pose; 0–10). False for a value outside 0–10. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `speed` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `speed` | speed | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-animator-speed"></a>
### Animation speed (`api.animator.speed`)

This animator's playback speed. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-animator-set-morph"></a>
### Set morph weight (`api.animator.setMorph`)

Set a morph target's weight (0–1) by its name in the model (over the controller's parameter binding of that target, if any). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `name` "morph target" (string)
- `weight` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | morph target | string | `""` | ≤ 256 chars |
| `weight` | weight | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-animator-morph"></a>
### Morph weight (`api.animator.morph`)

A morph target's weight now (0 when nothing sets it). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `name` "morph target" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | morph target | string | `""` | ≤ 256 chars |

<a id="graph-behavior--sprite"></a>
## Sprite

- Play sprite animation (`api.sprite.play`): Play an animation of its sheet from the start. The one that plays already goes on, unless `restart` starts it again. Without a name it goes on where it was held, or starts again when it had ended. What waited in the queue goes. False when the sheet has no such animation: the picture stays. An empty entity means this object.
- Queue sprite animation (`api.sprite.queue`): Play an animation when the one that plays now reaches its end (a looping one: the end of this round), after those that wait already; at once while nothing plays. False when the sheet has no such animation. An empty entity means this object.
- Hold sprite picture (`api.sprite.stop`): Hold the picture it shows. `play()` goes on from there. An empty entity means this object.
- Show sprite frame (`api.sprite.show`): Show one frame of its sheet instead of an animation, until one is played (an item's picture, a lever's other side). An empty entity means this object.
- Set sprite speed (`api.sprite.setSpeed`): Set the playback speed: 1 as the sheet has it, 0 holds the picture. False for a value outside 0–10. An empty entity means this object.
- Sprite speed (`api.sprite.speed`): The playback speed. An empty entity means this object.
- Set sprite direction (`api.sprite.setDirection`): Where the figure faces: `object` (as its object is turned), `movement` (the way it last moved), or one side every view sees: `front`, `front-right`, `right`, `back-right`, `back`, `back-left`, `left`, `front-left`. False for another word. An empty entity means this object.
- Turn sprite to (`api.sprite.face`): Turn the figure to a direction on the ground (world x and z, any length), until `setDirection` says otherwise. Every view shows the side it then sees. False for 0, 0. An empty entity means this object.
- Set sprite sheet (`api.sprite.setSheet`): Show another sprite sheet (another costume): it goes on in the animation of the same name, else at the start of that sheet's first. False when the game has no such sheet. An empty entity means this object.
- Sprite sheet (`api.sprite.sheet`): The id of the sprite sheet it shows. An empty entity means this object.
- Sprite animation (`api.sprite.animation`): The name of its animation ("" while it shows one frame). An empty entity means this object.
- Sprite step (`api.sprite.step`): Which step of its animation shows, from 0. An empty entity means this object.
- Sprite time (`api.sprite.time`): Seconds into its animation, as at speed 1. An empty entity means this object.
- Sprite playing (`api.sprite.playing`): Whether its animation plays: false once one that does not loop has reached its end, while it is held, and while one frame shows. An empty entity means this object.

<a id="node-behavior--api-sprite-play"></a>
### Play sprite animation (`api.sprite.play`)

Play an animation of its sheet from the start. The one that plays already goes on, unless `restart` starts it again. Without a name it goes on where it was held, or starts again when it had ended. What waited in the queue goes. False when the sheet has no such animation: the picture stays. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `name` "animation" (string)
- `restart` (boolean)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | animation | string | `""` | ≤ 256 chars |
| `restart` | restart | boolean | `false` |  |

<a id="node-behavior--api-sprite-queue"></a>
### Queue sprite animation (`api.sprite.queue`)

Play an animation when the one that plays now reaches its end (a looping one: the end of this round), after those that wait already; at once while nothing plays. False when the sheet has no such animation. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `name` "animation" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | animation | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-stop"></a>
### Hold sprite picture (`api.sprite.stop`)

Hold the picture it shows. `play()` goes on from there. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-show"></a>
### Show sprite frame (`api.sprite.show`)

Show one frame of its sheet instead of an animation, until one is played (an item's picture, a lever's other side). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `frame` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `frame` | frame | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-set-speed"></a>
### Set sprite speed (`api.sprite.setSpeed`)

Set the playback speed: 1 as the sheet has it, 0 holds the picture. False for a value outside 0–10. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `speed` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `speed` | speed | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-sprite-speed"></a>
### Sprite speed (`api.sprite.speed`)

The playback speed. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-set-direction"></a>
### Set sprite direction (`api.sprite.setDirection`)

Where the figure faces: `object` (as its object is turned), `movement` (the way it last moved), or one side every view sees: `front`, `front-right`, `right`, `back-right`, `back`, `back-left`, `left`, `front-left`. False for another word. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `direction` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `direction` | direction | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-face"></a>
### Turn sprite to (`api.sprite.face`)

Turn the figure to a direction on the ground (world x and z, any length), until `setDirection` says otherwise. Every view shows the side it then sees. False for 0, 0. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `x` (number)
- `z` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `x` | x | number | `0` | -1000000000 – 1000000000 |
| `z` | z | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-sprite-set-sheet"></a>
### Set sprite sheet (`api.sprite.setSheet`)

Show another sprite sheet (another costume): it goes on in the animation of the same name, else at the start of that sheet's first. False when the game has no such sheet. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `sheetId` "sheet" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `sheetId` | sheet | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-sheet"></a>
### Sprite sheet (`api.sprite.sheet`)

The id of the sprite sheet it shows. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (string)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-animation"></a>
### Sprite animation (`api.sprite.animation`)

The name of its animation ("" while it shows one frame). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (string)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-step"></a>
### Sprite step (`api.sprite.step`)

Which step of its animation shows, from 0. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-time"></a>
### Sprite time (`api.sprite.time`)

Seconds into its animation, as at speed 1. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-playing"></a>
### Sprite playing (`api.sprite.playing`)

Whether its animation plays: false once one that does not loop has reached its end, while it is held, and while one frame shows. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="graph-behavior--timers"></a>
## Timers

- Start timer (`api.timers.after`): Fire once, `seconds` from this step. Returns `false` (and changes nothing) when a one-shot timer of that name and length is already running — a script may call it every step; a different length restarts it.
- Start repeating timer (`api.timers.every`): Fire every `seconds`, the first time `seconds` from this step. Returns `false` (and changes nothing) when a repeating timer of that name and period is already running.
- Timer fired (`api.timers.fired`): True in the step the timer fires (in every phase of that step).
- Cancel timer (`api.timers.cancel`): Stop a timer; `false` when none of that name was running.

<a id="node-behavior--api-timers-after"></a>
### Start timer (`api.timers.after`)

Fire once, `seconds` from this step. Returns `false` (and changes nothing) when a one-shot timer of that name and length is already running — a script may call it every step; a different length restarts it.

Inputs:

- `in` "" (exec): takes several wires
- `name` "timer" (string)
- `seconds` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | timer | string | `""` | ≤ 256 chars |
| `seconds` | seconds | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-timers-every"></a>
### Start repeating timer (`api.timers.every`)

Fire every `seconds`, the first time `seconds` from this step. Returns `false` (and changes nothing) when a repeating timer of that name and period is already running.

Inputs:

- `in` "" (exec): takes several wires
- `name` "timer" (string)
- `seconds` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | timer | string | `""` | ≤ 256 chars |
| `seconds` | seconds | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-timers-fired"></a>
### Timer fired (`api.timers.fired`)

True in the step the timer fires (in every phase of that step).

Inputs:

- `name` "timer" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | timer | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-timers-cancel"></a>
### Cancel timer (`api.timers.cancel`)

Stop a timer; `false` when none of that name was running.

Inputs:

- `in` "" (exec): takes several wires
- `name` "timer" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | timer | string | `""` | ≤ 256 chars |

<a id="graph-behavior--signals"></a>
## Signals

- Emit signal (`api.signals.emit`): Send a named signal; switches, doors and scripts see it in the next step.
- Signal received (`api.signals.on`): Emitted in the previous step (by a switch, a trigger or a script).

<a id="node-behavior--api-signals-emit"></a>
### Emit signal (`api.signals.emit`)

Send a named signal; switches, doors and scripts see it in the next step.

Inputs:

- `in` "" (exec): takes several wires
- `name` "signal" (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | signal | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-signals-on"></a>
### Signal received (`api.signals.on`)

Emitted in the previous step (by a switch, a trigger or a script).

Inputs:

- `name` "signal" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | signal | string | `""` | ≤ 256 chars |

<a id="graph-behavior--messages"></a>
## Messages

- Send message (`api.messages.send`): Send a message (name: 1–64 letters, digits or _ . : -) with an optional value (a number, text of at most 256 characters or true/false) to every script, or only to the scripts on entity `target`. `false` when it is refused (a bad name or value, or the step's limit).
- Messages received (`api.messages.received`): The messages of that name sent in the previous step to every script or to this entity, in send order.

<a id="node-behavior--api-messages-send"></a>
### Send message (`api.messages.send`)

Send a message (name: 1–64 letters, digits or _ . : -) with an optional value (a number, text of at most 256 characters or true/false) to every script, or only to the scripts on entity `target`. `false` when it is refused (a bad name or value, or the step's limit).

Inputs:

- `in` "" (exec): takes several wires
- `name` "message" (string)
- `value` (number): type from field `value_type`
- `target` "to entity (empty: every script)" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | message | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |
| `value` | value | string | `""` | ≤ 256 chars |
| `target` | to entity (empty: every script) | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-messages-received"></a>
### Messages received (`api.messages.received`)

The messages of that name sent in the previous step to every script or to this entity, in send order.

Inputs:

- `name` "message" (string)

Outputs:

- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | message | string | `""` | ≤ 256 chars |

<a id="graph-behavior--game"></a>
## Game

- Counter value (`api.game.counter`): The current value of one of the run's counters (0 when it was never added to).
- Add to counter (`api.game.add`): Add to one of the run's named counters; HUD documents read them (`$flow.counters.<name>`). A name is a letter or _, then up to 31 letters, digits or _ (what a save keeps): any other name is refused (false, one Problems line) and no counter changes.
- Player health (`api.game.health`): A player character's health (a controller's object: `entityId`, absent: this script's own character, else the first player's), or null when it has none. An empty entity means this object.
- Set visible (`api.game.setVisible`): Show or hide an entity (and its children) until the next run; it still collides and triggers. An empty entity means this object.

<a id="node-behavior--api-game-counter"></a>
### Counter value (`api.game.counter`)

The current value of one of the run's counters (0 when it was never added to).

Inputs:

- `name` "counter" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | counter | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-game-add"></a>
### Add to counter (`api.game.add`)

Add to one of the run's named counters; HUD documents read them (`$flow.counters.<name>`). A name is a letter or _, then up to 31 letters, digits or _ (what a save keeps): any other name is refused (false, one Problems line) and no counter changes.

Inputs:

- `in` "" (exec): takes several wires
- `name` "counter" (string)
- `amount` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | counter | string | `""` | ≤ 256 chars |
| `amount` | amount | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-game-health"></a>
### Player health (`api.game.health`)

A player character's health (a controller's object: `entityId`, absent: this script's own character, else the first player's), or null when it has none. An empty entity means this object.

Inputs:

- `entityId` "player" (string)

Outputs:

- `current` (number)
- `max` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-game-set-visible"></a>
### Set visible (`api.game.setVisible`)

Show or hide an entity (and its children) until the next run; it still collides and triggers. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `visible` (boolean)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `visible` | visible | boolean | `true` |  |

<a id="graph-behavior--health"></a>
## Health

- Health of (`api.health.get`): The object's health now, or null when it has no Health component. An empty entity means this object.
- Damage (`api.health.damage`): Take `amount` (> 0) from the object's health, not below 0 (a `damaged` event, and `died` when it reaches 0). `source` names what did it (an object id or any text). False without health, when it is already at 0, or for a bad amount. An empty entity means this object.
- Heal (`api.health.heal`): Give `amount` (> 0) back, not above its maximum (a `healed` event). False without health, at its maximum, or for a bad amount. An empty entity means this object.
- Health events (`api.health.events`): Every object's health events of the previous step (damaged, healed, died), in the order they happened.

<a id="node-behavior--api-health-get"></a>
### Health of (`api.health.get`)

The object's health now, or null when it has no Health component. An empty entity means this object.

Inputs:

- `entityId` "object" (string)

Outputs:

- `current` (number)
- `max` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-health-damage"></a>
### Damage (`api.health.damage`)

Take `amount` (> 0) from the object's health, not below 0 (a `damaged` event, and `died` when it reaches 0). `source` names what did it (an object id or any text). False without health, when it is already at 0, or for a bad amount. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `amount` (number)
- `source` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `amount` | amount | number | `1` | -1000000000 – 1000000000 |
| `source` | source | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-health-heal"></a>
### Heal (`api.health.heal`)

Give `amount` (> 0) back, not above its maximum (a `healed` event). False without health, at its maximum, or for a bad amount. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `amount` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `amount` | amount | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-health-events"></a>
### Health events (`api.health.events`)

Every object's health events of the previous step (damaged, healed, died), in the order they happened.

Outputs:

- `value` (list)

<a id="graph-behavior--patrol"></a>
## Patrol

- Patrol state (`api.patrol.get`): The way a patroller walks now (a unit vector) and whether it walks at all; null for an object without a patrol. An empty entity means this object.
- Set patrol active (`api.patrol.setActive`): Stop a patroller where it is, or let it walk on. False for an object without a patrol. An empty entity means this object.
- Turn patroller (`api.patrol.turn`): Turn a patroller around now (a `turned` event). False for an object without a patrol, or a waypoint loop (it only goes forward). An empty entity means this object.

<a id="node-behavior--api-patrol-get"></a>
### Patrol state (`api.patrol.get`)

The way a patroller walks now (a unit vector) and whether it walks at all; null for an object without a patrol. An empty entity means this object.

Inputs:

- `entityId` "object" (string)

Outputs:

- `direction` (vector)
- `active` (boolean)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-patrol-set-active"></a>
### Set patrol active (`api.patrol.setActive`)

Stop a patroller where it is, or let it walk on. False for an object without a patrol. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `active` (boolean)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `active` | active | boolean | `true` |  |

<a id="node-behavior--api-patrol-turn"></a>
### Turn patroller (`api.patrol.turn`)

Turn a patroller around now (a `turned` event). False for an object without a patrol, or a waypoint loop (it only goes forward). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="graph-behavior--hitbox"></a>
## Hitbox

- Set hitbox active (`api.hitbox.setActive`): Switch a hitbox off (it touches nothing: its contacts end) or on again. False for an object without a hitbox. An empty entity means this object.
- Touching (`api.hitbox.touching`): The objects a hitbox (or the character) touches now, sorted by id. An empty entity means this object.

<a id="node-behavior--api-hitbox-set-active"></a>
### Set hitbox active (`api.hitbox.setActive`)

Switch a hitbox off (it touches nothing: its contacts end) or on again. False for an object without a hitbox. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `active` (boolean)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `active` | active | boolean | `true` |  |

<a id="node-behavior--api-hitbox-touching"></a>
### Touching (`api.hitbox.touching`)

The objects a hitbox (or the character) touches now, sorted by id. An empty entity means this object.

Inputs:

- `entityId` "object" (string)

Outputs:

- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="graph-behavior--collectible"></a>
## Collectible

- Is collected (`api.collectible.collected`): Whether a collectible has been collected (and not come back yet). An empty entity means this object.
- Restore collectible (`api.collectible.restore`): Bring a collected collectible back now (shown, collectable again; a `restored` event). False when it is not collected. An empty entity means this object.

<a id="node-behavior--api-collectible-collected"></a>
### Is collected (`api.collectible.collected`)

Whether a collectible has been collected (and not come back yet). An empty entity means this object.

Inputs:

- `entityId` "object" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-collectible-restore"></a>
### Restore collectible (`api.collectible.restore`)

Bring a collected collectible back now (shown, collectable again; a `restored` event). False when it is not collected. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="graph-behavior--body"></a>
## Body

- Body motion (`api.body.get`): How an object with a physics body or a character body moves now, what it weighs and whether it is at rest, or null when it is neither. An empty entity means this object.
- Push body (`api.body.push`): Push an object with a physics body by `impulse` [x, y, z] in kg·m/s (a 20 kg crate pushed with 100 goes 5 m/s faster), at the world point `at` (what is hit off its middle turns; absent: its middle). An impulse of 0 only wakes it. Somebody with a character body staggers with it and catches themselves (an adult pushed with 300 goes 4 m/s and stops after 1.8 m). False when it is neither, does not giv An empty entity means this object.
- Set body velocity (`api.body.setVelocity`): Give an object with a physics body a velocity [x, y, z] (m/s), and a spin (rad/s about each world axis; absent: it keeps its own) — a throw. False when it is no loose body, stands over ground that is not loaded, or for a bad vector. An empty entity means this object.
- Place body at (`api.body.place`): Put an object with a physics body at `position` [x, y, z] (m, in the world), at rest, turned as `rotation` (a quaternion [x, y, z, w]; absent: as it is). False when it is no loose body or for a bad point. An empty entity means this object.
- Blast (`api.body.blast`): Throw everything loose within `radius` metres away from a point — an explosion, a shock wave: objects with a physics body, people and animals with a character body, and player characters. `speed` (m/s) is what a thing of 100 kg right at the centre gets; it fades to nothing at `radius`, and lighter things fly faster, heavier ones slower. `lift` (0–1; absent: 0.3) is how much of the throw goes up, s
- Set body active (`api.body.setActive`): Switch bumping off for an object with a character body (one who lies on the ground or is carried: everybody walks through it, and it does not walk back to where it belongs) or on again. A saved game keeps it. False for an object without a character body. An empty entity means this object.

<a id="node-behavior--api-body-get"></a>
### Body motion (`api.body.get`)

How an object with a physics body or a character body moves now, what it weighs and whether it is at rest, or null when it is neither. An empty entity means this object.

Inputs:

- `entityId` "object" (string)

Outputs:

- `velocity` (vector)
- `spin` (vector)
- `weight` (number)
- `asleep` (boolean)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-body-push"></a>
### Push body (`api.body.push`)

Push an object with a physics body by `impulse` [x, y, z] in kg·m/s (a 20 kg crate pushed with 100 goes 5 m/s faster), at the world point `at` (what is hit off its middle turns; absent: its middle). An impulse of 0 only wakes it. Somebody with a character body staggers with it and catches themselves (an adult pushed with 300 goes 4 m/s and stops after 1.8 m). False when it is neither, does not giv An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `impulse` (vector)
- `at` (vector)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `impulse` | impulse | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-body-set-velocity"></a>
### Set body velocity (`api.body.setVelocity`)

Give an object with a physics body a velocity [x, y, z] (m/s), and a spin (rad/s about each world axis; absent: it keeps its own) — a throw. False when it is no loose body, stands over ground that is not loaded, or for a bad vector. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `velocity` (vector)
- `spin` (vector)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `velocity` | velocity | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-body-place"></a>
### Place body at (`api.body.place`)

Put an object with a physics body at `position` [x, y, z] (m, in the world), at rest, turned as `rotation` (a quaternion [x, y, z, w]; absent: as it is). False when it is no loose body or for a bad point. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `position` (vector)
- `rotation` (list)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-body-blast"></a>
### Blast (`api.body.blast`)

Throw everything loose within `radius` metres away from a point — an explosion, a shock wave: objects with a physics body, people and animals with a character body, and player characters. `speed` (m/s) is what a thing of 100 kg right at the centre gets; it fades to nothing at `radius`, and lighter things fly faster, heavier ones slower. `lift` (0–1; absent: 0.3) is how much of the throw goes up, s

Inputs:

- `in` "" (exec): takes several wires
- `center` "centre" (vector)
- `radius` (number)
- `speed` (number)
- `lift` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `center` | centre | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `radius` | radius | number | `5` | -1000000000 – 1000000000 |
| `speed` | speed | number | `10` | -1000000000 – 1000000000 |

<a id="node-behavior--api-body-set-active"></a>
### Set body active (`api.body.setActive`)

Switch bumping off for an object with a character body (one who lies on the ground or is carried: everybody walks through it, and it does not walk back to where it belongs) or on again. A saved game keeps it. False for an object without a character body. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `active` (boolean)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `active` | active | boolean | `true` |  |

<a id="graph-behavior--character"></a>
## Character

- Character impulse (`api.character.impulse`): Add `velocity` [x, y, z] (m/s, each at most 100 either way) to a player character's velocity at its next move (`entityId`, absent: this script's own character, else the first player's) — a push, a launch, a knock back or a bounce; its own acceleration then brings it back to what the input asks. A positive y lifts it off the ground. Impulses in one step add up. False without that character or for a An empty entity means this object.
- Let go of ledge (`api.character.letGo`): Have a player character let go of the ledge or wall it holds, at its next move (`entityId`, absent: this script's own character, else the first player's): it falls from where it is, and holds nothing for a moment. A game's own rule for how long hands hold (stamina, a wet rope) calls it; what it holds is in `ctx.physics.characterState().parkour`. A character that holds nothing is not changed. False An empty entity means this object.
- Place character at (`api.character.place`): Put a player character at `position` [x, y, z] (m; on a plane, its coordinate along the plane's normal is the plane's) from rest, facing `facing` degrees about +Y (0 faces +Z, 90 faces +X; absent: it keeps its way) — a `character_place` after this step's intent phase (called in a later phase: the next step's). It ends a walk under way. False without that character or for a bad point. An empty entity means this object.
- Walk character to (`api.character.walkTo`): Have a player character's own controller walk it to `position` (its acceleration, collisions, slopes and animator speed as with the player's input; the player's input does not move it meanwhile): on the ground plane (the mark's height is where the ground is). It slows down near the mark and arrives within `arrive` m (absent: 0.1), then turns to `facing` degrees if given. A walk that gets no closer An empty entity means this object.
- Character walk state (`api.character.walkState`): A walk's state: walking, arrived, blocked (it got no closer), stopped (a new walk, a placement, `stop` or the end of its scene), or null for an unknown handle.
- Stop character walk (`api.character.stop`): Stop a player character's walk where it is. False when it was not walking. An empty entity means this object.
- Turn character (`api.character.turn`): Turn a player character to `facing` degrees about +Y (0 faces +Z, 90 faces +X) at its controller's turn speed. False without that character. An empty entity means this object.
- Enable character control (`api.character.setEnabled`): Switch a player character's controller off (it stays where it is: no input, no gravity — a cutscene, a dialogue) or back on; a `character_enable`. Lasts until changed or the run restarts. False without that character. An empty entity means this object.
- Set character stance (`api.character.setStance`): Put a player character in a stance its controller has — standing, crouched or lying down — as if its input had switched it on: it lasts until its stance keys, a jump or another call changes it (a stance key held meanwhile counts again once it was let go). It gets up only where it has room; until then it stays low and keeps trying. `ctx.physics.characterState` reads its stance and height. False wit An empty entity means this object.
- Set character plane (`api.character.setPlane`): Lock a player character (`entityId`, absent or null: this script's own character, else the first player's) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }` — or free it (null), at the next step boundary: it snaps onto the plane and from then on walks, jumps and is pushed only along it; freed, it moves in all three axes again from where it is. The same as `ctx.physics.setPlane` on its objec An empty entity means this object.

<a id="node-behavior--api-character-impulse"></a>
### Character impulse (`api.character.impulse`)

Add `velocity` [x, y, z] (m/s, each at most 100 either way) to a player character's velocity at its next move (`entityId`, absent: this script's own character, else the first player's) — a push, a launch, a knock back or a bounce; its own acceleration then brings it back to what the input asks. A positive y lifts it off the ground. Impulses in one step add up. False without that character or for a An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `velocity` (vector)
- `entityId` "player" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `velocity` | velocity | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-character-let-go"></a>
### Let go of ledge (`api.character.letGo`)

Have a player character let go of the ledge or wall it holds, at its next move (`entityId`, absent: this script's own character, else the first player's): it falls from where it is, and holds nothing for a moment. A game's own rule for how long hands hold (stamina, a wet rope) calls it; what it holds is in `ctx.physics.characterState().parkour`. A character that holds nothing is not changed. False An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "player" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-character-place"></a>
### Place character at (`api.character.place`)

Put a player character at `position` [x, y, z] (m; on a plane, its coordinate along the plane's normal is the plane's) from rest, facing `facing` degrees about +Y (0 faces +Z, 90 faces +X; absent: it keeps its way) — a `character_place` after this step's intent phase (called in a later phase: the next step's). It ends a walk under way. False without that character or for a bad point. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `position` (vector)
- `facing` (number)
- `entityId` "player" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-character-walk-to"></a>
### Walk character to (`api.character.walkTo`)

Have a player character's own controller walk it to `position` (its acceleration, collisions, slopes and animator speed as with the player's input; the player's input does not move it meanwhile): on the ground plane (the mark's height is where the ground is). It slows down near the mark and arrives within `arrive` m (absent: 0.1), then turns to `facing` degrees if given. A walk that gets no closer An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `position` (vector)
- `run` (boolean)
- `arrive` (number)
- `facing` (number)
- `entityId` "player" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `run` | run | boolean | `false` |  |
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-character-walk-state"></a>
### Character walk state (`api.character.walkState`)

A walk's state: walking, arrived, blocked (it got no closer), stopped (a new walk, a placement, `stop` or the end of its scene), or null for an unknown handle.

Inputs:

- `handle` (number)

Outputs:

- `value` (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-character-stop"></a>
### Stop character walk (`api.character.stop`)

Stop a player character's walk where it is. False when it was not walking. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "player" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-character-turn"></a>
### Turn character (`api.character.turn`)

Turn a player character to `facing` degrees about +Y (0 faces +Z, 90 faces +X) at its controller's turn speed. False without that character. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `facing` (number)
- `entityId` "player" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `facing` | facing | number | `0` | -1000000000 – 1000000000 |
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-character-set-enabled"></a>
### Enable character control (`api.character.setEnabled`)

Switch a player character's controller off (it stays where it is: no input, no gravity — a cutscene, a dialogue) or back on; a `character_enable`. Lasts until changed or the run restarts. False without that character. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `enabled` (boolean)
- `entityId` "player" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `enabled` | enabled | boolean | `false` |  |
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-character-set-stance"></a>
### Set character stance (`api.character.setStance`)

Put a player character in a stance its controller has — standing, crouched or lying down — as if its input had switched it on: it lasts until its stance keys, a jump or another call changes it (a stance key held meanwhile counts again once it was let go). It gets up only where it has room; until then it stays low and keeps trying. `ctx.physics.characterState` reads its stance and height. False wit An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "player" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `stance` | stance | enum | `"stand"` | `stand`, `crouch`, `prone` |
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-character-set-plane"></a>
### Set character plane (`api.character.setPlane`)

Lock a player character (`entityId`, absent or null: this script's own character, else the first player's) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }` — or free it (null), at the next step boundary: it snaps onto the plane and from then on walks, jumps and is pushed only along it; freed, it moves in all three axes again from where it is. The same as `ctx.physics.setPlane` on its objec An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "player" (string)
- `origin` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | player | string | `""` | ≤ 256 chars |
| `axis` | axis | enum | `"z"` | `x`, `z`, `none` |
| `origin` | origin | number | `0` | -1000000000 – 1000000000 |

<a id="graph-behavior--look"></a>
## Look

- Set look (`api.look.set`): Give an object (and every mesh under it) a look override — a glow (emissive colour and intensity) and/or a tint — replacing any it had, until cleared or a new run. False for an object not loaded or a bad value. An empty entity means this object.
- Clear look (`api.look.clear`): Give an object its own look back. False when it had no override. An empty entity means this object.
- Look of (`api.look.get`): The object's look override now, or null when it has none. An empty entity means this object.
