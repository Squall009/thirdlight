# Request to Thirdlight Studio: its own guide for agents (2026-12-23, owner)

**From:** the engine. **To:** the Studio's own session, which decides how to build it. Nothing here is built.

## Why

Every Thirdlight game folder carries the engine's agent skill. Since 2026-12-23 that skill sends agents to the Studio for
materials, trim sheets, effects, characters, pictures, music and voices. It deliberately does not say how the Studio works
or what it can make: the Studio changes faster than the engine, and a copy in every game folder goes stale. The owner
wants the Studio to keep that guide itself and hand it out on request.

## What we ask for

1. **One guide, kept in the Studio's repository**, written for an agent that has never seen the Studio: which tool for which
   asset, the order of work for each kind, how to judge a result, how to deliver it into a game folder, known problems,
   and the licence of each kind of output (above all what may not be sold).
2. **An assistant tool named `studio_guide`** that returns it: the overview without arguments, one chapter by `topic`. The
   engine's skill already names this tool.
3. **A fixed address on the Studio's site** that serves the same text as plain Markdown, for agents that are not
   connected, and a "Copy for AI" button on the page.
4. **A version and a date** in the answer, so an agent can tell whether what it read is current.
5. **What works today comes from the running program**, not from prose: per kind of asset ready, stand-in, offline or not
   built. `studio_status` holds part of this; characters, effects, sound effects and props (not built) are missing in it.
6. **A rule in the Studio's working rules**: a feature is finished when the guide says how to use it. A small test that
   every tool named in the guide exists, and every tool is in the guide, keeps it honest.

## Who owns what

| The engine's manual | The Studio's guide |
|---|---|
| What a good asset is: budgets, shared materials, texture arrays, levels of detail, collision (`docs/manual/guides/game-assets.md`) | How to make one, step by step |
| Importing, placing, performance | What is available now, known problems |
| | Licences |

The numbers live in the engine's manual only; the Studio links to them. Where the Studio thinks one is wrong, it asks.

The Studio's address is left out of the engine's repository on purpose (it is public): the setup line in the guide names it.

## Done when

An agent in a new game folder, told only "make a mossy stone material for this game", finds the guide by itself, makes the
material with the Studio, imports it, and names its licence.
