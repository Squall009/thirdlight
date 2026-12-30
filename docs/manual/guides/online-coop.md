# Put your game online

**Goal:** friends play your game with you from their own machines: at home
with one of you hosting, or anywhere on a server that is always there.
Everything about it: [Playing together online](../features/playing-online.md).

Everybody runs the game itself; the server is a program without a picture that
all of them join. You export both from the same project, at the same time.

**To try it first:** a new project from the **Co-op starter** is set up for
it. Go on with step 3.

## In the editor

1. **Several players first.** [Local co-op players](co-op.md), steps 1 and 2:
   how many can play (**Most players** counts everybody, on all machines), and
   the **Character** each of them gets.
2. **File → Project Settings… → Online play → Add online play.**
3. **A game with a title screen:** choose **Server starts in** and **Server's
   start mode**, the scene and the game mode your *Play* button leads to.
   Nobody sits at the server to press it.
4. **What only a script moves or changes** (a door your script turns, the
   object that counts the rounds): select it, **Add component → Scripting →
   Online sharing**. Characters, lifts, health, collectibles, things that fall
   and people that walk are shared without it.
5. **Something to choose?** Under **Game options → +** add what whoever runs a
   server may set: a switch *Friendly fire*, a number *Rounds*. Your scripts
   read it with `ctx.online.option('friendly_fire')`.
6. **File → Export game…**: tick your players' platforms under **Desktop**, the
   server's under **Dedicated server**, and press **Export now**. A player who
   hosts needs only the desktop build; the dedicated server is for a game that
   runs when nobody of you is there.

Your friends get the desktop build. In it they press **Play online** (in the
corner of the title screen, or in the pause menu) and **Host a game**, or pick
yours from the list.

## Try it alone

One machine is enough, with two browser windows as two players:

1. Download the dedicated server for your own machine, unpack it and start it
   (`start.bat`, or `./start.sh` in a terminal). It says where it can be
   reached.
2. Open `http://localhost:27750` in **two windows** side by side. Two tabs of
   one window do not do: the hidden one hardly runs. Each is a player and joins
   by itself.
3. Walk about in one and watch the other. Try what you would forget: open a
   door, take something, hurt somebody, go to the next level, leave and come
   back.

A browser on another machine does not play from there without a certificate
([why](dedicated-server.md#playing-in-a-browser)); the desktop build does.
Then try hosting with a second machine on the same network: that is how your
friends will meet it.

## Through the API

1. The settings
   ([`setOnline`](../reference/ops-detail-p-w.md#op-setOnline)):

   ```json
   {"online": {"scene": "yard", "mode": "play", "options": [
     {"id": "friendly_fire", "type": "switch", "default": false, "label": "Friendly fire", "help": "Players can hurt each other."},
     {"id": "rounds", "type": "number", "default": 3, "min": 1, "max": 10, "whole": true, "label": "Rounds"}]}}
   ```

2. Shared objects: `setComponent` `sharing` with `{"by": "server"}`.
3. The builds (the owner's token):
   `POST /api/v1/admin/projects/<id>/export` with
   `{"desktop": {"platforms": ["windows-x64"]}, "server": {"platforms": ["linux-x64"]}}`
   answers the web export with `desktop` and `server` beside it, each a list of
   `{platform, file, bytes}`, or 503 `server_package_failed` with the `platform`
   and the `reason`. `GET /api/v1/projects/<id>/exports` lists what is kept, and
   `GET …/exports/desktop/<file>` downloads a build of either kind.
4. A server takes orders in its terminal (`players`, `status`, `stop`), so a
   script can run and end one.

## Pitfalls

- **"Another version".** Players and server come from the same export. After a
  change hand out both again.
- **A door opens on one screen only.** Its script runs on every machine, and
  only one of them saw the reason. Give the door **Online sharing**.
- **Something happens twice**, or the clock differs: rules on an object that is
  not shared. Put them on one that is, decided by the server.
- **Everybody sees the shop** when one player walks up to it: put
  `ctx.online.showTo(slot)` before `ctx.ui.show`
  ([for one player only](../features/playing-online.md#scripts)).
- **The server stands on the title screen**: step 3.
- **It hangs a little on a slow line.** Fewer shared objects that move all the
  time, or a lower **News per second**, send less.
- **Nobody finds the game at home.** The first time, Windows asks whether the
  program may be reached over the network: allow it. Guest networks often keep
  their machines apart; there nobody can join.

Related: [a dedicated server](dedicated-server.md),
[local co-op](co-op.md), [desktop export](desktop-export.md).
