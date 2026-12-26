# Plan: online co-op, a dedicated server, games hosted on the local network

**Status: IN WORK** (owner 2026-12-26: "full online coop support with both dedicated server support so we can export the
headless server with a configuration file for game options, and also player hosted lan multiplayer server style."). The
local half (split screen, joining and merging screens) is its own work; both stand on one idea of a player (§3). It is
the roadmap of `plan-phase-54.md` §10, M2 to M6.

**Generic only.** The engine hosts a game, brings players in and keeps what they see the same. Accounts, matchmaking,
scores that outlive a server, friends and chat rules are a game's own.

## 1. What was there

- The simulation is one deterministic core with no drawing in it. It runs in a page's worker and, in tests, in Node.
- Objects can carry a network identity and be moved by a game's own server (`netObject`, `netTransform`, 54): snapshots,
  a server clock, a spawn queue. Nothing is decided by the engine, nobody hosts.
- Several controllers can play in one simulation on one machine.

## 2. The shape

- **A hosted game is a server and its players' machines.** The server is always its own simulation with no screen, also
  when a player hosts: the desktop game starts the same server beside itself and joins it like everybody else. One path
  to build, test and trust. Rejected: running every machine in lockstep (one slow machine holds up all, a late player
  has to replay the game, physics has to match bit for bit) and a client that only draws (every step waits for the
  network).
- **Each networked object is decided in one place**, the server or one player's machine. The others show it. An object
  opts in by its `netObject` component: `authority` `server` or `owner` (absent: a game's own server says, as before).
  What hangs under it goes with it.
- **An object without the component runs on every machine by itself** and costs the network nothing: scenery, effects,
  menus, the HUD.
- **A player's own machine moves their character**, so it answers at once on any connection. This is co-op: a machine is
  trusted with its own player. A mode in which the server decides movement too can come later on the same objects.

What a script does follows from where it runs:

| A script of | runs | and changes |
|---|---|---|
| a networked object | on the machine that decides the object | that object at once; another networked object by asking the machine that decides it; scores, scenes, the world's blocks on the server |
| an object without the component | on every machine | its own machine's things; a networked object only where that object is decided, so the same rule run everywhere counts once |

## 3. Players

A player has a slot (0 to 63), a name and a stable id, local to a machine or not; a machine has up to four. Joining and
leaving are input entries of a step, so a recording holds them. The character of a player comes from the project's player
settings; on the server it stands for whoever plays it, and the player's own machine drives it.

## 4. What is kept the same

One mechanism for all of it: the deciding machine compares an object's state with what it sent, a change goes out 30
times a second at most, and a machine whose connection is slow gets the newest state later instead of every state late.

- An object: place, turn, size, shown, switched on, health, taken or not, its animator and sprite, materials and their
  values, look, light, parts, what scripts set on it, spawned and removed.
- The game: named counters, values scripts share, the loaded scenes, the surroundings' look, edits of the block world, who
  plays.
- Once: signals, messages, sounds, effects and decals a networked object asked for.

Movement is drawn a moment late (about a tenth of a second, less on a good connection) between two known places.

## 5. Joining

Hello (the game's build, a name, an id, a password) → a refusal with its reason, or a welcome (slots, scenes, rates) →
the player's machine starts the game anew and loads the server's scenes → the whole state in parts → the character. A
different build is refused: both sides have to hold the same content. A lost connection is tried again for a while, and
the same player gets the same slot and character back.

## 6. The dedicated server

A folder with everything in it, for Windows and Linux: the engine's server, the game's content, a pinned Node, start
scripts, a readme and **`server.toml`**, a commented configuration file written for this game: name, port, players at
most, password, message, start scene, save and how often, announced on the local network or not, and **the game's own
options**, which the project declares (yes or no, number, text, a choice; default, limits, label, help) and scripts read.
The console takes commands (who plays, remove somebody, say, save, stop). It can hand out the web version of the game on
the same port.

## 7. A player hosts

The desktop game hosts from its menu: it starts the server beside itself with the options the player chose, says so on
the local network, and lists the games others have open there. Any player can also type an address. A page in a browser
can join but not host. The engine brings a plain menu for this; a game can make its own from the same calls.

## 8. Items

| Item | What | State |
|---|---|---|
| N1 | The simulation runs from an exported folder with no page | done: a game's folder opens, steps, loads scenes and keeps its saves in Node |
| N2 | A session: join, refuse, leave, clock, players, reconnect | open |
| N3 | Objects kept the same: movement, state, spawned copies, ownership | open |
| N4 | The game kept the same: counters, values, scenes, messages, signals, sounds, effects | open |
| N5 | `ctx.online` for scripts, the game's options as project data | open |
| N6 | The dedicated server: listener, configuration, console, saves; its export and packages | open |
| N7 | Hosting from the desktop game, games found on the local network, the join menu | open |
| N8 | The editor: online settings, the component, Play with several players | open |
| N9 | Manual, a starter | open |
| N10 | Block world edits, loose bodies handed over, distance decides how often | open |

## 9. Limits

64 players a game, 4 a machine. One game a server process. The server trusts a player's machine with that player's
character. A browser joins over `wss://` (a page needs a secure address to draw at all).
