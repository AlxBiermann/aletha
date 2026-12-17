---
covers:
  - src/App.vue
last_verified: 2026-12-17
status: verified
---

# Counter

## Sub-features

- The button starts at zero.
- Each click adds one to the number on the button.
- Reloading the page starts the count over.

## How to get to it (user POV)

Open the home page and click the Count button under the Aletha reference app heading.
The button itself shows the new count.

## Driving it with aletha verify

`aletha verify drive counter` checks the label at zero, clicks twice and checks for one
and then two. It reloads the same page and looks for zero again.

## Gotchas

The accessible name changes on every click. Target the current count, not the initial label.
