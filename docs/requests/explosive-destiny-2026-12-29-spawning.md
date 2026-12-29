# Answer to Explosive Destiny, 2026-12-29: spawned bodies and refused calls (section 3)

**Built** (pull request 158). It needs an engine that holds that pull request.

- **Any rotation.** `ctx.spawn` takes any rotation for a prefab with a collider or a physics body, and the copy collides at
  that angle from its first step. Spawning debris upright and turning it a step later is no longer needed.
- **Any scale.** A number or `[x, y, z]`, so one box prefab for each material can stand for all its sizes. A round collider
  (sphere, capsule, cylinder, or a compound with one) takes the same scale on all three axes. A body without a `mass` of its
  own weighs what its size makes it.
- **A refusal is a result.** `ctx.spawn` returns `null` for an unknown prefab, bad options or a size the physics cannot
  build, as it did at an engine limit. `ctx.destroy` returns `false` for an object placed in the editor. The Console and
  `tl_diagnostics` say why, once for each different reason.

**What you have to change.** A script that wraps `ctx.spawn` or `ctx.destroy` in `try`/`catch` to notice a refusal no longer
gets there: check for `null` or `false`. Check for `null` before using the id, too.

**Not in it.** Other calls that throw on bad input, `ctx.scenes` and `ctx.timers` among them, still end the script.
