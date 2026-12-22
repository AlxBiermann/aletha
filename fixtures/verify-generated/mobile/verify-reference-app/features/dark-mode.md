---
covers:
  - src/main/java/com/example/reference/MainActivity.java
  - src/main/res/layout/main.xml
  - src/main/res/values/strings.xml
  - src/main/res/values/styles.xml
last_verified: 2026-12-22
status: verified
---

# Dark mode

## Sub-features

- A first start is light and the checkbox "Dark mode" is not checked.
- Checking the box makes the background of the app dark at once.
- Clearing the box makes it light again at once.
- The setting, on or off, is still there when the app is started again, checkbox and background alike.

## How to get to it (user POV)

Open "Aletha reference app" from the launcher. The checkbox "Dark mode" is the last element, below the
todos.

## Driving it with aletha verify

The driver asserts the light screen, checks the box, asserts the dark one, counts once, starts the app
again and asserts it once more; then the same with the box cleared. Each assertion covers the checkbox
and the most frequent colour of the screen, its background. The count is 0 after each restart, which
shows that the app was really started again. Screenshots: `dark-mode-on` and `dark-mode-off`.

## Gotchas

- The colour of the texts changes too, and no action reads it: the screenshots show it.
- The setting is kept in the app's preferences, so `launch --clear` and an uninstall remove it.
- The app ignores the system's dark mode: a first start is light on every device.
