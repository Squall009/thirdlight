# Plan: Thirdlight Studio in the editor

**Status: in work since 2026-12-26** (owner 2026-12-26: "Yes we need to fix the model disappearing after 32 updates. Add
the thirdlight studio implementation as described while making sure everything works without it as well."). Described and
agreed: updates with one click, then sliders in the editor, then adding saved assets from the editor.

Thirdlight Studio is the owner's asset program (`manual/guides/game-assets.md`). It keeps a recipe for each asset and makes
the file again when the recipe or a tool changes. Until now its connector, run by hand in the game folder, brought files
over; the editor noticed a changed file and imported it.

## 1. What holds throughout

- **Two programs that talk to each other.** Studio makes assets, the engine places and plays them. The engine asks, Studio
  answers; nothing of Studio is built into the engine, and Studio needs nothing new from it.
- **Everything works without it.** The connection is one optional server setting. Not set: nothing is asked, nothing is
  shown, no check runs. Set but not reachable: one quiet line where Studio would show, and every other part of the editor
  as before. A game folder holds finished files, so opening, playing and exporting never ask Studio.
- **The backend asks, never the browser.** Studio answers only the addresses it knows and no foreign pages. The editor's
  own requests go to the backend, with the owner's token as for everything else.
- **One way to change a project.** What Studio delivers goes through the same file writes, the same `updateAssets` and
  `importAssets`, and the same undo as a file saved by hand. MCP has the same functions as the editor.

## 2. Before the connection: clean re-imports (step A)

An asset that is updated often must not wear out or clutter a project.

- The 32nd change of a model no longer makes it vanish (D2500, merged).
- A changed picture takes its old one's place, in the same file, and one undo brings it back (D2501).
- A piece that is gone leaves out the objects that show it and nothing else; Play starts, Problems names them (D2502).

## 3. What is out of date (step B)

Studio leaves a **receipt** beside each asset it delivers (`<name>.studio.json`): what it made, from which version of which
recipe, and the digest of each file. The backend collects the receipts beside the project's assets with the digests the
files have now, and asks Studio which it would make differently today. Studio answers per asset: the same, changed (with
the reasons in words, and the new files), failed, or no longer known.

- Asked when an editor opens the project and when its window comes to the front, at most every half minute, and only in a
  game that has a receipt.
- An asset somebody changed by hand after its delivery is marked as that, and is not replaced without a clear yes.
- Marks: on the asset's tile, in its Inspector (the reasons, sizes before and after), and in one list for the project with
  *Update all*. *Keep as it is* is remembered until Studio makes the asset differently once more.

**Old beside new.** The new file is drawn beside the old one, and can be shown in the Scene view in place of the old one
before anything is written.

**The update**, in this order, so that a failure at any point leaves the game as it was:

1. the new files are fetched whole and checked against their digests;
2. what the project uses of the old file and the new one lacks is listed (pieces, clips, materials, bones), and what
   somebody changed by hand: then the update asks once more;
3. each file is checked to be still the one that was shown, its old bytes are held, the new ones and the receipt are written;
4. one `updateAssets` takes them in: places, sizes, colliders, bindings and settings stay, being the project's and not the
   file's. An asset the import refuses gets its old files back and is reported with the reason;
5. commands that go with it (a building kit's slots) are part of the same undo.

How it is used: `manual/features/studio.md`. The setting: `deployment.md` "Thirdlight Studio (optional)".

**Undo that lasts.** Undoing an update puts the old files *and the old receipt* back, so the next file check has nothing to
bring in again. Redo does the reverse.

## 4. Sliders (step C)

The Inspector of an asset Studio made shows its recipe's settings, read from Studio's catalogue, so a new kind of asset
needs no change here. While a slider moves, Studio sends a quick shape that the Scene view draws in place of every
placement; at rest it sends the look with its materials. Nothing is written until **Apply**: then the recipe gets a new
version, Studio makes the finished files, and they come in as an update (§3). Cancel shows the old asset again.

If other games use the same recipe, Apply asks whether to change it for all or to make this game's own copy.

Edited in Studio only, with one-click updates here: characters, building kits, tile sheets. Not yet: height maps.

## 5. Adding from Studio (step D)

A list of the saved assets with their pictures. One is chosen, made, written into the game folder with its receipt and
imported; its setup (lights, a prefab, a vehicle's wheels, grass on a ground) runs as the ordinary commands it consists of,
taken from a fixed list of allowed ones. Then it can be placed like any other asset.

## 6. Checks

Unit tests run against a small stand-in for Studio that answers as it does, and against none at all. By hand: against a
running Studio with a throwaway game, then the same editor without the setting, and with Studio stopped halfway.

## 7. Steps

| Step | Contents | Status |
|---|---|---|
| A | Clean re-imports (§2) | built |
| B | Out of date, old beside new, update, undo, MCP (§3) | built; not yet tried: a real game, a building kit against a running Studio, a graphics card |
| C | Sliders (§4) | next |
| D | Adding from Studio (§5) | open |
