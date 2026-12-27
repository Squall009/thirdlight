# Several players

Several people in one game: up to four at one machine, each on a device of
their own, and up to 64 in the game once other machines take part
([Playing together online](playing-online.md)).
Everybody plays with the project's one set of input actions, drives a
character of their own, and can join while the game runs. Step by step:
[the co-op guide](../guides/co-op.md); a game to start from: the
[Co-op starter](projects.md).

A project without player settings is a game of one player, and nothing on
this page changes it. The players at one machine look at one picture together
or [each have their own](#the-screen).

## Player settings

**File → Project Settings… → Players → Add players** makes it a game of two,
where the second player joins with a press. The fields
([`players`](../reference/content-blocks-behavior-groups.md#content-players); MCP:
`setPlayers`):

- **Most players**: in one game, every machine counted (1–64).
- **On one machine**: at most four, because a browser gives a page four
  gamepads. Empty: as many as the game takes, up to four.
- **At the start**: how many are there when the game starts. `0` starts with
  nobody, for a game that opens on a "press a button to join" screen.
- **Others join**: by pressing a button on a gamepad nobody plays with, or
  only when a script or a menu lets them in.
- **Join action**: the input action whose press joins, in place of a
  gamepad's Start button. With a key bound to it, the keyboard can join too
  while the first player plays on a gamepad.
- **Character**: the prefab a player plays as when no character is placed
  for them. Its root needs a Player controller.
- **Appears**: beside a player who is already there, or at the active player
  spawn.
- **Nobody plays it**: what a placed character does while its player is not
  there (see below).
- **Screen**: one picture for everybody at the machine, a split screen, or
  one picture that splits when they walk apart ([below](#the-screen)).

## Who drives which character

- **A placed character** belongs to the player its Player controller names
  (**Player**: 1, 2, …; 1 when nothing is set). Until that player joins it is
  not in the game: it is not drawn, triggers and bumps do not know it, and
  its scripts wait. With **It stays, scripts can move it** it stands where it
  is instead, so a script can play the companion until a friend takes over.
- **A copy.** A player without a placed character gets a copy of the
  *Character* prefab when they join. It goes with them to the next level and
  is removed when they leave.
- **After they left.** The next one begins anew. A placed character waits as
  its scene has it: its scripts start over (they get `onDisable` and
  `onDestroy`), its health is full, and what scripts changed on it and on
  what is under it is undone. Keep what should outlast a player, such as
  coins, in a script on another object, by the player's number. A character
  that stays in the game without a player goes on as it is.
- **Where they appear.** Beside another player: the first free place next to
  them, on ground of about the same height. With nobody there yet, at the
  active player spawn.
- **Something else.** `ctx.players.drive(slot, entityId)` puts a player in
  control of another object: another character, or a vehicle whose script
  reads `ctx.input`. Their own character stands still meanwhile, and
  `drive(slot, itsId)` gives it back.

Players pass through each other, and rays and overlap queries do not see
them (as with [several controllers](scenes-and-cameras.md#several-player-controllers-local-co-op)
in a game without player settings).

## Whose device is whose

- The **first player** has the keyboard, the mouse and one gamepad: the first
  one they use. First is whoever has been at this machine longest, whatever
  their number. When they leave, the next one is.
- **Everybody else** has one gamepad, the one they joined with. Its buttons
  drive the menus as well.
- **Joining.** Start (or the join action) on any other gamepad lets one more
  player in while there is room. That press does nothing else: no jump, no
  pause menu.
- **One gamepad beside a keyboard.** While somebody may still join, a gamepad
  the first player only tried can let a friend in. It is theirs once they
  have played on it for about two seconds, or at once when they did not play
  on the keyboard before.
- **Unplugged.** The player keeps their place and gets the next free gamepad
  somebody presses a button or pushes a stick on. So does a player who was in
  the game from the start.
- **Nobody there.** Start on any gamepad, or Enter or Space, brings the first
  player in.
- **Coming back.** Who joins gets the lowest number nobody has, so player 1
  may come after player 2. They take nothing from who is there: everybody
  keeps their device, their character and their part of the screen.
- **Labels.** Each player reads the button names of their own gamepad: a
  prompt made in a character's script with `ctx.input.glyph(…)` shows an Xbox
  button to one player and a PlayStation button to another.

A gamepad binding that names a pad (pad 1–4) is for games without player
settings. With them, name none: every binding then reads each player's own
gamepad, while one that names a pad works only for whoever has that one.

## The screen

**Project Settings → Players → Screen** says what the players at one machine
look at:

- **One for everybody** (as long as nothing is set): one picture, which
  follows the first player. For a game whose camera shows the whole place.
- **Split screen, one each**: a picture for each player through their own
  camera, in their own part of the screen. Whoever plays alone has all of it;
  it is parted when somebody joins, and whole again when they leave.
- **One together, split apart**: one picture while the players are together,
  one each while they are apart ([below](#one-picture-that-splits)).

**Two**, **Three** and **Four players** say how it is parted: side by side,
one above the other, a quarter each, or the first player on top and the
others below. The first player has the first part, and who joins comes after
the others. **Line** and **Line color** draw the line between them.

- **Cameras.** One camera in the scene is enough for everybody: a camera that
  follows a player's character follows each player's own in their picture,
  and each turns it on their own device. A camera under a character is that
  player's alone. While everybody looks through one standing camera (a
  cutscene's shot), it is drawn once, over the whole screen.
- **HUDs and menus.** A HUD is there for each player, in their part and with
  their values; a menu is there once, over everything
  ([details](ui.md#several-players-at-one-machine)).
- **Sound.** There is one pair of speakers: a sound in the world is heard as
  the player nearest to it hears it.
- **The world.** A block world is loaded and drawn in full detail round every
  player, however far apart they are, within the one memory limit of its
  [quality level](performance.md).
- **What it costs.** All pictures show one scene: its objects and textures,
  the shadows, the light, the effects and the block world are there once, for
  everybody. A picture adds the search for what it shows and what is hidden
  behind something, its own draws, and the pixels of its part with their image
  effects. Players far from each other cost more than players side by side, as
  each has the ground and the shadows round them. The profiler's memory table
  then counts the shade of far land, the fog and the ripples once for each of
  them, so those rows can stand over their budget. Try a game at the number of
  players it takes.

### One picture that splits

With **Pictures** on *One together, split apart* the scene's camera follows
the middle of the players and backs away to keep everybody in the picture.
When that is not enough the picture splits into one for each player, and it
joins again when they meet. Nothing else has to be set up.

It splits when

- they are too far apart: the camera would have to stand back further than
  **Backs away up to** (`backAway`, times its own distance; 1: it never backs
  away),
- a wall comes between them or hides one of them for a moment, with a follow
  camera that walls pull in ([**Occlusion**](scenes-and-cameras.md#what-stands-in-a-cameras-way):
  Pull in). One that sees through walls keeps the one picture,
- one of them looks through another camera: a camera zone they walked into,
  one a script switched to for that player.

It joins again when the one picture can show everybody with some room to
spare.

- **The line.** With two players it lies across the way from one to the
  other and turns with them, so each is on their own side of it. **Line
  turns** off keeps it as **Two players** says. Three and four players always
  have the parts set for them.
- **How fast.** **Splits in** (`joinTime`) is how long it takes to split and
  to join. Somebody who was put far away (a teleport, a respawn) has their
  own picture at once. So it is at a cut to another shot for everybody: a
  cutscene's camera has the whole screen from its first frame.
- **Narrow pages.** When it splits is the same on every screen, so that a
  game plays the same everywhere. On a page narrower than 4:3 (a phone held
  upright) the one picture shows more to both sides, through a wider lens, as
  its players walk apart.
- **Who turns the camera.** Everybody turns the one picture; once it is
  split, each turns their own. A camera that keeps its direction suits this
  best: the pictures then look the same way before and after.
- **HUDs** stay in the parts set for that many players, whatever way the line
  lies, so nobody has to look for their own. With
  [Mirror by its side](ui.md#several-players-at-one-machine) each is in the
  corner of the screen next to its player, and out of the middle of the one
  picture. What hangs over something in the world (a name, a prompt) goes to
  the picture that shows it.
- **See-through and grass**: in the one picture a wall opens for every
  player, and the grass bends round each of them.
- **The mouse.** The middle of a player's picture is straight ahead for them,
  in the one picture and in their own.
- **Bright and dark.** A camera with **Auto exposure** goes by what its player
  sees of the screen. By the time the pictures are one they are equally
  bright.
- **What it costs.** Together as much as one picture; split by an upright or
  a flat line, about as much as a split screen that stays. The more the line
  between two players lies aslant, the more of each picture is drawn: the box
  round its part. Each picture takes the memory of one as large as the
  screen, from the start.

A camera in first person has no picture that holds everybody: with one the
screen stays split.

## Scripts

A script on a player's character, or on anything under it, is that player's:

- `ctx.input` is their input, on their device. It also shakes their gamepad
  and no other ([rumble, triggers, touchpad](input.md#past-the-buttons));
  `player.input` does the same from any script.
- `ctx.camera` is their view, and `ctx.ui` what they see: a shake, a lock-on
  camera or a health value is for them alone. (With one picture for
  everybody the camera is everybody's.)
- A call that names no player means their character:
  `ctx.character.impulse([0, 6, 0])`, `ctx.lifecycle.respawn()`,
  `ctx.game.health()`, `ctx.physics.characterState()`, and the intents and
  visual-script nodes that drive a character.

So a character's script written for one player works on everybody's
character without a change. Every other script (a door, the game's rules)
reads the first player's input at this machine and means the first player's
character; it names another one with an object id. What it does with
`ctx.camera` and `ctx.ui` is for everybody, and `ctx.players.get(2)?.camera`
and `.ui` are one player's from anywhere.

[`ctx.players`](../reference/script-types-behavior-nav.md#script-type-behavior-players)
says who plays:

```ts
for (const p of ctx.players.joined) ctx.ui.set('hud.message', `Player ${p.slot} is here`);
const prey = ctx.players.nearest(guardPosition)?.entityId; // whom a guard goes for
const all = ctx.players.list.every((p) => p.input.held('interact')); // everybody holds the button
```

- `list`, `local`, `count`, `max`, `get(slot)`, `of(entityId)` and
  `nearest(position)` read; `joined` and `left` hold who came and went since
  the last step. `local[0]` is the first player here.
- `join({ name? })`, `leave(slot)` and `drive(slot, entityId)` change it, from
  the start of the next step on. `join` answers the new player's number, or 0
  when the machine or the game is full (the play log says which) and while the
  machine plays on a server. There `leave` sends that player's machine away.
- A player has a `slot` (their number, the same on every machine), an `id`, a
  `name`, `local` (at this machine), `entityId` (what they drive, or null),
  `input`, `camera` and `ui`.

Visual scripts have the same as nodes: **On player**, **Player count**,
**Player**, **Player of object**, **Nearest player**, **Join player**,
**Remove player**, **Drive object**.

A player leaves only when a script says so, so give your pause menu a "leave"
entry when the game should offer it. Somebody who leaves the game inside a
trigger leaves the trigger too: it sends its exit event, and its exit signal
when nobody else is in it.

## Levels, restarts and saves

- **Levels.** Everybody goes along to the next scene. A player whose
  character is placed in the new scene drives that one; one whose level has
  no character for them yet waits for one. Who joins while a scene is loading
  comes in with it, beside the others.
- **Restart.** Everybody who is in the game stays, and starts where a first
  run would put them. What scripts told players to drive is forgotten.
- **Saves.** A save holds where the first player stood. Loading it puts them
  there and brings everybody else beside them, also who came since.
- **Timelines and dialogue.** Any player at the machine may skip a timeline
  or press on in a conversation.

## Trying it

- **Play from…** has **Players at this machine**: start with two players
  without joining first.
- `tl_play_start {players: 2}` does the same. In a `tl_input_exercise` or
  `tl_playtest` frame, `players: {"2": {gamepad: {…}}}` is what the second
  player does, and `roster: [{op: "join", slot: 2, name: "Bo"}]` lets one in:

  ```json
  [{ "stepOffset": 0, "roster": [{ "op": "join", "slot": 2 }] },
   { "stepOffset": 10, "steps": 60, "players": { "2": { "actions": { "move": { "v": 1, "p": "held" } } } } }]
  ```

- `tl_game_observe` lists who plays as `playing` (number, name, object) and,
  on a split screen, every picture as `views`: whose it is, where it lies and
  what its camera shows (no place while one picture shows for everybody).
  `tl_screenshot` shows the whole screen.
- A recorded run keeps who was there when it began, who came and went, and
  everybody's input, so it replays exactly.
