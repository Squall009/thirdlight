# Manual pages retired in phase 48

The manual's pages about the level systems phase 48 removed (block layers,
heightfield terrain, generated architecture, level kits and world
streaming), moved here with `git mv` under their old paths
(`docs/manual/...`). They describe the engine before the removal and are not
authoritative. A project that still holds those systems is described in
`docs/manual/features/migration.md` ("Retired level systems"); levels are
built as voxel worlds (`docs/manual/features/voxel/`).

What stayed was moved to staying pages first: the generic spline (points,
handles, mesh, pieces, `ctx.splines`) to `features/voxel/splines.md`, the
foliage policy to `features/environment.md`, the local light shadow rules to
`features/lighting.md`, the trim sheet's row table to
`features/material-graphs.md`.
