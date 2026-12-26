# Characters that act by themselves

Owner, 2026-12-26: "better ai systems for NPCs and enemies after those get merged should be next on the list", as
offered: enemies for the shooter sample that take cover, flank and react to being hit, and people who are more than
scenery. As many pull requests as it takes.

The engine stays free of a genre. What a character needs to act by itself is general: a way through the level, legs that
walk it, eyes and ears, a place out of sight. Whom it hates, when it runs and what it does all day are a game's scripts,
and the samples' scripts are written to be read, changed and taken along.

## What was missing

| Need | Before | Part |
|---|---|---|
| A way through the level | only in voxel worlds (`ctx.voxels.findPath`), and only round what is made of voxels; in a level built of models nothing knew where one can walk | 1 |
| Walking there | `ctx.character.walkTo` walks a player's character straight at a mark; everybody else is moved by a patrol that goes in straight lines through walls, or by a script that sets the place every step | 2 |
| Noticing | a script casts its own rays each step, one script after another within the 1,024 a step allows | 3 |
| Remembering, hearing | nothing | 3 |
| A place to hide, to shoot from, to come round a side | nothing; the shooter's own player looks for cover with rays | 3 |
| Enemies | training guns that turn on a foot | 4 |
| People with a day of their own | a patrol | 5 |

## The parts, one pull request each

1. **A way through any level** (`@thirdlight/nav`, `ctx.nav`). What characters collide with, read as floors a body
   fits on: made a piece at a time while the game runs, only where somebody asks, and again where a thing that stood
   there moved. Ways that keep off walls where there is room and are pulled straight. Nothing in a level is marked or
   baked for it.
2. **Walking** (component `walker`, `ctx.walker`). An object that goes where it is told: speed, acceleration and
   turning as fields, round others in its way, at the floor's height, with a new way when the old one is shut. A patrol
   on such an object walks round what stands between its points.
3. **Eyes, ears and places** (component `senses`, `ctx.senses`; `ctx.nav.findPlaces`). Who is seen, how surely, and
   where they were last; noises with a reach; places that hide somebody from given eyes, and from where one sees them.
   The engine spreads the rays over the steps.
4. **Guards in the shooter sample.** Posts and rounds, alarm, cover, bursts in turns, flanking, falling back, a flinch
   and a fall when hit. The look and the movements are made (`first-person-shooter.md`, part 6).
5. **People with a day** in a second sample: places to be and things to do there by the clock, who greets, makes way,
   runs from danger and comes back. Then the scripts of 4 and 5 as a pack for any project.

## Rules it is built by

- **Counted, not timed.** Every search and every tile is spent in counted work a step, never in milliseconds, so a run,
  its replay, the page and the worker answer alike in the same step, and no question makes a frame late.
- **What holds a character is what it walks round.** The map reads the colliders the physics world holds (props, block
  and voxel ground, splines), not a second description of the level. People and animals are not in it: they are
  walked round, not planned round.
- **Costs nothing unasked.** A game that has no walker and asks no way makes no map.
- **Sizes are data.** One map serves every width up to 1.5 m of radius; each height of walker (a person, a dog) has its own floors.

## Results

### 1. A way through any level (2026-12-26)

`ctx.nav` leads through the shooter sample's level, which was built without a thought of it: 143 solid bodies on 30 × 42 m,
walls with doorways, a low opening and a crawl way, crates, sandbags, barriers, containers and a shelter. The picture of its
floors and sixty ways between places picked at random was looked at: each goes round what stands there and through the
doorways, and where only a hole to crawl through joins two places it ends as near as somebody upright gets.

| What | Measured in the simulation here (one CPU core of a build machine) |
|---|---|
| First answer in that level | after about 60 steps (half a second) |
| Most work in one step, the program's code still cold | 3.9 ms; warm 0.1 to 0.3 ms |
| 60 ways asked for in one step | all answered 80 to 190 steps later |
| A field of 60 × 60 m with a thousand crates | first answer after 170 steps at 60 Hz |
| A level at rest, nobody asking | nothing |

Tried and let go: reading a whole tile of 16 m in one go (12 to 17 ms in the step that did it, all of it code that had
never run), and one pace for reading and searching (a crowd that asked kept the floors from being read). The work now
goes in pieces of about a hundredth of a millisecond, and the pace of each kind starts slowly and picks up as it gets done.

Found on the way: D2540.
