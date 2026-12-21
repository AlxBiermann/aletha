---
covers:
  - public/app.js
  - templates/index.html.twig
  - src/Controller/PageController.php
last_verified: 2026-12-21
status: verified
---

# Counter

## Sub-features

- The button starts at "Count: 0".
- Each click adds one, and the button shows the new count.
- The count belongs to the open page: it starts over at 0 after a reload.

## How to get to it (user POV)

Open the app's start page. The button "Count: 0" stands directly below the heading.

## Driving it with aletha verify

`aletha verify drive counter` reads the count from the button's name: 0 at first, 1 and 2 after one
and two clicks, 0 again after a reload. It ends with a console without errors. Screenshot: `counter`,
at 2.

## Gotchas

- The count is the button's accessible name, so the name changes with each click. Target the button
  with `role=button[name=/^Count: /]`, not with a fixed name.
