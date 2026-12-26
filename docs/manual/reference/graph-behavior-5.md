# Graph: Visual script (part 5, from Set look (`api.look.set`))

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Visual script node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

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
- Set bus volume (`api.audio.setBusVolume`): Mix a bus (sfx, music, voice, ui) or the master over them all to `volume` (0–1) over `seconds` (0), on top of the player's volume setting.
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

Mix a bus (sfx, music, voice, ui) or the master over them all to `volume` (0–1) over `seconds` (0), on top of the player's volume setting.

Inputs:

- `in` "" (exec): takes several wires
- `volume` (number)
- `seconds` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `bus` | bus | enum | `"sfx"` | `sfx`, `music`, `voice`, `ui`, `master` |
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
| `bus` | bus | enum | `"sfx"` | `sfx`, `music`, `voice`, `ui`, `master` |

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

<a id="node-behavior--api-voxels-save"></a>
### Save voxel changes (`api.voxels.save`)

Make a save of the game's changes to the world (its structures' too): returns the save's id, answered in `ctx.voxels.saves` at a later step with the save's bytes (and the same as text for a save document).

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire
- `value` (number)

<a id="graph-behavior--navigation"></a>
## Navigation

- Nearest place to stand (`api.nav.nearest`): The place nearest to a point where a walker can stand, at most `within` metres away (default 2, at most 5), on the floor. Null when there is none, or the floor there has not been read yet: the first time somebody asks about a place that takes a few steps. `radius` and `height` are the walker's, as for `findPath`.
- Can walk straight (`api.nav.straight`): Whether a walker gets from one point to another going straight: no wall, no ledge and nothing it does not fit past in between (false also as long as the floor there has not been read). `radius` and `height` are the walker's, as for `findPath`.

<a id="node-behavior--api-nav-nearest"></a>
### Nearest place to stand (`api.nav.nearest`)

The place nearest to a point where a walker can stand, at most `within` metres away (default 2, at most 5), on the floor. Null when there is none, or the floor there has not been read yet: the first time somebody asks about a place that takes a few steps. `radius` and `height` are the walker's, as for `findPath`.

Inputs:

- `point` (vector)
- `within` (number)
- `radius` (number)
- `height` (number)

Outputs:

- `value` (vector)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `point` | point | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-nav-straight"></a>
### Can walk straight (`api.nav.straight`)

Whether a walker gets from one point to another going straight: no wall, no ledge and nothing it does not fit past in between (false also as long as the floor there has not been read). `radius` and `height` are the walker's, as for `findPath`.

Inputs:

- `from` (vector)
- `to` (vector)
- `radius` (number)
- `height` (number)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `from` | from | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `to` | to | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="graph-behavior--walker"></a>
## Walker

- Walk to (`api.walker.go`): Sends a walker to a point (world metres; the floor under it, down to 2 m, is meant). `speed` (m/s): its own when absent. `within` (m, default 0.1): this near is near enough. When it is there `ctx.events` has `arrived`, when there is no way there `blocked`. An empty entity means this object.
- Stop walking (`api.walker.stop`): A walker stops where it is, and its patrol too. An empty entity means this object.
- Face a point (`api.walker.face`): A walker faces a point (world metres), standing or walking, until it is told to face something else: call it every step for something that moves. Without a point it faces where it goes again, and stays as it is while it stands. An empty entity means this object.
- Walker state (`api.walker.get`): What a walker does now (null: the object is none). An empty entity means this object.

<a id="node-behavior--api-walker-go"></a>
### Walk to (`api.walker.go`)

Sends a walker to a point (world metres; the floor under it, down to 2 m, is meant). `speed` (m/s): its own when absent. `within` (m, default 0.1): this near is near enough. When it is there `ctx.events` has `arrived`, when there is no way there `blocked`. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `to` (vector)
- `speed` (number)
- `within` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `to` | to | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-walker-stop"></a>
### Stop walking (`api.walker.stop`)

A walker stops where it is, and its patrol too. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-walker-face"></a>
### Face a point (`api.walker.face`)

A walker faces a point (world metres), standing or walking, until it is told to face something else: call it every step for something that moves. Without a point it faces where it goes again, and stays as it is while it stands. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `at` (vector)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-walker-get"></a>
### Walker state (`api.walker.get`)

What a walker does now (null: the object is none). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `status` (string)
- `speed` (number)
- `left` (number)
- `to` (vector)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="graph-behavior--senses"></a>
## Senses

- Whom somebody has noticed (`api.senses.best`): Whom somebody has on their mind most (null: nobody): the nearest of those it sees and has noticed, else whom it noticed and saw or heard last, else whom it is surest of. An empty entity means this object.
- What somebody knows of another (`api.senses.of`): What somebody knows of one other (null: nothing). An empty entity means this object.
- Make a noise (`api.senses.noise`): Somebody or something makes a noise at a point (world metres), which carries `reach` metres: who has the component and is nearer hears it, one with sharp ears from further away. Walls take half of that, unless one sees where it comes from. `name` says what it was (at most 64 characters), `from` who made it: whoever looks out for them knows then where they are, without being sure.
- Tell of somebody (`api.senses.tell`): Somebody is told of somebody: where they are (their place now when `at` is absent), and how sure that is (0 to 1, default 1). A guard who has noticed somebody tells the others. An empty entity means this object.
- Forget somebody (`api.senses.forget`): Somebody forgets somebody, or everybody. No event tells of it. An empty entity means this object.
- Look at a point (`api.senses.look`): Somebody looks at a point (world metres), as far as they turn their head (75° to each side), until they are told to look at another one; without a point they look where they face again. Their model does not turn its head by itself: an animator's look-at does. An empty entity means this object.
- Be as tall as (`api.senses.crouch`): Any object, with the component or not, is so tall just now (m; without a height as tall as its body again): who crouches or lies shows less of themselves, and sees from lower down. A player's height is known by itself. An empty entity means this object.
- Be easy to notice (`api.senses.visible`): How easily any object is noticed (0 to 10, 1 at first): in the dark or in a bush less, in a bright light more. At 0 nobody sees it. An empty entity means this object.

<a id="node-behavior--api-senses-best"></a>
### Whom somebody has noticed (`api.senses.best`)

Whom somebody has on their mind most (null: nobody): the nearest of those it sees and has noticed, else whom it noticed and saw or heard last, else whom it is surest of. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `other` (string)
- `seen` (boolean)
- `sure` (number)
- `at` (vector)
- `height` (number)
- `point` (vector)
- `velocity` (vector)
- `since` (number)
- `by` (string)
- `share` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-of"></a>
### What somebody knows of another (`api.senses.of`)

What somebody knows of one other (null: nothing). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `other` (string)

Outputs:

- `other` (string)
- `seen` (boolean)
- `sure` (number)
- `at` (vector)
- `height` (number)
- `point` (vector)
- `velocity` (vector)
- `since` (number)
- `by` (string)
- `share` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `other` | other | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-noise"></a>
### Make a noise (`api.senses.noise`)

Somebody or something makes a noise at a point (world metres), which carries `reach` metres: who has the component and is nearer hears it, one with sharp ears from further away. Walls take half of that, unless one sees where it comes from. `name` says what it was (at most 64 characters), `from` who made it: whoever looks out for them knows then where they are, without being sure.

Inputs:

- `in` "" (exec): takes several wires
- `at` (vector)
- `reach` (number)
- `name` (string)
- `from` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `at` | at | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `reach` | reach | number | `0` | -1000000000 – 1000000000 |
| `name` | name | string | `""` | ≤ 256 chars |
| `from` | from | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-tell"></a>
### Tell of somebody (`api.senses.tell`)

Somebody is told of somebody: where they are (their place now when `at` is absent), and how sure that is (0 to 1, default 1). A guard who has noticed somebody tells the others. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `other` (string)
- `at` (vector)
- `sure` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `other` | other | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-forget"></a>
### Forget somebody (`api.senses.forget`)

Somebody forgets somebody, or everybody. No event tells of it. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `other` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `other` | other | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-look"></a>
### Look at a point (`api.senses.look`)

Somebody looks at a point (world metres), as far as they turn their head (75° to each side), until they are told to look at another one; without a point they look where they face again. Their model does not turn its head by itself: an animator's look-at does. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `at` (vector)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-crouch"></a>
### Be as tall as (`api.senses.crouch`)

Any object, with the component or not, is so tall just now (m; without a height as tall as its body again): who crouches or lies shows less of themselves, and sees from lower down. A player's height is known by itself. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `height` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-visible"></a>
### Be easy to notice (`api.senses.visible`)

How easily any object is noticed (0 to 10, 1 at first): in the dark or in a bush less, in a bright light more. At 0 nobody sees it. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `ease` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `ease` | ease | number | `0` | -1000000000 – 1000000000 |

<a id="graph-behavior--camera"></a>
## Camera

- Activate camera (`api.camera.activate`): Enable a virtual camera and bring it in front of the cameras of its priority (it goes live unless a higher priority is enabled). `false` when there is no such camera.
- Deactivate camera (`api.camera.deactivate`): Disable a virtual camera (the view blends to the next one, or to the default pose when none is left).
- Set camera priority (`api.camera.setPriority`): Set a camera's priority (−1000–1000; the enabled camera with the highest is live).
- Set camera target (`api.camera.setTarget`): Point a camera at another target entity ('' for none). An empty entity means this object.
- Set camera rig (`api.camera.set`): Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset, how fast it turns (rotateSpeed: degrees a second at full input; pointerSpeed: degrees for 100 pixels of mouse movement), and a first person camera's lean (−1 left to 1 right; null gives it back to its
- Turn camera (`api.camera.turn`): Turn a camera by whole steps (an orbit-a-point camera: its turn step; positive turns left).
- Shake camera (`api.camera.shake`): Shake the view: up to `amplitude` metres (and `rotation` degrees), `frequency` times a second (default 8), fading out over `seconds`. Seeded: the same run shakes the same way (`seed` picks another pattern).
- Kick camera (`api.camera.kick`): Kick the view and let it swing back within `seconds` (default 0.3): a shot's recoil, a blow. `up`, `side` (to the right) and `roll` (tilted to the right) are degrees at its height, an eighth of the way in. Kicks add up. What a script aims through the view (`screenToRay`) goes where the kicked view looks. For a recoil the player has to pull back down, turn the camera itself too (`set` its pitch). `
- Set see-through (`api.camera.setSeeThrough`): Change see-through (each field optional; the rest stay as the project or an earlier call set them): what stands between the camera and a subject thins to a dither in a soft circle round it. Whether it is on is the live camera's choice (its occlusion mode) until a call names `enabled`, which then holds over every camera; `enabled: null` gives it back to the cameras. `subjects` are entity ids (as ma
- Live camera (`api.camera.live`): The live virtual camera, or null while none is (the view holds the default pose).
- Camera blending (`api.camera.blending`): A blend between two cameras is in progress.
- Camera state (`api.camera.get`): A virtual camera's live rig values, or null when there is no such camera.
- World to screen (`api.camera.worldToScreen`): Where a world point appears on screen (x, y 0–1 from the top left), how far in front of the camera it is, and whether it is in view.
- Screen to ray (`api.camera.screenToRay`): The ray from the camera through a screen point (x, y 0–1 from the top left): its origin and unit direction.

<a id="node-behavior--api-camera-activate"></a>
### Activate camera (`api.camera.activate`)

Enable a virtual camera and bring it in front of the cameras of its priority (it goes live unless a higher priority is enabled). `false` when there is no such camera.

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `time` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `blend` | blend | enum | `"cut"` | `cut`, `linear`, `eased`, `none` |

<a id="node-behavior--api-camera-deactivate"></a>
### Deactivate camera (`api.camera.deactivate`)

Disable a virtual camera (the view blends to the next one, or to the default pose when none is left).

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `time` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `blend` | blend | enum | `"cut"` | `cut`, `linear`, `eased`, `none` |

<a id="node-behavior--api-camera-set-priority"></a>
### Set camera priority (`api.camera.setPriority`)

Set a camera's priority (−1000–1000; the enabled camera with the highest is live).

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `priority` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `priority` | priority | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-camera-set-target"></a>
### Set camera target (`api.camera.setTarget`)

Point a camera at another target entity ('' for none). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `entityId` "target" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `entityId` | target | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-camera-set"></a>
### Set camera rig (`api.camera.set`)

Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset, how fast it turns (rotateSpeed: degrees a second at full input; pointerSpeed: degrees for 100 pixels of mouse movement), and a first person camera's lean (−1 left to 1 right; null gives it back to its

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `distance` (number)
- `yaw` (number)
- `pitch` (number)
- `progress` (number)
- `railSpeed` "rail speed" (number)
- `fovY` "fov y" (number)
- `letterbox` (number)
- `point` (vector)
- `targetOffset` "target offset" (vector)
- `rotateSpeed` "rotate speed" (number)
- `pointerSpeed` "pointer speed" (number)
- `lean` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
