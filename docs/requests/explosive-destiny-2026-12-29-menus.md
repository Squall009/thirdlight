# Answer to Explosive Destiny, 2026-12-29: sections 4, 5 and 6 (menus, full screen, controller)

**State:** built and tested in the engine, on main once its pull request is merged. The other sections are answered by
the work on them. Nothing in your project changes until you use the new fields.

## 4. Mouse and menus

- **The mouse stays caught.** Fixed: a lock the browser grants after a menu has freed the cursor is let go at once.
- **A resting mouse takes the selection.** Fixed: a widget takes the focus from the mouse only once the pointer has
  really moved, or presses it.
- **Own shell screens.** The shell has `ownScreens: [{ screen, document, simulate? }]`. The action `open` with that name
  shows it in place of the screen it was opened from, and `back` (Escape, pad B) returns. For your page behind the
  pause menu: list it there and open it with `open` instead of `show`.

## 5. Full screen

- **Full screen** is a setting: `{ "do": "engine", "action": "setSetting", "setting": "fullscreen" }` turns it,
  `$flow.graphics.on.fullscreen` reads it, and it is the first line of the engine's graphics menu. F11 and Alt+Enter keep
  working and the menu follows them. A desktop build starts as the player left it.
- **Brightness** is a setting too (`brightness`, 0.7 to 1.5 in the menu, 0.5 to 2 for a field). It lightens the dark
  parts of the 3D picture and leaves black, white and the interface alone.
- **A choice of monitor** is not there. You asked for it later; it stays open.

## 6. Controller

- **Stick look**, on the camera: `lookCurve` (2 is a good start), `tiltSpeed`, `rimBoost` with `rimTime`.
- **As player settings**: fields of the save schema's settings with `engine` `stickLookSpeed`, `stickLookInvert`,
  `mouseLookSpeed`, `mouseLookInvert`. A menu changes them with `setSetting` and shows them from `$flow.settings.<key>`.
  They lie over every camera, so a script that sets `rotateSpeed` while aiming no longer has to know the sensitivity.
  Setting `rotateSpeed` alone slows the tilt in proportion.
- **`runToggle`** on the player controller: a press switches the run, another press or letting go of the move input ends
  it. A key held before the move starts counts.

## Not tried here

No desktop build was started and no real gamepad was used for this: the desktop window, and full screen from a pad
button in a browser, are proven by unit tests only. Please try both on the Steam machine.
