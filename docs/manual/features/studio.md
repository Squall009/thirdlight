# Thirdlight Studio in the editor

[Thirdlight Studio](../guides/game-assets.md#make-it), the companion program,
makes assets for your games from recipes. With Studio's address set, you pick a
saved one in the editor and it comes into the project ready to use, a lamp with
its light, a car in its parts. When you change a recipe later, or a tool of
Studio's gets better, the file in your game is out of date: the editor says so,
shows the new version beside the old one, and brings it in with one click and
one undo. You can change an asset's settings in the editor too, and see it in
the scene while you do.

All of it is optional. A game folder holds finished files: with no Studio set
up, or while it is switched off, a game opens, plays and exports the same. With
none set up the editor shows nothing of this.

## Set it up

**File → Thirdlight Studio…** takes Studio's address as it stands in your
browser's address bar. It counts for every project of this server, and
**Use no Studio** takes it out again.

- The engine's server asks Studio, never your browser. So Studio must let in
  the machine the engine runs on: `STUDIO_ALLOWED_CIDRS` in Studio's own
  settings. If it does not, the editor says "Client address is not allowed".
- `THIRDLIGHT_STUDIO_URL` in the server's environment sets the address too,
  and then only that counts
  ([Deployment](../../deployment.md#thirdlight-studio-optional)).
- An address where nothing answers just now is kept, as Studio may be switched
  off. One where something else answers is refused.
- What is out of date is found by Studio's **Games** page. From a Studio that
  does not have it yet you can add assets, and the rest starts once it is
  brought up to date.

## Add from Studio

The **Studio** tab at the bottom has two lists, and **Add from Studio** shows
everything that is saved in Studio, with its picture, the newest first. **from
Studio…** in the Project window opens it as well. Search by words, or keep only
a family (lights, rocks, vehicles) or the game something is filed under. What
the project has already says **in this project**.

Pick one, then:

- **Add and place** brings it into the project and puts it on the ground in
  the middle of the Scene view;
- **Add** only brings it in.

Studio makes the finished asset first. That takes from a few seconds to about a
minute, and you go on working meanwhile. It gets a folder of its own, inside
the one named beside the buttons. **One undo takes all of it back**, its files
too.

Everything comes set up as it is meant to be used:

| What it is | What you get |
|---|---|
| Prop, rock, weapon, animal, robot | Its model, solid where Studio made it so |
| Lamp | The model with its light, as a prefab to place again and again |
| Vehicle | Its body with doors, wheels and seats that move, as a prefab |
| Room | Its pieces put together as an example, in one group |
| Building kit | Its walls and roofs in the palette of **Edit world** ([voxel building kits](voxel/kits.md)) |
| Grass, rubble | A [scatter](voxel/scatter.md): choose it under **Scatter** in the material of a ground, and it grows there |
| Sign, stain, crack | Its marks in the palette of the [decal tool](decals.md), and one of them placed |
| Tile set | The painted map as a model, and its tiles as a [sprite sheet](sprites.md) |

What Studio leaves to you is said once it is there: a vehicle's script is not
set up by itself, because a script runs in a project only when
[you allow it](editor.md#script-editor). A name the project uses already is never written
over; what comes gets another one.

Characters, pictures and sounds are not in this list: bring them over from
Studio itself.

## What is out of date

Studio's connector leaves a receipt beside each asset it delivers
(`<name>.studio.json`): what it is, the recipe it was made from and its files.
That is how the editor knows an asset as Studio's. Commit receipts with the
game, and do not edit them.

The editor looks when a project opens, when its window comes back to the front
(every half minute at most), and when you press **Look again**. Studio then
makes each asset again that it has not compared yet. That takes seconds to
minutes, there and not here, and you go on working meanwhile.

What is out of date shows in three places:

- a mark (↻) on the asset's tile in the project window;
- **From Studio** in the asset's Inspector: the old and the new picture, what
  changed in words ("The recipe was changed: Rocks 6 to 4") and how large the
  files are then;
- the **Studio** tab at the bottom, whose list **In this project** has all of
  Studio's assets in the project, those out of date first. The tab carries
  their number. It is there only while a Studio is set up.

## Look before you take it

- **Show in the scene** draws the new version in the Scene view, everywhere the
  asset is used. The project does not change; a line over the view says so and
  offers **Update it** and **Show the old one**.
- **Compare in 3D** in the Inspector puts the old and the new model side by
  side, with their sizes in metres. Drag to turn both.
- **Open in Studio** opens the asset there.

## Update

**Update** puts the new files in the place of the old ones; **Update all** in
the Studio tab does it for everything that is out of date. A right-click on a
tile has **Update from Studio** as well.

Everything that uses the asset stays where and as it is. Its places, sizes,
colliders, materials, labels and import settings belong to the project and not
to the file. [Changed pictures](assets.md#textures-inside-models-extraction-and-sharing)
take their old ones' places. A file that is new with the asset is imported, and
one that is no longer part of it stays where it is; the editor names it. The
slots of a [voxel building kit](voxel/kits.md) follow the new pieces, except
those you changed yourself. Where the asset's lights or collision are set up
anew, objects already placed keep theirs, and the editor says so.

The editor **asks first**, and has changed nothing yet, when:

- you changed one of the files after Studio delivered it, so that the update
  would replace your own work;
- the new version lacks something an object uses: a piece, a clip, a material
  or a bone. The question names the objects.

You can then update all of them anyway, or only the others.

**One undo takes all of it back**, however many assets it was, files and
receipts included; redo brings the new ones again. An asset whose new file
cannot be imported keeps its old one, and the reason is shown.

**Keep as it is** leaves an asset as it is in this project. It is not offered
again until Studio makes it differently once more, or you press **Offer
again**.

## Change its settings

**Change its settings** makes an asset by other ones without leaving the
editor: a longer table, a rounder rock, another tree of the same kind. The
button is in the asset's Inspector, in the Inspector of an object that uses the
asset, and in the Studio tab; a right-click on the asset's tile has it too.

The Inspector then shows the asset in 3D (drag to turn it) and under it what it
is made by, as sliders, menus and switches:

- **Start from** takes one of Studio's ready-made sets. **Another one like it**
  makes another one of the same sort by the same settings.
- A setting you changed is marked, and **↺** beside it takes it back. **More**
  holds the settings that matter less.
- **Its materials' colours** gives a material a colour of your choice.

While a slider moves, you see a rough shape without textures. Once it rests,
Studio makes the finished asset, which takes some seconds, and a line says how
many triangles and megabytes it has and what Studio's own checks found wrong
with it. A large pack of rocks or plants is slower, because Studio makes every
piece of it.

The Scene view follows: every object that uses the asset is drawn by the new
settings. **Nothing in the project has changed yet**, and Play uses what is in
the project. A line over the Scene view says so until you press **Apply** or
**Cancel**; **Settings** there brings the sliders back when the Inspector shows
something else.

**Apply** brings the finished asset in as an update does. Everything that uses
it stays where and as it is, the editor asks first when something an object
uses would be gone, and one undo takes it back. The new settings are saved in
Studio too, as the next version of the asset's recipe. An undo here leaves that
version there, so the asset shows as out of date afterwards.

When other games use the same recipe, the editor asks whose the change is:

- **For all of them** saves it in Studio. The other games show theirs as out of
  date, and each is updated there.
- **Only here** gives the asset settings of its own in this project. Studio and
  the other games keep it as it is.

Characters, building kits, tile sets, pictures and sounds have no settings
here: change them in Studio, then update.

## When something is not right

| The editor says | What to do |
|---|---|
| Thirdlight Studio at … cannot be asked: nothing is running there | Start Studio. What is listed is from the last look; updating waits until it answers |
| Thirdlight Studio says: Client address is not allowed | Let the engine's machine in, in Studio's settings |
| what answers at … is not a Thirdlight Studio this engine can work with | Check the address; if it is right, bring Studio up to date |
| Thirdlight Studio at … has no Games page yet | Bring Studio up to date to have assets compared and updated. Adding works without |
| … is in this project already | **Show it** goes to it. A newer version comes with **Update** |
| something else is at … | The folder has a file of that name that is not Studio's. Add it into another folder |
| It cannot be made by these settings | Studio says which setting does not fit. Take it back (↺) or try another value |
| Could not be made | Studio failed to make it: the reason is beside it. **Try again** once it is put right there |
| Cannot be made again | Studio no longer has the recipe or the kind. The asset in the game stays as it is |

## With an agent

`tl_studio` does the same over MCP: `{action: "look"}` says what is out of date
and why, `"update"` brings it up to date, `"keep"` and `"offer"` leave an asset
as it is or offer it again (`tl_docs {topic: "tool.tl_studio"}`).
`{action: "settings"}` says what one asset is made by, and `"change"` makes it
by other settings. `{action: "saved"}` lists what is saved in Studio, narrowed
by `search` and `family`, and `"add"` brings one in, with `place` into a scene
at once. What would break something, replace your own change or change an asset
for other games too is said first, and an agent asks you before it goes on.
