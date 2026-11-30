# Removed in phase 48

Content the engine shipped for the retired level systems (block layers, heightfield terrain, generated
architecture and level kits), moved here when the 3D starter and the Basic Kit were put on voxels (item 48.5).

- `packs/basic-kit/assets/textures/basic-trim-{albedo,normal,orm}.ktx2`: the Basic Kit's trim sheet, worn by its
  block types, architecture presets and the `basic-trim` material. The door keeps its UVs on the sheet's rows
  (`packs/basic-kit/source/layout.json`) and now wears its own grey material.
- `packs/basic-kit/assets/models/basic-window.glb`: the window piece, used only by the level kit.
- `templates/starter-3d/setup/assets/textures/ground-{grass,soil,rock}-{albedo,normal,orm}.ktx2`: the 3D starter's
  layered terrain material.
- `templates/starter-3d/setup/assets/{models/meadow-grass.glb,textures/meadow-grass-albedo.ktx2}` and
  `templates/starter-3d/tools/grass.py`: the grass clumps for the terrain's texel cover (the voxel cover grows the
  Basic Kit's plants).
