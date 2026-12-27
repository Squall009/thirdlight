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
5. **People with a day** in the street sample: places to be and things to do there by the clock, who greets, makes way,
   runs from danger and comes back; as a pack, `packs/townspeople`, from which the street is put together and which any
   project can have.
6. **The guards' scripts as a pack** too, from which the shooter sample takes them.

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

### 2. Walking (2026-12-26)

An object with a `walker` goes where `ctx.walker.go` sends it, or from waypoint to waypoint of its patrol. In the running
game, page and worker alike: round a wall through the only opening, up steps and down a ramp, after the player at their
pace, the other way when a door shuts before it, on after a push, a throw and a load of a save.

Among others it tries out some forty velocities ten times a second and takes the one that leads on and runs into nobody.
That alone was not enough: two who met in a doorway stood there for seconds and then passed through each other. So a
place too narrow for two has a turn (`Passages`), which goes by who would be there first, and who waits stands beside
the door. Groups from both sides through one door, six trials of each kind on open ground with one wall; the last one
is at their place after, and the nearest any two came to each other (their middles; they touch at 0.6 m, brush at less):

| Through a door of | 1 and 1 | 3 and 3 | 5 and 5 | 8 and 8 |
|---|---|---|---|---|
| 0.9 m | 9 s, 0.74 m | 13 s, 0.58 m | 17 s, 0.61 m | 38 s, 0.26 m |
| 1.2 m | 9 s, 0.74 m | 13 s, 0.62 m | 20 s, 0.61 m | 36 s, 0.22 m |
| 1.6 m | 9 s, 0.70 m | 11 s, 0.63 m | 24 s, 0.60 m | 35 s, 0.19 m |

Alone the way takes 6 to 8 s. Eight from each side still brush past one another in the crush, and at an opening of 2 m,
where two pass and nobody waits, they jam (up to a minute): lanes are not made.

| What | Measured in the simulation here (one CPU core of a build machine) |
|---|---|
| 100 people under way at once among 40 crates on 54 × 54 m | 0.5 ms a step |
| 300 of them | 1.6 ms a step (most: 3.4 ms in one of a hundred steps) |
| One who stands | nothing |

Tried and let go: going round those who stand as round any other ground to avoid (a gap a little too small counted as
little as the way round it, and people squeezed through), and the nearest one first at a door (two side by side took the
turn from each other several times a second). Found on the way: D2541, D2542.

### 3. Eyes, ears and places (2026-12-26)

An object with `senses` notices others by itself, and its script hears of it (`onNotice`, `onHear`, `ctx.senses`; On
notice, On hear and On walk in visual scripts). In the running game, page and worker alike: a guard sees the player pass
an opening in a wall, is sure of them after some tenths of a second, tells another one who has not seen them, knows for
half a second longer where they went, walks there, and sees them again. Not through the wall, but through a pane of
glass, and past people. A shot behind the wall is heard half as far. A save keeps whom everybody knows of.

`ctx.nav.findPlaces` goes out over the floors from where somebody stands and tries out what is beside something solid,
the nearest by the way first: out of sight of given eyes for one who crouches there (head, shoulders, knees), and with a
clear view of a given point after getting up or stepping aside. Behind a wall 1.2 m high it finds the places a person
would take; for one who stays upright it goes on to the wall that is high enough.

| What | Measured in the simulation here (one CPU core of a build machine) |
|---|---|
| 100 guards who look out for one player, among 40 crates on 54 × 54 m | 0.07 ms a step |
| 300 of them | 0.14 ms a step |
| 100 people who all look out for each other | 0.27 ms a step (most: 2 ms in one of a hundred steps); each has a turn three to four times a second then, not ten |
| Cover within 15 m, asked for in a level whose floors are known | found 15 steps later, 0.25 ms a step meanwhile |
| The first time anybody asks for a place, the code still cold | 1.9 ms in its worst step |

A look is one or two rays. All looks together have 4,000 a second, and the search for a place counts each of its rays,
so neither a crowd nor a fight makes a step late.

Tried and let go: how much of somebody shows taken from all six points of their body from the first look on, though only
two had been looked at (it took a third longer to notice anybody), and a pace of its own for the first search for a place
(0.6 ms less in its worst step, the answer twice as late).

### 4. Guards in the shooter sample (2026-12-26)

The course has a sixth part, the depot: containers, a shelter and some twenty things to hide behind, two guards on
rounds and two at a post, and a key that skips to it. Nothing there is marked for them. They are one script (`guard`:
what it does and what next, how its body does it) over `senses`, `walker` and `ctx.nav`, and a list in the library of
whose turn it is, which everyone keeps for himself from the messages all of them hear.

Played by a computer player and looked at in pictures and a clip of the exported game: they notice somebody at the gate
after some tenths of a second, call out, are behind cover two to four seconds later, come out by turns, kneel where the
cover is low, reload behind it, come round the side of who stays put, stagger and go down, and come to look where they
last saw or heard somebody. Somebody who stands still at the gate lasts about six seconds once they have seen them,
crouched behind the first barrier about seventeen; a player who shoots well puts all four down.

| What | Measured in the simulation here (one CPU core of a build machine) |
|---|---|
| A step of the whole course with the four asleep, and in the fight | 2.0 ms; 1.9 to 2.5 ms |
| The longest step after the first one | 7.4 ms |

What the engine lacked for it, each for anybody's characters: animators are told which way somebody goes from where they
face (`velocityX`, `velocityZ`), so that who keeps the eyes on something steps aside and back. Found on the way: D2543.

Tried and let go: aiming at where the player must be behind a wall (a row of guards who point their rifles at concrete),
and the alarm outlasting the player (who starts again was met at the gate).

### 5. People with a day (2026-12-27)

Five scripts and a library, `packs/townspeople`: the Day (the clock, the light by the hour, who is at which place, whose
turn it is to talk, what is said), a person, a place, a front door, a street lamp. A person's day is a line of text,
`7 work, 12 sits | talks, 13 work, 21 home`; a word is no more than the name of a kind of place and of the animator's
state for it, so something new to do needs no script. Eighteen movements are made for it (`build-clips.mts`): sitting down,
sitting, getting up, sweeping, lighting a lamp, working at a counter, shopping, handing over, looking, waiting, cowering,
a start, a greeting, a complaint, a shove. How to use it: `docs/manual/guides/townspeople.md`.

The street is put together from it: 58 people with a home and a day each, 20 front doors, 3 stalls with their keepers,
14 meeting points, 10 benches, 12 lamps and two who light them, two guards who relieve each other, five children who play
tag, and the light of dawn, day, dusk and night.

Played by a computer player and looked at in pictures and clips of the exported game, through a whole day and through a
bang in the crowd: near it nearly everybody starts, many run into a house or out of its sight, some duck where they are,
the guard comes and looks, and 40 seconds later nearly all are at what they did or on their way back to it. In a day
played by jumps nobody gets stuck. A house may be solid: the open doorway is dark then, and the doorstep is as far as they
get.

| What | Measured in the simulation here (one CPU core of a build machine) |
|---|---|
| A step of the street, mean (before: 70 people who patrolled and stood about) | 3.9 ms (2.4 ms) |
| Of its 58 people on their feet at a time by day; at home at half past nine in the evening | 20 to 34; 47 |
| Making a project from the template (before the last step of this part) | 9 s (20 s) |

What the engine lacked for it, each for anybody's use: a prefab's copy that gets its name and values in the command that
places it, and objects made together that later commands of a pack can name. Found on the way: an object whose material
glows from the start lost its textures.

### 6. The guards as a pack (2026-12-27)

`packs/guards`: the guard's script and a library out of the shooter sample, made to stand on their own. Whom a guard is
after its Senses say, so the same script is an enemy, somebody on the player's side who goes along with them, one of two
gangs, or a guard of the town. What takes a guard's Health hurts it: any weapon of any game. For a game without one the
pack has a gun for the player, with their health, its rounds and another start. The rifle, the armour, the 26 movements,
the sounds and the lines on the screen came along; the sample takes all of them from the pack and adds only where its
guards stand. How to use it: `docs/manual/guides/guards.md`.

Tried in the 3D starter, set up as its guide says, by a computer player and in pictures: the player's own character holds
the gun, two guards are beaten and a gate opens, an ally comes along, fights, falls and gets up; with two players at one
machine; and online, where the guards think on the server and each gun works on its player's machine.

| What | Measured in the simulation here (one CPU core of a build machine) |
|---|---|
| A step with 12 guards in a fight, before and after what was found on the way | 2.1 ms; 1.4 ms |
| 12 at their posts; 12 who wait for their signal | about 1.4 ms; about 1.1 ms (without them 0.2 to 0.6) |

What the engine lacked for it, each for anybody's use: a pack that brings the tags and the buttons it needs, clips that
play on every model with the same bones, somebody with a collider who walks a round, and one player's screen in a game
without player settings. Found on the way: D2545 to D2549.
