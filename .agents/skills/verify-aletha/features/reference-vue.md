---
covers:
  - "fixtures/reference/vue/**"
last_verified: 2026-12-17
status: verified
---

# reference-vue

## Sub-features

- Vite builds the Vue single-file components into the page titled `Aletha reference app`.
  The app logs `reference app ready` at startup.
- A click increments the counter and updates its computed label.
- The todo form rejects an empty submission with `Enter a todo first`. Enter and `Add` append
  todos in order. A successful submission clears the alert.
- The `Dark mode` setting survives a reload; the counter and todos do not.

## How to get to it (user POV)

Install the fixture separately with
`pnpm --dir fixtures/reference/vue install --frozen-lockfile --ignore-scripts`. Run
`pnpm --dir fixtures/reference/vue run build` and `pnpm --dir fixtures/reference/vue run preview`.
Open the printed URL, click `Count: 0`, try `Add` with and without a todo, then check `Dark mode`
and reload the page. `pnpm --dir fixtures/reference/vue run smoke` builds and checks the HTML
with a temporary preview server, printing `smoke ok: vue` on success.

## Driving it with the CLI harness

After the fixture install, run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-vue`.
The driver builds `fixtures/reference/vue/` into a temporary directory, checks the HTML title,
and serves the build on a free loopback port. Each command must exit 0.

- `aletha drive web open` names the page and session. The first snapshot shows the heading,
  `Count: 0`, `New todo`, `Add` and an unchecked `Dark mode`, without an alert or list item.
  `console` includes `[INFO] reference app ready`.
- Clicking the counter changes its label to `Count: 1`. An empty `Add` shows the alert and no
  item. Enter adds `Buy milk` and clears the alert. `Add` appends `Walk dog` after `Buy milk`.
- `style html background-color` changes from `rgb(255, 255, 255)` to `rgb(26, 26, 26)` when the
  checkbox is clicked. After `reload`, the checkbox is checked and the background still dark,
  but the count is back to zero and the list empty.
- `close` reports the session closed and `playwright cli list` no longer lists it.

## Gotchas

- The root install does not provide the fixture's Vite. CI runs the HTTP smoke in the `fixtures`
  job; the browser drive is local, not a proof replayed by `gate-exec`.
- The counter's accessible name changes when clicked, and a reload replaces the page's refs.
  The driver uses role locators and reads the new state from snapshots.
