# A dedicated server

**Goal:** your game runs on a machine of its own, at home or at a hosting
company, and people join it whenever they like. You need no Thirdlight and no
graphics card there: a folder, a start script and a settings file.

Making the game ready for it: [Put your game online](online-coop.md).

## Get one

**File → Export game…**, tick a platform under **Dedicated server** (Windows,
Linux, or Linux on 64-bit ARM) and press **Export now**. The download is about
50 MB and your game's files. Give the players the desktop build **of the same
export**.

The first server of a platform downloads Node, the program it runs on, once to
the backend's cache; it is checked against its pin each time.

## Start it

- **Windows:** right-click the zip, **Extract All…**, then double-click
  `start.bat`. When Windows asks whether the program may be reached over the
  network, allow it.
- **Linux:** `tar -xzf <file>.tar.gz`, then `./start.sh` in a terminal in that
  folder.

Nothing is installed. It prints the addresses players can type and says who
comes and goes. In its window you can type:

| | |
|---|---|
| `players` | who is here, with their numbers |
| `say <words>` | the words on everybody's screen |
| `kick <number or name> [why]` | send a player away |
| `ban <number or name> [why]` | send a player away and keep them out while the server runs |
| `save` | save the game now |
| `restart` | start the game over for everybody |
| `status` | players, memory, and how long the server works on a frame |
| `stop` | save and stop |

`status` tells whether the machine is fast enough: a frame has 16.7 ms.

## Settings: `server.toml`

The file beside the start script. It was written for your game and explains
every line. Some of it:

```toml
# What players see when they look for games.
name = "Climbing Together"

# Players have to type this to join. Empty: everybody can.
password = ""

# How many can play at once: 1 to 4.
max_players = 4

# true: the game stands still while nobody plays. false: it goes on.
pause_when_empty = true

[network]
# The port players connect to (TCP). A server at home is reached from the
# internet only when the router passes this port on to it.
port = 27750

[saves]
# Save this often while somebody plays (minutes). It also saves when the last
# player leaves and when the server stops; 0: only then.
every_minutes = 5

[game]
# The game's own options.

# Friendly fire: Players can hurt each other.
# true or false
friendly_fire = false
```

It also has a message for whoever joins, the scene to start in, the one address
to listen at, whether the server is found on the local network, whether it hands
out the game's web page, a certificate, whether to go on from the last save and
which save slot to use. `[game]` holds what the project declares under **Online
play → Game options**.

- The server reads the file **when it starts**: change it, `stop`, start again.
- **A slip is told with its line**, and the server does not start:
  `line 9: there is no setting pasword; password is one`. An option your game no
  longer has is passed over with a note.
- **Delete the file** and the next start writes a new one with everything as
  the game has it.
- **A second server** from the same folder takes a file of its own:
  `./start.sh other.toml`. Give it another port and another save slot.

## Reached from outside

- **At home:** players type the address your router has on the internet. The
  router has to pass TCP port 27750 on to the machine (*port forwarding*), and
  a firewall has to let it through.
- **On the same network** they find it in the game's list by themselves.
  `announce = false` keeps it out of there. A server with a certificate is not
  in the list; its address is typed.
- **Rented machines** have an address of their own: open TCP port 27750 in the
  company's firewall settings.

### Playing in a browser

With `web = true` the server also hands out the game's web version at its own
address, and whoever opens it is in. Browsers draw such a game only on a secure
page, so this takes a certificate for the server's name, in one of two ways:

- **In the server:** name the two files under `certificate` and `key`. Windows
  paths go between single quotes: `'C:\certs\server.pem'`. Then the address is
  `https://play.example.com:27750`.
- **In front of it:** a web server that has the certificate passes everything
  on, web sockets included. For nginx:

  ```nginx
  location / {
    proxy_pass http://127.0.0.1:27750;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-For $remote_addr;
  }
  ```

  The last line lets `players` and `ban` tell people apart.

On the server's own machine `http://localhost:27750` works without.

A web page may open secure connections only: a game opened from one server's
page joins another server only when that one has a certificate too. The desktop
build joins any.

## Saves and a new version

- The game is kept in the folder `saves`. Copy it to keep a copy, delete it to
  start afresh. A game without
  [saves](saves.md) starts afresh each time.
- **A new version of the game:** `stop` the old server, unpack the new one
  beside it, copy `server.toml` and `saves` over, start it, and hand the new
  game out: the old one no longer gets in.
- It saves when it is stopped, when its window is closed and when the machine
  shuts down in order.

## Always on

- **Linux:** the folder's `README.txt` has a systemd service ready to copy.
  Then `journalctl -u <name>-server` shows its log. Let it run as a user of its
  own, not as root.
- **Windows:** a task in the Task Scheduler that starts `start.bat` *At
  startup*.

## Pitfalls

- **"The port is taken"**: another server runs there, perhaps one that was not
  stopped. Stop it, or name another port in both the settings and what you tell
  your players (`play.example.com:27751`).
- **They get "another version"**: the game they have comes from another export.
- **The password** crosses the network as it is typed, unless the server has a
  certificate. Use one that opens nothing else.
- **"The game could not be saved"** and the reason: most often the server's user
  may not write in its folder.

Related: [Playing together online](../features/playing-online.md),
[desktop export](desktop-export.md), [export](export.md).
