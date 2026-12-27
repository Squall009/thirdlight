# Playing together online

Several machines play one game: friends anywhere on a server of its own, or
people in one home with one of them hosting. The engine runs the server,
brings players in, keeps what they see the same and lets them go again.
Step by step: [put your game online](../guides/online-coop.md). For whoever
runs a server: [a dedicated server](../guides/dedicated-server.md).

It is made for playing with each other: the server trusts a player's machine
with that player's character. A game that brings a server program of its own,
with its own messages and login, uses
[a connection to that server](online.md) instead.

## How it works

- **One machine is the server.** It runs the whole game without a picture and
  nobody plays at it: a dedicated server, or the program a desktop build
  starts beside itself when its player hosts. Everybody joins it, the player
  who hosts too.
- **Every machine runs the game.** It draws, plays the sounds, shows the menus
  and does what concerns nobody else. What has to be the same for everybody is
  *shared*: one machine decides it, the others show what it says.
- **A player's own machine moves their character**, so it answers at once on
  any connection. Everybody else's characters and the server's objects are
  drawn smoothly, about a tenth of a second late.
- **Everybody has the same game.** A server lets in only games that come from
  the same export as it does. Others read that their version is another one.
- **How many.** Up to 64 players in a game, up to four of them at one machine
  ([Several players](players.md)).

## Settings

**File → Project Settings… → Online play → Add online play.** It is for a game
of several players, so **Players → Most players** has to be 2 or more. The
fields ([`online`](../reference/content-blocks-behavior-groups.md#content-online);
MCP: `setOnline`):

- **Port**: where a server listens when its settings name no other (27750).
- **News per second**: how often everybody is told what changed (30; 5 to 60).
  More is smoother and sends more.
- **Ready-made screens**: the engine's own screens for joining, hosting and
  who plays. Off when your game brings its own.
- **Server starts in** and **Server's start mode**: the scene and the game
  mode a server starts with. Name them when your game opens on a title screen:
  nobody is at the server to press *Play* there.
- **Game options**: what whoever runs a server may choose, such as friendly
  fire, a number of rounds or a difficulty. Each has a name for scripts, a kind
  (on or off, a number, a text, one of several), a default, a label and a
  sentence that explains it. It becomes a line in the dedicated server's
  settings file and a field on the host's screen, and scripts read it on every
  machine: `ctx.online.option('rounds')`. In a game nobody hosts it is at its
  default.

## What is the same for everybody

An object is shared when the game turns on it. No mark is needed:

| An object with | is decided by |
|---|---|
| Player controller | its player's machine; the server while nobody plays it |
| Mover, Switch, Health, Collectible, Patrol, Walker, Senses, Gravity, Physics body, Character body | the server |
| none of them (scenery, lamps, effects, menus) | nobody: every machine has its own |

Everything below a shared object goes with it: the hat on the character, the
lamp on the lift.

**Online sharing** (Add component → Scripting;
[`sharing`](../reference/components-scripting.md#component-sharing)) says it
for the rest. **Decided by**:

- **The server**: for an object only a script moves or changes (a door that a
  script turns, a boss made of scripts), and for the object that holds the
  rules of the game.
- **Its player**: for a copy a player's script makes and that should answer to
  that player at once, such as a ball they kick. The server decides it until it
  is somebody's.
- **Every machine by itself**: for an object that would be shared and need not
  be, such as a lift nobody can reach.

**What is told of a shared object:** where it is and how it is turned, its
size, whether it is shown and switched on, its health, whether it is
collected, its animations and sprites, its materials, look, light and worn
parts, what it holds, what scripts set on it, and that it came or went.
**Of the game:** the named counters, what scripts keep in `ctx.save`, the
loaded scenes, the changes to a block world and who plays. What does not change
costs nothing, however many objects there are.

## Joining, hosting, leaving

With **Ready-made screens** on, players find **Play online**

- in the corner of your title menu, when no button of it leads there;
- in the engine's pause panel;
- on any button of your own menus with the [engine action](gameplay.md#the-game-shell-menus-and-hud-as-ui-documents)
  `online`; a menu that has one needs no button in the corner.

There they type their name and a server's address (`192.168.1.20`,
`play.example.com`, with `:27751` behind it for another port), or pick a game
from **Games on your network**, and give the password when there is one. While
they play, the same button shows **Players**: who is here, and **Leave the
game**. The screens take their colours and fonts from your
[theme](ui.md): the styles `onlineScreen`, `onlinePanel`, `onlineTitle`,
`onlineText`, `onlineHint`, `onlineNote`, `onlineField`, `onlineButton`,
`onlineNotice`, `onlineCorner` and `onlineCornerPicked`.

- **A desktop build can host**: **Host a game** asks for a name, a password,
  how many can play, the port, whether to go on from the last game, and your
  game's options. The game starts a server beside itself and joins it. Others
  on the network see it in their list. When the host stops, the game ends for
  everybody.
- **A game in a browser can join, but not host**, and it cannot look for games
  on the network: a web page is not allowed to.
- **Everybody at a machine comes along.** Two people on one sofa join
  together, each in their own picture where the game has a
  [split screen](players.md#the-screen). While the machine plays on a server
  nobody more can join in at it.
- **Joining a running game.** The player's game starts over as the server's:
  its scenes, everything as it stands now, dug-out ground included. They appear
  beside somebody who plays already.
- **A lost connection** is tried again for a minute. Whoever comes back in time
  has their number and their character again.
- **Another level** takes everybody along.

### From a script

[`ctx.online`](../reference/script-types-behavior-nav.md#script-type-behavior-online)
does the same without the screens:

```ts
if (ctx.online.canHost) ctx.online.host({ name: 'Friday', maxPlayers: 4, options: { rounds: 5 } });
ctx.online.find(true);                      // look for games on the network…
for (const g of ctx.online.games) list(g.name, g.players, g.fits); // …a second later they are here
ctx.online.join('play.example.com', { password });
if (ctx.online.ended !== null) ctx.ui.set('menu.why', ctx.online.ended.message);
```

`state` is `alone`, `connecting`, `loading`, `in`, `lost`, or `server` on the
server itself. `server` has its name and message, `ping` the way there and back,
`hosted` the game this machine hosts. `leave()` goes back to the machine's own
game, from its start. Visual scripts have all of it as nodes, but for the list
of games.

## Scripts

A game made for one machine works online for the most part as it is. The rule
behind it: **a script runs where its object is decided.** On a player's
character it runs on that player's machine, on a shared object on the server,
on any other object on every machine.

A script may still change anything. The engine sees to it that it happens
where it belongs, once:

| What it changes | For example | What happens |
|---|---|---|
| an object | `ctx.health.damage`, `ctx.materials.set`, `ctx.animator.trigger`, `ctx.entity.set` | the machine that decides the object does it |
| a character | `ctx.character.impulse`, `ctx.lifecycle.respawn` | its player's machine does it |
| the game | `ctx.game.add`, `ctx.scenes.load`, `ctx.lifecycle.restart`, `ctx.save.set` | the server does it, for everybody |
| the world | `ctx.signals.emit`, `ctx.effects.play`, `ctx.decals.spawn`, `ctx.timeline.play`, a sound at a place | everybody sees and hears it |
| a block world | `ctx.voxels.dig`, `set`, `paint` | everybody makes the same changes in the same order |
| the screen | `ctx.ui.set`, `ctx.ui.show`, `ctx.camera.shake`, `ctx.audio.music` | on the machine the script runs on; from a script on a shared object of the server's, on every screen |
| a gamepad | `ctx.input.rumble`, `setTriggerClick` | as on the screen; asked of one player (`player.input.rumble`, or after `showTo`), on theirs alone |

- **For one player only.** What a script shows comes up on every screen: it runs
  on the server and is told to all, or it runs on every machine.
  `ctx.online.showTo(slot)` turns what follows, until the script's next step, to
  one player; where several play at their machine, to their view and their own
  documents. In a game on one machine it changes nothing:

  ```ts
  onTriggerEnter(state, event, ctx) {
    if (ctx.online.showTo(ctx.players.of(event.by)?.slot ?? 0)) ctx.ui.show('shop');
  }
  ```

- **The rules of the game** (time, waves, who has won) belong on a shared
  object: give the object that holds them **Online sharing**, decided by the
  server. On an object that is not shared they run on every machine, each with
  a clock of its own. A counter they add to still counts once.
- **What a player presses** is known on their own machine and on the server.
  So `ctx.players.list.every((p) => p.input.held('interact'))` is right in a
  script on a shared object. Where the mouse is and what somebody types into a
  password field never leave their machine.
- **Hidden is hidden for everybody** when a script hides a shared object. For
  something only one player should not see, use an object that is not shared.
- **A camera** that follows the player follows each player's own.
- **Conversations and choices** happen on the screen of the player who has
  them, and what they change counts once. Skipping a cutscene skips it for
  that player.
- **Pausing** opens the menu; the game goes on.
- **`ctx.players.join`** answers 0 while the machine plays on a server.

## Saves

- **The server keeps the game**, when the project has
  [saves](saves.md): every few minutes, when the last player leaves and when
  it stops. The next start goes on from there, unless its settings say
  otherwise. A player who hosts chooses it with **Go on from the last game**.
- **Players' machines write no saves of a server's game** and load none; their
  own saved games stay as they are. A script's `ctx.saves` calls are the
  server's to do. The player's own settings (volume, keys, quality) are kept on
  their machine as ever.
- Copies that a player's own machine made and still decides are not in the
  server's save.

## Block worlds

Digging, building and painting while the game runs
([scripts](voxel/scripting.md)) is the same for everybody. A change shows at
once on the machine of whoever made it. Somebody who joins later, or who comes
to a place long after, finds it as it is by now, and nobody stands on the
ground before its changes are in.

- The server keeps the ground loaded round every player, however far apart
  they are. A player's machine loads what is round its own.
- `ctx.voxels.restore` is the server's: call it in a script on a shared object.
  Everybody gets the restored world from there. On a player's machine it
  answers `invalid`.
- How wet the blocks are is not among what a newcomer gets, unless the world's
  **Saved fields** name it.

## Crates, balls and boats

[Loose objects](physics.md#loose-objects-crates-barrels-balls) work for
everybody together as they do for one player; the server moves them.

- **Pushing.** Whoever walks against a crate pushes it, and stays behind it on
  every screen. One too heavy for a single player moves when two push.
- **Riding.** A player stands on what somebody else pushes and goes along, and
  their weight counts.
- **Kicking.** Something small (reaching less than 0.4 m from its middle) rolls
  off when a player runs into it, and stands in no player's way. For a moment it
  is between their feet on their own screen.
- **Being hit.** A boulder pushes a player aside, as hard as it comes.
- **Water.** Waves are the same on every machine, so a raft lies on them for
  everybody, lower with players on it. Everybody sees the splashes.

## Good to know

- **The password** keeps strangers out. It crosses the network as it was typed,
  unless the server has a certificate: use none that opens something else.
- **Who joins later** hears no sound and sees no effect that began to loop
  before they came, until a script starts it again.
- **The editor's Play** is a game on one machine. To try a game online, export
  it ([how](../guides/online-coop.md#try-it-alone)).
- **Not made for contests**: a changed game could move its own character as it
  likes. There are no accounts, no matchmaking and no list of servers on the
  internet.
