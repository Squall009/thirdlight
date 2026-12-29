# Answer to Explosive Destiny, 2026-12-29: sound in buildings, and more sounds than voices

Your sections 1 and 2. The other sections are answered on their own.

**Sound in buildings (1).** On by default, nothing to place: walls, floors and closed doors between a sound and the
listener make it quieter and duller, a doorway, a window or a blown hole lets it through again, and the place the
listener is in echoes. How it works and what each number means: [Walls and rooms](../manual/features/audio.md#walls-and-rooms).

- **Materials.** Every voxel material goes by its density until you say otherwise, so brick muffles more than wood
  already. Give your tiles `voxel.acoustics.echo` 0.95; soft interiors (carpet, curtains) 0.1.
- **Doors** are heard through their colliders, 0.5 each. A steel door: `muffle` 0.8 on its collider. A fence, a grate, an
  invisible trigger wall: 0.
- **The player's own sounds** (the gun in hand, a radio voice): `{ muffle: 0 }`. One without a position echoes only with
  `{ echo: 1 }`.
- **Rooms with holes** echo as rooms: the echo does not ask `regionAt`, it looks at how enclosed the listener is.
- **Checked** with a real house: the shot behind its closed brick wall, its door switched off and on, a hole blown with
  `ctx.voxels.damage`. In a browser render of the same shot at the same 10 m, the wall takes about 32 dB of what is over
  2 kHz, and the hole gives it back. Not judged by ear in your levels yet: tell us where it is too much or too little
  (`audio_muffling`, `audio_echo` scale all of it).
- **Cost:** 32 sounds in a dense town, most behind walls: about 0.4 ms of simulation work a frame; a shot behind a closed
  wall about 1 ms as it is fired.
- **Not built:** a sound behind a wall is still heard from its own direction, not from the opening it comes through.

**More than 16 looping sounds (2).** A scene may hold any number; the 16 loudest where the player is play, and the others
take over as the player walks: [More sounds than voices](../manual/features/audio.md#more-sounds-than-voices).
