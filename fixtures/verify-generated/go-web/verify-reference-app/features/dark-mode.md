---
covers:
  - internal/web/static/index.html
  - internal/web/static/app.js
  - internal/web/static/styles.css
  - internal/web/web.go
last_verified: 2026-12-21
status: verified
---

# Dark mode

A page is light or dark by four values of the `html` element: text colour, background colour, colour
scheme and accent colour.

## Sub-features

- A first visit shows the light page with the box `Dark mode` not checked.
- Checking the box turns the page dark at once; unchecking it turns the page light at once.
- The choice survives a reload, switched on as well as switched off.

## How to get to it (user POV)

Open the app's address. The checkbox `Dark mode` is the last element of the page.

## Driving it with aletha verify

`aletha verify drive dark-mode` asserts the light page, checks the box and asserts the dark page,
reloads and asserts it again, then unchecks the box and does the same for the light page. Every one of
these assertions checks the box and all four values. It asserts at the end that the console holds no
error, and saves the screenshot `dark-mode`.

## Gotchas

- The colours are set on the root element: read them with `style html <property>`. The `body` has no
  background of its own.
- The setting is the key `dark-mode` in `localStorage`, `on` or `off`. It is tied to the address, port
  included, so it does not carry over to the next launch, which gets another port.
- That the page really loaded again shows in the counter: the driver raises it to 1 before each reload
  and asserts `Count: 0` after it.
- The driver makes about 40 browser calls and takes about a minute, the longest of this skill.
