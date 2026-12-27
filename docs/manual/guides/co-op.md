# Local co-op players

**Goal:** a friend picks up a second gamepad, presses Start and plays along.
Everything about several players: [Several players](../features/players.md).
Friends on machines of their own: [Put your game online](online-coop.md).

Everybody uses the game's one set of input actions, each on their own
device, so a game made for one player needs no second set of keys and no
second script.

**To try it first:** make a new project from the **Co-op starter**, press
▶ play, walk a few steps on the keyboard and press **Start** on a gamepad. It
is a short course for up to four, with everything below in it: one picture
that splits, plates that open the way for the others, a lift that waits for
all, and each one's coins in their own corner of the screen.

## In the editor

1. **File → Project Settings… → Players → Add players.** That is a game of
   two; raise **Most players** for up to four at one machine.
2. **A character for the others.** The quickest: select the player's object,
   **GameObject → Create prefab from selection**, and choose that prefab as
   the Players page's **Character**. Everybody who joins gets a copy, scripts
   and all. Or place one yourself: duplicate the player, move the copy aside
   and set its Player controller's **Player** to `2`; it waits outside the
   game until the second player joins.
3. **One picture or two.** With **Screen → Pictures** on *One for everybody*
   all look at the first player's picture. *Split screen, one each* gives each
   their own part of the screen: the scene's follow camera follows each
   player's own character there, and the HUD shows each one's values. *One
   together, split apart* is one picture that follows both and splits only
   while they are too far from each other
   ([how](../features/players.md#one-picture-that-splits)).
4. **▶ play.** You are the first player, on the keyboard or a gamepad. Press
   **Start** on a free gamepad: the second player appears beside you, and a
   split screen is parted. With *One together, split apart* walk away from
   each other to see it part.
5. With no second gamepad at hand, **Play from… → Players at this machine →
   2 players** starts with both, to see them together.

A character's own script needs no change: on each character `ctx.input` is
that player's input, `ctx.character.impulse(…)` or
`ctx.lifecycle.respawn()` without an id mean that character, and
`ctx.camera` and `ctx.ui` are that player's view and HUD. Scripts elsewhere
ask who plays:

```ts
// Both players stand on the plate: open the door.
const here = ctx.players.list.filter((p) => p.entityId !== null && onPlate(p.entityId));
if (here.length === ctx.players.count) ctx.signals.emit('door');
```

## Doing something for each other

Two things make a course one for friends, and neither needs a script:

- **One holds the way open for the others.** A plate is a **Trigger** with
  mode *stay*, a signal and an exit signal; the gate is a **Mover** that
  starts on the first and has the other as its **Return on signal**. It is
  open while anybody is on the plate. Several plates may send the same two
  signals: a second plate behind the gate lets the first player follow. Two
  ways that open each other part the players, and the picture with them.
- **Everybody has their own.** Values a character's script publishes are its
  player's, and a HUD document with **One per player** and
  [**Mirror by its side**](../features/ui.md#several-players-at-one-machine)
  shows them in each player's own corner.

What asks for *all* of them does need one, and a short one: the Co-op
starter's lift goes when everybody below is on it, and its goal is reached
when everybody stands on it (its script `course`). Think of the one who plays
alone: the starter's plates stay down for them (`ctx.players.count === 1`).

## Through the API

1. The settings
   ([`setPlayers`](../reference/ops-detail-r-w.md#op-setPlayers)):
   `{"players": {"max": 2, "character": "pre-hero", "screen": {"mode": "split"}}}`
   (`"dynamic"`: one picture while they are together).
2. A character placed for the second player instead: `setComponent`
   `controller` with `{"player": 2, …}` on its object.
3. Play with both and move the second:
   `tl_play_start {players: 2}`, then a `tl_input_exercise` frame
   `{"stepOffset": 0, "steps": 60, "players": {"2": {"actions": {"move": {"v": 1, "p": "held"}}}}}`.
   `tl_game_observe` lists who plays as `playing`, where each character is as
   `players`, and whose picture is where as `views`.

## Which to use

Set it up in the editor and try it with two real gamepads: whose gamepad is
whose, what the second player sees when they come in, and whether a screen
that splits does so at the right distance, show only there.
Use the API to check both players' moves in a play-test.

## Pitfalls

- **Start pauses my game.** Start on a gamepad that is already somebody's
  still pauses; only a gamepad nobody plays with joins. Name another **Join
  action** when the pause menu gets in the way.
- **One gamepad and a keyboard.** The first player may have tried the gamepad
  before. Until they have really played on it, its Start still lets the
  second player in.
- **Players pass through each other** and are never hit by raycasts or
  overlap queries.
- **Triggers, switches and collectibles react to any player**; their events'
  `by` names which one, and `ctx.players.of(by)` says who that is.
- **A rule that asks `ctx.input`** in a script that is not on a character
  reads the first player only. Ask everybody:
  `ctx.players.list.some((p) => p.input.pressed('interact'))`.
- **Nobody leaves by themselves.** Put a "leave" entry in the pause menu that
  calls `ctx.players.leave(slot)`.
- **The HUD says the same for everybody.** Its values come from a script that
  is on no player's character. Publish what is one player's from the script on
  their character ([a HUD for each](../features/ui.md#several-players-at-one-machine)).
- **A camera shakes for everybody.** So does one a script on no character
  shakes: `ctx.players.get(slot)?.camera.shake(…)` is for one player.

## Two players on one keyboard

A game without player settings can hold two controllers that read different
actions: add `move_p2` and `jump_p2` with their own keys (**File → Project
Settings… → Input**), duplicate the player and set the copy's **Move action**
and **Jump action** to them. Both are there from the start and nobody joins
or leaves; [Several player controllers](../features/scenes-and-cameras.md#several-player-controllers-local-co-op)
has the details.

Related: [put your game online](online-coop.md), [input and rebinding](input.md), [cameras](cameras.md).
