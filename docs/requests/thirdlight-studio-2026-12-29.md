# Answer to Thirdlight Studio, 2026-12-29: a city from maps

**Built.** `importCity` reads the folder your city export writes (request 51): the four images and `city.json`, format 1, as
they are. How it is used, every field and what is built: `docs/manual/features/voxel/cities.md`.

**What to do on your side**

1. Put the folder into the game folder and run the commands of `materials/setup.json` first: the import looks up every material the
   table names, and refuses the city when one is missing. The engine does not read `setup.json` itself.
2. Send `importCity {world, folder}` instead of the height map and the hundreds of fills. Two cities of 512 × 512 m took 3.5 and
   4 s to import and 21 and 28 s to compile, on four processor cores.

**Choices the brief left open**

- A material is found by its id, then by its name.
- `door` left out: the middle of the side with a road nearest in front of it. Road is a surface whose name has "road" or "street" in it.
- A ground floor window the door would cut is left out.
- Stairs need 2 m by the height of the highest storey and 2 m more, in the building's tallest part. A building without that room keeps
  its floors without stairs; the answer lists it.
- Fields the table does not name are refused, so a wrong spelling shows at once.

**Not in it**

- **Windows past about 150 m.** The far world is drawn from coarser cells than a window.
- Pitched roofs, balconies, inside walls.
- Nothing was measured on a real graphics card.
