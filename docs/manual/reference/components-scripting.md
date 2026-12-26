# Components: Scripting

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Scripting components. Fields list the stored keys; paths with `[]` are list items and `{}` map values.

<a id="component-behavior"></a>
## behavior — Script

Runs a published behavior (script) on this object with per-object property values.

- Category: Scripting
- Added: from "+ Add component" after picking `behaviorId` (the rest starts as `{"values":{}}`)
- On prefab objects: yes

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `behaviorId` | behavior id |  |  | **Behavior.** The published behavior. (required; scripts read) |
| `values` | map identifier → JSON (typed by behaviorDeclaration) | `{}` |  | **Properties.** Values for the behavior's declared properties (absent: the declared default). (required; scripts read) |

<a id="component-behaviorGroup"></a>
## behaviorGroup — Behavior group

The group this object's behavior belongs to. A game mode lists the groups that tick while it is active; the others pause (their scripts do not run).

- Category: Scripting
- Added: from "+ Add component" after picking `group` (the rest starts as `{}`)
- On prefab objects: yes

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `group` | behaviorGroup id |  |  | **Group.** One of the project's behavior groups (Game modes panel). (required; scripts read) |

<a id="component-sharing"></a>
## sharing — Online sharing

Who decides this object, and what is below it, in an online game. Without it an object is shared when the game turns on it (it moves by itself, has health, can be collected, notices others, a player drives it) and is each machine's own otherwise. Add it to share an object only a script moves, or to leave one out.

- Category: Scripting
- Added: from "+ Add component", starting as `{}`
- On prefab objects: yes

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `by` | enum: `server`, `player`, `none` | `"server"` |  | **Decided by.** The server: its scripts run there, and every player sees the same object. Its player: the machine of the player who plays the character or whose script made the copy, so it answers at once; the server until then. Every machine by itself: nothing is told, its scripts run everywhere (scenery, effects). (scripts read; choices: `server` = The server, `player` = Its player, `none` = Every machine by itself) |

<a id="component-netObject"></a>
## netObject — Network object

The object's network identity: an id the game's server knows it by, inside a space (an endpoint, or a set of objects the game names). Scripts find it by the pair (ctx.net.objects.find).

- Category: Scripting
- Added: from "+ Add component", starting as `{"space":"game","netId":0}`
- On prefab objects: yes

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `space` | string, identifier, 1–32 chars | `"game"` |  | **Space.** The space its id is unique in: an endpoint id (its server's clock times its snapshots and paths) or a name for a set of objects. (required; scripts read; format identifier) |
| `netId` | int | `0` | 0 – 4294967295, step 1 | **Network id.** Its id in the space (0–4294967295); two loaded objects with one id in a space: the second is refused. (required; scripts read) |

<a id="component-netTransform"></a>
## netTransform — Network transform

The engine moves the object from its server: snapshots drawn a little behind the server's clock, or a path followed at a speed from a start time (ctx.net.objects.snapshots / paths).

- Category: Scripting
- Added: from "+ Add component", starting as `{}`
- On prefab objects: yes
- Needs one of [`netObject`](#component-netObject) on the same object: it moves an object with a network identity
- Cannot share an object with [`controller`](components-physics.md#component-controller): the character moves by input, not by its server
- Cannot share an object with [`mover`](components-gameplay.md#component-mover): a mover and its server would both move it
- Cannot share an object with [`patrol`](components-gameplay.md#component-patrol): a patrol and its server would both move it
- Cannot share an object with [`gravity`](components-gameplay.md#component-gravity): its server sets its height
- Cannot share an object with [`physicsBody`](components-physics.md#component-physicsBody): its server moves it, not physics
- Cannot share an object with [`viewAttach`](components-object.md#component-viewAttach): its server and the view would both place it
- Cannot share an object with [`walker`](components-gameplay.md#component-walker): its server says where it is

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `delay` | number | `0.1` | 0 – 2, step 0.01, s | **Draw delay.** How far behind the server's clock its snapshots are drawn (two snapshots of the server's rate keeps it between two). (scripts read) |
| `extrapolate` | number | `0.25` | 0 – 2, step 0.01, s | **Extrapolate.** How long past its newest snapshot it carries on at its last velocity before it stops. (scripts read) |
| `snap` | number | `5` | 0.01 – 10000, step 0.5, m | **Snap distance.** Two snapshots further apart than this are a jump (a teleport): it is not slid across. (scripts read) |
| `ground` | bool | `true` |  | **Stand on the ground.** It stands on the world's surface under it: a path's points, its snapshots and its predicted moves (a server's flat positions follow the terrain). (scripts read) |
| `speedParam` | string, ≤ 64 chars | `"speed"` |  | **Speed parameter.** The animator's float parameter that gets its ground speed (m/s) every step, on it and its children (empty: none). (scripts read) |
| `movingParam` | string, ≤ 64 chars | `"moving"` |  | **Moving parameter.** The animator's bool parameter that says whether it moves (empty: none). (scripts read) |
| `predict` | bool | `false` |  | **Predict.** The object the local player drives: the game's predicted moves (ctx.net.objects.predict) move it in the step they are given, and its server corrects it. (scripts read) |
| `correctDistance` | number | `2` | 0.01 – 1000, step 0.1, m | **Correct within.** An error its server finds up to this far is corrected smoothly; past it the object is put where the server says at once. (scripts read) |
| `correctTime` | number | `0.2` | 0 – 2, step 0.05, s | **Correction time.** How long a smooth correction takes. (scripts read) |
