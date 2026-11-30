# Graph: Visual script (part 4, from Health events (`api.health.events`))

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Visual script node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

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

<a id="graph-behavior--character"></a>
## Character

- Character impulse (`api.character.impulse`): Add `velocity` [x, y, z] (m/s, each at most 100 either way) to a player character's velocity at its next move (`entityId`, absent: the first player controller) — a push, a launch, a knock back or a bounce; its own acceleration then brings it back to what the input asks. A positive y lifts it off the ground. Impulses in one step add up. False without that character or for a bad vector. An empty entity means this object.
- Place character at (`api.character.place`): Put a player character at `position` [x, y, z] (m; on a plane, its coordinate along the plane's normal is the plane's) from rest, facing `facing` degrees about +Y (0 faces +Z, 90 faces +X; absent: it keeps its way) — a `character_place` after this step's intent phase (called in a later phase: the next step's). It ends a walk under way. False without that character or for a bad point. An empty entity means this object.
- Walk character to (`api.character.walkTo`): Have a player character's own controller walk it to `position` (its acceleration, collisions, slopes and animator speed as with the player's input; the player's input does not move it meanwhile): on the ground plane (the mark's height is where the ground is). It slows down near the mark and arrives within `arrive` m (absent: 0.1), then turns to `facing` degrees if given. A walk that gets no closer An empty entity means this object.
- Character walk state (`api.character.walkState`): A walk's state: walking, arrived, blocked (it got no closer), stopped (a new walk, a placement, `stop` or the end of its scene), or null for an unknown handle.
- Stop character walk (`api.character.stop`): Stop a player character's walk where it is. False when it was not walking. An empty entity means this object.
- Turn character (`api.character.turn`): Turn a player character to `facing` degrees about +Y (0 faces +Z, 90 faces +X) at its controller's turn speed. False without that character. An empty entity means this object.
- Enable character control (`api.character.setEnabled`): Switch a player character's controller off (it stays where it is: no input, no gravity — a cutscene, a dialogue) or back on; a `character_enable`. Lasts until changed or the run restarts. False without that character. An empty entity means this object.
- Set character plane (`api.character.setPlane`): Lock a player character (`entityId`, absent or null: the first player controller) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }` — or free it (null), at the next step boundary: it snaps onto the plane and from then on walks, jumps and is pushed only along it; freed, it moves in all three axes again from where it is. The same as `ctx.physics.setPlane` on its object. Lasts until changed or An empty entity means this object.

<a id="node-behavior--api-character-impulse"></a>
### Character impulse (`api.character.impulse`)

Add `velocity` [x, y, z] (m/s, each at most 100 either way) to a player character's velocity at its next move (`entityId`, absent: the first player controller) — a push, a launch, a knock back or a bounce; its own acceleration then brings it back to what the input asks. A positive y lifts it off the ground. Impulses in one step add up. False without that character or for a bad vector. An empty entity means this object.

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

<a id="node-behavior--api-character-set-plane"></a>
### Set character plane (`api.character.setPlane`)

Lock a player character (`entityId`, absent or null: the first player controller) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }` — or free it (null), at the next step boundary: it snaps onto the plane and from then on walks, jumps and is pushed only along it; freed, it moves in all three axes again from where it is. The same as `ctx.physics.setPlane` on its object. Lasts until changed or An empty entity means this object.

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

<a id="node-behavior--api-look-set"></a>
### Set look (`api.look.set`)

Give an object (and every mesh under it) a look override — a glow (emissive colour and intensity) and/or a tint — replacing any it had, until cleared or a new run. False for an object not loaded or a bad value. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `emissive` (string)
- `emissiveIntensity` "emissive intensity" (number)
- `tint` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `emissive` | emissive | string | `""` | ≤ 256 chars |
| `tint` | tint | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-look-clear"></a>
### Clear look (`api.look.clear`)

Give an object its own look back. False when it had no override. An empty entity means this object.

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

<a id="node-behavior--api-look-get"></a>
### Look of (`api.look.get`)

The object's look override now, or null when it has none. An empty entity means this object.

Inputs:

- `entityId` "object" (string)

Outputs:

- `emissive` (string)
- `emissiveIntensity` "emissive intensity" (number)
- `tint` (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="graph-behavior--audio"></a>
## Audio

- Play sound (`api.audio.play`): Play an audio asset of any length (volume 0–1). Returns its handle (0 when refused: a bad id, more than 32 plays in one step or 64 sounds alive). The sound belongs to the script's object: it stops (fading out over `fadeOut` seconds, 0) when the object leaves the game — its scene unloads or reloads; `owner: 'scene'` ties it to the object's scene instead, `owner: 'none'` to nothing. Options: `loop`, An empty entity means this object.
- Stop sound (`api.audio.stop`): Stop a sound, fading out over `fadeSeconds` (0: now). Its finished event (reason "stopped") arrives in the step after the fade ends.
- Fade sound (`api.audio.fade`): Fade a sound's volume to `to` (0–1) over `seconds` (linear, whole steps).
- Set sound volume (`api.audio.setVolume`): Set a sound's volume (0–1) now.
- Set sound pitch (`api.audio.setPitch`): Set a sound's pitch — its playback rate, 0.25–4 (1: as recorded; it plays faster or slower too).
- Set sound loop (`api.audio.setLoop`): Loop a sound or let it end at the end of its clip.
- Sound playing (`api.audio.playing`): Whether a sound is still playing (its finished event has not happened).
- Sound volume (`api.audio.volumeOf`): A sound's volume now (its fade included; 0 when it is not playing).
- Sound finished (`api.audio.finished`): True in the step after a sound finished (it ended or was stopped).
- Set music (`api.audio.music`): Play an audio asset as the music track (looped), crossfading over `fadeSeconds` (1); null fades to silence. The scripts then own the music until `releaseMusic`. The track belongs to the script's object (`options.owner`: `scene`, `none`): when that goes, the music is released over the same fade.
- Release music (`api.audio.releaseMusic`): Give the music back to the host (silence: the engine has no level-flow music), crossfading over `fadeSeconds` (1).
- Play stinger (`api.audio.stinger`): Play a stinger (a short musical phrase) once over the music: the track ducks to `duck` (0.3) while it plays and comes back after it, both over `fade` seconds (0.25). Returns its handle.
- Duck music (`api.audio.duck`): Duck the music to `level` (0–1; 0.3) over `seconds` (0.25) until `unduck`. The deepest duck alive wins (a stinger's, dialogue voice's).
- Unduck music (`api.audio.unduck`): End the script's music duck over `seconds` (0.25).
- Music state (`api.audio.musicState`): Who picks the music (the scripts or the host), the scripts' track and the duck now.
- Set bus volume (`api.audio.setBusVolume`): Mix a bus (sfx, music, voice, ui) to `volume` (0–1) over `seconds` (0), on top of the player's volume setting.
- Bus volume (`api.audio.busVolume`): The scripts' mix of a bus now (1 unless set).
- Stop all sounds (`api.audio.stopAll`): Stop every sound on `bus` (sfx, music, voice, ui; every bus when absent) over `fadeSeconds` (0), whoever started it; on the music bus (or every bus) the scripts' music track is released too. Returns how many sounds it stopped.

<a id="node-behavior--api-audio-play"></a>
### Play sound (`api.audio.play`)

Play an audio asset of any length (volume 0–1). Returns its handle (0 when refused: a bad id, more than 32 plays in one step or 64 sounds alive). The sound belongs to the script's object: it stops (fading out over `fadeOut` seconds, 0) when the object leaves the game — its scene unloads or reloads; `owner: 'scene'` ties it to the object's scene instead, `owner: 'none'` to nothing. Options: `loop`, An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `assetId` "sound" (string)
- `volume` (number)
- `loop` (boolean)
- `pitch` (number)
- `fadeIn` "fade in" (number)
- `entityId` "entity" (string)
- `position` (vector)
- `refDistance` "ref distance" (number)
- `maxDistance` "max distance" (number)
- `rolloff` (number)
- `maxLateMs` "max late ms" (number)
- `fadeOut` "fade out" (number)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `assetId` | sound | string | `""` | ≤ 256 chars; a audio asset |
| `volume` | volume | number | `1` | -1000000000 – 1000000000 |
| `loop` | loop | boolean | `false` |  |
| `bus` | bus | enum | `"sfx"` | `sfx`, `music`, `voice`, `ui`, `none` |
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `distanceModel` | distance model | enum | `"linear"` | `linear`, `inverse`, `exponential` |
| `owner` | owner | enum | `"object"` | `object`, `scene`, `none` |

<a id="node-behavior--api-audio-stop"></a>
### Stop sound (`api.audio.stop`)

Stop a sound, fading out over `fadeSeconds` (0: now). Its finished event (reason "stopped") arrives in the step after the fade ends.

Inputs:

- `in` "" (exec): takes several wires
- `handle` (number)
- `fadeSeconds` "fade seconds" (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |
| `fadeSeconds` | fade seconds | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-fade"></a>
### Fade sound (`api.audio.fade`)

Fade a sound's volume to `to` (0–1) over `seconds` (linear, whole steps).

Inputs:

- `in` "" (exec): takes several wires
- `handle` (number)
- `to` (number)
- `seconds` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |
| `to` | to | number | `0` | -1000000000 – 1000000000 |
| `seconds` | seconds | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-set-volume"></a>
### Set sound volume (`api.audio.setVolume`)

Set a sound's volume (0–1) now.

Inputs:

- `in` "" (exec): takes several wires
- `handle` (number)
- `volume` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |
| `volume` | volume | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-set-pitch"></a>
### Set sound pitch (`api.audio.setPitch`)

Set a sound's pitch — its playback rate, 0.25–4 (1: as recorded; it plays faster or slower too).

Inputs:

- `in` "" (exec): takes several wires
- `handle` (number)
- `pitch` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |
| `pitch` | pitch | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-set-loop"></a>
### Set sound loop (`api.audio.setLoop`)

Loop a sound or let it end at the end of its clip.

Inputs:

- `in` "" (exec): takes several wires
- `handle` (number)
- `loop` (boolean)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |
| `loop` | loop | boolean | `false` |  |

<a id="node-behavior--api-audio-playing"></a>
### Sound playing (`api.audio.playing`)

Whether a sound is still playing (its finished event has not happened).

Inputs:

- `handle` (number)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-volume-of"></a>
### Sound volume (`api.audio.volumeOf`)

A sound's volume now (its fade included; 0 when it is not playing).

Inputs:

- `handle` (number)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-finished"></a>
### Sound finished (`api.audio.finished`)

True in the step after a sound finished (it ended or was stopped).

Inputs:

- `handle` (number)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-music"></a>
### Set music (`api.audio.music`)

Play an audio asset as the music track (looped), crossfading over `fadeSeconds` (1); null fades to silence. The scripts then own the music until `releaseMusic`. The track belongs to the script's object (`options.owner`: `scene`, `none`): when that goes, the music is released over the same fade.

Inputs:

- `in` "" (exec): takes several wires
- `assetId` "track" (string)
- `fadeSeconds` "fade seconds" (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `assetId` | track | string | `""` | ≤ 256 chars; a audio asset |
| `fadeSeconds` | fade seconds | number | `1` | -1000000000 – 1000000000 |
| `owner` | owner | enum | `"object"` | `object`, `scene`, `none`, `none` |

<a id="node-behavior--api-audio-release-music"></a>
### Release music (`api.audio.releaseMusic`)

Give the music back to the host (silence: the engine has no level-flow music), crossfading over `fadeSeconds` (1).

Inputs:

- `in` "" (exec): takes several wires
- `fadeSeconds` "fade seconds" (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `fadeSeconds` | fade seconds | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-stinger"></a>
### Play stinger (`api.audio.stinger`)

Play a stinger (a short musical phrase) once over the music: the track ducks to `duck` (0.3) while it plays and comes back after it, both over `fade` seconds (0.25). Returns its handle.

Inputs:

- `in` "" (exec): takes several wires
- `assetId` "sound" (string)
- `volume` (number)
- `duck` (number)
- `fade` (number)
- `maxLateMs` "max late ms" (number)
- `fadeOut` "fade out" (number)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `assetId` | sound | string | `""` | ≤ 256 chars; a audio asset |
| `owner` | owner | enum | `"object"` | `object`, `scene`, `none`, `none` |

<a id="node-behavior--api-audio-duck"></a>
### Duck music (`api.audio.duck`)

Duck the music to `level` (0–1; 0.3) over `seconds` (0.25) until `unduck`. The deepest duck alive wins (a stinger's, dialogue voice's).

Inputs:

- `in` "" (exec): takes several wires
- `level` (number)
- `seconds` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `level` | level | number | `0.3` | -1000000000 – 1000000000 |
| `seconds` | seconds | number | `0.25` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-unduck"></a>
### Unduck music (`api.audio.unduck`)

End the script's music duck over `seconds` (0.25).

Inputs:

- `in` "" (exec): takes several wires
- `seconds` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `seconds` | seconds | number | `0.25` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-music-state"></a>
### Music state (`api.audio.musicState`)

Who picks the music (the scripts or the host), the scripts' track and the duck now.

Outputs:

- `owner` (string)
- `track` (string)
- `duck` (number)

<a id="node-behavior--api-audio-set-bus-volume"></a>
### Set bus volume (`api.audio.setBusVolume`)

Mix a bus (sfx, music, voice, ui) to `volume` (0–1) over `seconds` (0), on top of the player's volume setting.

Inputs:

- `in` "" (exec): takes several wires
- `volume` (number)
- `seconds` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `bus` | bus | enum | `"sfx"` | `sfx`, `music`, `voice`, `ui` |
| `volume` | volume | number | `1` | -1000000000 – 1000000000 |
| `seconds` | seconds | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-audio-bus-volume"></a>
### Bus volume (`api.audio.busVolume`)

The scripts' mix of a bus now (1 unless set).

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `bus` | bus | enum | `"sfx"` | `sfx`, `music`, `voice`, `ui` |

<a id="node-behavior--api-audio-stop-all"></a>
### Stop all sounds (`api.audio.stopAll`)

Stop every sound on `bus` (sfx, music, voice, ui; every bus when absent) over `fadeSeconds` (0), whoever started it; on the music bus (or every bus) the scripts' music track is released too. Returns how many sounds it stopped.

Inputs:

- `in` "" (exec): takes several wires
- `fadeSeconds` "fade seconds" (number)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `bus` | bus | enum | `"sfx"` | `sfx`, `music`, `voice`, `ui` |
| `fadeSeconds` | fade seconds | number | `0` | -1000000000 – 1000000000 |

<a id="graph-behavior--effects"></a>
## Effects

- Play effect (`api.effects.play`): Play a project effect (particles) once: on `entityId` (it follows the object; `position` is then an offset from it) or, without one, at `position` in world metres. `params` override its public parameters. Returns a handle for `stop`, or 0 when refused (a bad id, more than 32 plays in one step). An empty entity means this object.
- Stop effect (`api.effects.stop`): Stop spawning: a play's handle, or an object's id (every effect playing on it, its effect component included). Living particles finish their lifetimes.

<a id="node-behavior--api-effects-play"></a>
### Play effect (`api.effects.play`)

Play a project effect (particles) once: on `entityId` (it follows the object; `position` is then an offset from it) or, without one, at `position` in world metres. `params` override its public parameters. Returns a handle for `stop`, or 0 when refused (a bad id, more than 32 plays in one step). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `effectId` "effect" (string)
- `position` (vector)
- `entityId` "entity" (string)
- `params` (map)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `effectId` | effect | string | `""` | ≤ 256 chars |
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-effects-stop"></a>
### Stop effect (`api.effects.stop`)

Stop spawning: a play's handle, or an object's id (every effect playing on it, its effect component included). Living particles finish their lifetimes.

Inputs:

- `in` "" (exec): takes several wires
- `target` (number): type from field `target_type`

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `target_type` | target type | enum | `"number"` | `number`, `string` |
| `target` | target | string | `""` | ≤ 256 chars |

<a id="graph-behavior--decals"></a>
## Decals

- Spawn decal (`api.decals.spawn`): Leave a projected decal (a bullet hole, a footprint, a scorch mark): the `decal` of prefab `prefabId` (its first object carrying one), centred on `position` (world metres) and facing out of the surface along `normal` (it projects back along it; absent: up), turned `angle` degrees about the normal, its box scaled by `scale`. With `entityId` it sticks to that object (`position` and `normal` in the o An empty entity means this object.
- Remove decal (`api.decals.remove`): Fade spawned decals out now: a spawn's handle, or an object's id (every decal spawned on it).

<a id="node-behavior--api-decals-spawn"></a>
### Spawn decal (`api.decals.spawn`)

Leave a projected decal (a bullet hole, a footprint, a scorch mark): the `decal` of prefab `prefabId` (its first object carrying one), centred on `position` (world metres) and facing out of the surface along `normal` (it projects back along it; absent: up), turned `angle` degrees about the normal, its box scaled by `scale`. With `entityId` it sticks to that object (`position` and `normal` in the o An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `prefabId` "prefab" (string)
- `position` (vector)
- `normal` (vector)
- `angle` (number)
- `scale` (number)
- `lifetime` (number)
- `entityId` "entity" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `prefabId` | prefab | string | `""` | ≤ 256 chars |
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-decals-remove"></a>
### Remove decal (`api.decals.remove`)

Fade spawned decals out now: a spawn's handle, or an object's id (every decal spawned on it).

Inputs:

- `in` "" (exec): takes several wires
- `target` (number): type from field `target_type`

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `target_type` | target type | enum | `"number"` | `number`, `string` |
| `target` | target | string | `""` | ≤ 256 chars |

<a id="graph-behavior--save"></a>
## Save

- Saved value (`api.save.get`): The value kept under `key` (undefined when there is none).
- Save value (`api.save.set`): Keep a value under `key`; `false` when it does not fit (a bad key, 64 keys, 4 KB).
- Remove saved value (`api.save.remove`): Forget the value under `key`.
- Saved keys (`api.save.keys`): The keys of the kept values.

<a id="node-behavior--api-save-get"></a>
### Saved value (`api.save.get`)

The value kept under `key` (undefined when there is none).

Inputs:

- `key` (string)

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |

<a id="node-behavior--api-save-set"></a>
### Save value (`api.save.set`)

Keep a value under `key`; `false` when it does not fit (a bad key, 64 keys, 4 KB).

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
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |
| `value` | value | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-save-remove"></a>
### Remove saved value (`api.save.remove`)

Forget the value under `key`.

Inputs:

- `in` "" (exec): takes several wires
- `key` (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-save-keys"></a>
### Saved keys (`api.save.keys`)

The keys of the kept values.

Outputs:

- `value` (list)

<a id="graph-behavior--scatter"></a>
## Scatter

- Scatter copies near (`api.scatter.near`): The copies standing within `radius` metres of a world position (measured across the ground, x and z), nearest first: of one rule or object only, hidden ones too (`hidden: true`), at most `limit` (default 64, at most 1,024).
- Scatter copy (`api.scatter.get`): The copy at an address (hidden ones too), or null when there is none or it was removed.
- Hide scatter copy (`api.scatter.hide`): Hide a copy: it is not drawn and does not collide until shown again. False when there is no such copy or it is hidden already.
- Show scatter copy (`api.scatter.show`): Show a hidden copy again. False when it is not hidden.
- Remove scatter copy (`api.scatter.remove`): Remove a copy for the rest of the run (not drawn, no collider). False when there is no such copy (or it is gone already).

<a id="node-behavior--api-scatter-near"></a>
### Scatter copies near (`api.scatter.near`)

The copies standing within `radius` metres of a world position (measured across the ground, x and z), nearest first: of one rule or object only, hidden ones too (`hidden: true`), at most `limit` (default 64, at most 1,024).

Inputs:

- `position` (vector)
- `radius` (number)
- `rule` (string)
- `source` (string)
- `hidden` (boolean)
- `limit` (number)

Outputs:

- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `radius` | radius | number | `10` | -1000000000 – 1000000000 |
| `rule` | rule | string | `""` | ≤ 256 chars |
| `source` | source | string | `""` | ≤ 256 chars |
| `hidden` | hidden | boolean | `false` |  |

<a id="node-behavior--api-scatter-get"></a>
### Scatter copy (`api.scatter.get`)

The copy at an address (hidden ones too), or null when there is none or it was removed.

Inputs:

- `address` (string)

Outputs:

- `address` (string)
- `source` (string)
- `rule` (string)
- `cell` (vector)
- `position` (vector)
- `rotation` (list)
- `scale` (number)
- `hidden` (boolean)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `address` | address | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-scatter-hide"></a>
### Hide scatter copy (`api.scatter.hide`)

Hide a copy: it is not drawn and does not collide until shown again. False when there is no such copy or it is hidden already.

Inputs:

- `in` "" (exec): takes several wires
- `address` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `address` | address | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-scatter-show"></a>
### Show scatter copy (`api.scatter.show`)

Show a hidden copy again. False when it is not hidden.

Inputs:

- `in` "" (exec): takes several wires
- `address` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `address` | address | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-scatter-remove"></a>
### Remove scatter copy (`api.scatter.remove`)

Remove a copy for the rest of the run (not drawn, no collider). False when there is no such copy (or it is gone already).

Inputs:

- `in` "" (exec): takes several wires
- `address` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `address` | address | string | `""` | ≤ 256 chars |

<a id="graph-behavior--splines"></a>
## Splines

- Spline length (`api.splines.length`): Metres along an object's spline (null when the object carries none or is not loaded). An empty entity means this object.
- Spline point at (`api.splines.at`): The place and cross-section `distance` metres along an object's spline (clamped to its ends; a closed one wraps), or null without one. An empty entity means this object.
- Nearest on spline (`api.splines.nearest`): The nearest place on an object's spline to a world position (`level`: measured across the ground, x and z only), or null without one. An empty entity means this object.

<a id="node-behavior--api-splines-length"></a>
### Spline length (`api.splines.length`)

Metres along an object's spline (null when the object carries none or is not loaded). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-splines-at"></a>
### Spline point at (`api.splines.at`)

The place and cross-section `distance` metres along an object's spline (clamped to its ends; a closed one wraps), or null without one. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `distance` (number)

Outputs:

- `distance` (number)
- `position` (vector)
- `tangent` (vector)
- `right` (vector)
- `up` (vector)
- `width` (number)
- `roll` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `distance` | distance | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-splines-nearest"></a>
### Nearest on spline (`api.splines.nearest`)

The nearest place on an object's spline to a world position (`level`: measured across the ground, x and z only), or null without one. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `position` (vector)
- `level` (boolean)

Outputs:

- `distance` (number)
- `position` (vector)
- `offset` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `level` | level | boolean | `false` |  |

<a id="graph-behavior--surface"></a>
## Surface

- Surface at (`api.surface.at`): The ground at or below a world position, or null where no loaded terrain tile has ground (a hole, off the level).
- Top surface (`api.surface.top`): The highest ground at world x, z, or null where there is none.

<a id="node-behavior--api-surface-at"></a>
### Surface at (`api.surface.at`)

The ground at or below a world position, or null where no loaded terrain tile has ground (a hole, off the level).

Inputs:

- `position` (vector)

Outputs:

- `source` (string)
- `object` (string)
- `height` (number)
- `point` (vector)
- `normal` (vector)
- `slope` (number)
- `layers` (vector)
- `weights` (vector)
- `wetness` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-surface-top"></a>
### Top surface (`api.surface.top`)

The highest ground at world x, z, or null where there is none.

Inputs:

- `x` (number)
- `z` (number)

Outputs:

- `source` (string)
- `object` (string)
- `height` (number)
- `point` (vector)
- `normal` (vector)
- `slope` (number)
- `layers` (vector)
- `weights` (vector)
- `wetness` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `x` | x | number | `0` | -1000000000 – 1000000000 |
| `z` | z | number | `0` | -1000000000 – 1000000000 |

<a id="graph-behavior--voxels"></a>
## Voxels

- Worlds (`api.voxels.worlds`): The loaded worlds' names, in load order.
- Voxels changes (`api.voxels.changes`): The changes swapped in since the previous step, every world's, in swap order.
- Voxels waits (`api.voxels.waits`): The `whenResident` waits answered at this step's start.
- Voxels saves (`api.voxels.saves`): The saves (`save()`) answered at this step's start.
- Voxels paths (`api.voxels.paths`): The paths (`findPath`) answered at this step's start, in the order asked.
- Voxels reaches (`api.voxels.reaches`): The reaches (`reach`) answered at this step's start, in the order asked.
- Voxels mismatches (`api.voxels.mismatches`): The restored chunks found made on other world files than now, since the previous step, and whether the save was kept there.
- Voxel at (`api.voxels.get`): The voxel at a world position, or null where the world is not loaded there (never air for that). Inside a structure: its voxel where its cell is not air, else the world's own.
- Light coverage at (`api.voxels.coverageAt`): How much of the light a cell at a world position blocks, 0 (open) to 1 (solid): the world's own voxels joined with the props marked `affectsLighting` standing in it (never part of the voxels, never saved). In a structure's cell that is not air, the structure's own coverage. Null where the world is not loaded there, or the cell's piece is not built yet.
- Save voxel changes (`api.voxels.save`): Make a save of the game's changes to the world (its structures' too): returns the save's id, answered in `ctx.voxels.saves` at a later step with the save's bytes (and the same as text for a save document).

<a id="node-behavior--api-voxels-worlds"></a>
### Worlds (`api.voxels.worlds`)

The loaded worlds' names, in load order.

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire
- `value` (list)

<a id="node-behavior--api-voxels-changes"></a>
### Voxels changes (`api.voxels.changes`)

The changes swapped in since the previous step, every world's, in swap order.

Outputs:

- `value` (list)

<a id="node-behavior--api-voxels-waits"></a>
### Voxels waits (`api.voxels.waits`)

The `whenResident` waits answered at this step's start.

Outputs:

- `value` (list)

<a id="node-behavior--api-voxels-saves"></a>
### Voxels saves (`api.voxels.saves`)

The saves (`save()`) answered at this step's start.

Outputs:

- `value` (list)

<a id="node-behavior--api-voxels-paths"></a>
### Voxels paths (`api.voxels.paths`)

The paths (`findPath`) answered at this step's start, in the order asked.

Outputs:

- `value` (list)

<a id="node-behavior--api-voxels-reaches"></a>
### Voxels reaches (`api.voxels.reaches`)

The reaches (`reach`) answered at this step's start, in the order asked.

Outputs:

- `value` (list)

<a id="node-behavior--api-voxels-mismatches"></a>
### Voxels mismatches (`api.voxels.mismatches`)

The restored chunks found made on other world files than now, since the previous step, and whether the save was kept there.

Outputs:

- `value` (list)

<a id="node-behavior--api-voxels-get"></a>
### Voxel at (`api.voxels.get`)

The voxel at a world position, or null where the world is not loaded there (never air for that). Inside a structure: its voxel where its cell is not air, else the world's own.

Inputs:

- `x` (number)
- `y` (number)
- `z` (number)

Outputs:

- `material` (number)
- `role` (number)
- `shape` (number)
- `wetness` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `x` | x | number | `0` | -1000000000 – 1000000000 |
| `y` | y | number | `0` | -1000000000 – 1000000000 |
| `z` | z | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-voxels-coverage-at"></a>
### Light coverage at (`api.voxels.coverageAt`)

How much of the light a cell at a world position blocks, 0 (open) to 1 (solid): the world's own voxels joined with the props marked `affectsLighting` standing in it (never part of the voxels, never saved). In a structure's cell that is not air, the structure's own coverage. Null where the world is not loaded there, or the cell's piece is not built yet.

Inputs:

- `x` (number)
- `y` (number)
- `z` (number)

Outputs:

- `value` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `x` | x | number | `0` | -1000000000 – 1000000000 |
| `y` | y | number | `0` | -1000000000 – 1000000000 |
| `z` | z | number | `0` | -1000000000 – 1000000000 |
