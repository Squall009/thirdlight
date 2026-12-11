# Fix batch 2: scatter (owner, 2026-12-11)

The owner's model: one scatter asset per voxel material, any number of items with their own settings, growing
wherever the material is used. Today's dressing already is that but for the rows below. Lean run: each fix with its
unit tests, one `tools/gate.sh check` before the merge, merge, deploy. Scope fixed; anything new is one line under the
roadmap's "noted for after". Each row: state, one line, commit.

| # | Fix | From | State |
|---|---|---|---|
| S1 | Scatter grows on a material's surfaces in structure grids too (nothing still grows on world ground under a structure's floor) | owner; Temporal G45 | done — cover grows in structure grids (Play + editor, the page turns it with the grid), world ground under a floor grows none in the editor too; large in structures noted for after; editor unverified in a browser, a6cb7df33 |
| S2 | An item keeps clear of other items by a distance of its own (no grass inside a trunk, bushes apart from trees) | owner | open |
| S3 | `hang`: an item's model axis points down the fall line on a slope (vines, curtains, icicles) | Temporal G48 | done — `hang` (+x, -x, +z, -z): the axis down the fall line, `yaw` a spread round it; cover only, card + reference + manual; looks unverified in a browser, 1e20e7224 |
| S4 | `float`: an item stands on the liquid's surface where its water-depth rule holds (lilies, duckweed, litter) | Temporal G49 | done — `float`: on the liquid's top over its bed, level, the bed's conditions (waterDepth) picking where; cover only, card + reference + manual; looks unverified in a browser, 1edf0d223 |
| S5 | A brush that adds and removes a material's large plants by hand (replaces G46's instance brush on voxel ground) | owner; Temporal G46 | open |
| S6 | "Dressing" is called "Scatter" in the editor, the manual and tool texts (stored names and op names unchanged unless an add-only alias is cheap) | owner | open |
| S7 | Answer to Temporal in `docs/requests/temporal-<date>.md` for G45, G46, G48, G49 | — | open |

Internal calls:
- S1: a structure's large plants are not built (stored by world tile and stamped into the world grid; per-structure lists are a format change): noted for after in the roadmap.
- S3: `hang` is cover only (a large plant's cells are stamped upright); with it `yaw` is a spread (absent 0, so canonical keeps 360 and drops 0 there); ground flatter than about a degree has no fall line and turns at random; a dressing's field only (a stored scatter rule has none).
- S4: `float` is cover only; a floating plant's conditions are its bed's (waterDepth reads the water over it), it stands at the water's top with an upright normal; on dry ground it stands on the ground; river waves are not followed (the still level).
