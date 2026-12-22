---
covers:
  - src/main/java/com/example/reference/MainActivity.java
  - src/main/res/layout/main.xml
  - src/main/res/values/strings.xml
last_verified: 2026-12-22
status: verified
---

# Counter

## Sub-features

- The button reads `Count: 0` when the app starts.
- Each tap adds one, and the button shows the new count.
- The count is kept in memory only: it starts at 0 again when the app is started again.

## How to get to it (user POV)

Open "Aletha reference app" from the launcher. The counter is the button below the title.

## Driving it with aletha verify

The driver taps the button by its text twice and compares the whole screen after each tap, then starts
the app again and asserts `Count: 0`. It ends with the app's log: the line `reference app ready` and no
crash. Screenshot: `counter-two`.

## Gotchas

- The text of the button is the count, so each tap names the count that is on the screen.
- A change of the screen's orientation keeps the count (`onSaveInstanceState`); the driver has no
  action that turns the device, so that is no sub-feature.
