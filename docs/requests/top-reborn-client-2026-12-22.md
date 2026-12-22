# Answer to Top Reborn, 2026-12-22: a shader bar for the login screen

Nothing here was asked for by the game's docs; the owner wants the login screen to say that shaders are still being
prepared.

**What the engine gives.** `ctx.stats.prepared` (`$flow.stats.prepared` in UI documents) is `{done, total}`: the shaders
built ahead of those asked for. It counts the login scene's own, then the project's effects (60 at `r57862`), made one at
a time while the login screen stands and nothing loads. `total` grows when a scene loads.

**What the game draws.** Its own bar along the bottom, `done / total`, hidden once they are equal, with a line such as
"Preparing shaders: you may see a few hitches if you go on now". Going on early needs nothing from the game: the rest are
built while it runs, one at least 150 ms after another.

**Measured** on the floor GPU (Iris Xe, low): most effects are ready about 7 s after the page opens; what is left when a city starts
loading is made once the city stands.

**Not there yet.** A crowd's or a city's own look that is first met while walking is still built then, in the background
for the most part.
