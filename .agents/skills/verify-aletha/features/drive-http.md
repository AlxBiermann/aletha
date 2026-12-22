---
covers:
  - "packages/cli/src/verify/http*"
  - "packages/cli/src/verify/drive-options.ts"
  - "packages/cli/src/verify/drive-state.ts"
  - "packages/core/src/http-*"
  - "packages/core/src/drive-state.ts"
  - "fixtures/drive/http/**"
last_verified: 2026-12-22
status: verified
---

# drive-http

## Sub-features

- `aletha drive http <METHOD> <url>` sends one request to an app on this machine and prints the
  request line, the headers sent, status and reason, the answer's `content-type`, `location` and
  `set-cookie` (and each header an expectation names) and the body, indented by two spaces: JSON
  pretty-printed, text as it is without control characters, both cut after 200 lines, other bytes as
  their number. No body line starts at column 0, so none can pass for an `artifact:` line.
- `--expect-status <n>`, `--expect-header "<name>: <value>"` and `--expect-json <pointer>=<json>` judge
  the answer: exit 1 and one line `drive http: <what>: expected <value>, got <value>` for each that
  does not hold. Without one, any answer exits 0.
- `--save <name>=<pointer>` keeps a value of the body for later calls of the session, which write it as
  `%{name}` in a URL (percent-encoded), a header, a JSON body (escaped) or an expectation;
  `--save-secret` keeps it and never prints it. A call with a failed expectation saves nothing.
- Cookies stay in the session and go back to their host and path. `drive http close` forgets cookies and
  saved values. The session's file is `http-session.json` in its output folder, mode 0600.
- The values of `authorization`, `proxy-authorization`, `cookie`, `set-cookie` and of each
  `--secret-header <name>` are printed as `***`, also where the body or a failure line repeats them
  (a cookie's value from 8 characters on), in the spelling of JSON, a URL or a form, before a long text
  is cut, and in the command line of a verify run's transcript. Of an object or a list that
  `--save-secret` keeps, each text and number inside is hidden.
- A number JavaScript would round, such as an id above 2^53, is read as its text: it is printed in
  quotes and equal only to the same digits.
- Only `127.0.0.1`, `localhost` and `[::1]` are reached, checked before any request; a redirect is
  followed on an allowed origin only (at most five), to another one without the secret headers.
  `--allow-origin <origin>` widens both, `--no-redirect` judges the redirect itself. No proxy setting of
  the environment applies. A URL with a user name or password is refused.
- One line and exit 1 for a malformed option, a method outside `GET`, `HEAD`, `POST`, `PUT`, `PATCH`,
  `DELETE` and `OPTIONS`, a `--body` that is not JSON without a `Content-Type` header of the call, an app that does not
  run (`nothing listens at <origin>; start the app first`), one that does not answer within `--timeout`
  (1 to 600 seconds, default 30) and a body above 4 MiB.

## How to get to it (user POV)

Start the app, then for example
`aletha drive http POST http://127.0.0.1:3000/todos --body '{"title":"Buy milk"}' --expect-status 201 --save id=/id`
and `aletha drive http GET http://127.0.0.1:3000/todos/%{id}`. `--session` and `--out` work as in
`drive web`. In a verify skill's driver the calls go through `ctx.aletha` with `ctx.session`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs drive-http`. It starts the scratch API
`fixtures/drive/http/server.mjs` on a free loopback port and asserts: one line for a wrong status, header
and value; a redirect followed on the same origin, judged itself with `--no-redirect` and refused to
`example.com`; `example.com` and a pointer without a slash refused; a login whose cookie, saved id and
saved token reach the next call while no output holds the token, the cookie or the secret header; `close`
removing the session's file, after which `%{id}` is unknown. The API is stopped at the end.

## Gotchas

- The pointer of `--expect-json` ends at the first `=` whose rest is JSON; a text needs its quotes, which
  a shell eats: `'/title="Buy milk"'`.
- `--body` shows in the caller's shell and in a verify transcript: a password goes into `--body-file`.
- `Domain`, `Secure` and `SameSite` of a cookie are not read: a cookie goes back to its own host only.
- The options of `close` are its own because `drive` takes its options by position; without that,
  commander gave `--session` to `drive http` and closed the default session.
- `packages/core/src/drive-state.ts` holds the session state of every driver, `drive mobile` included: a
  change for one drifts this map too.
