# Driving an HTTP API with `aletha drive http` and `aletha drive db`

For a surface whose users are programs: a REST or JSON API without a page. `drive http` sends a
request as a client does and judges the answer; `drive db` reads what the request left in the
database. No browser is involved. An app that serves a page and the API behind it is driven through
its page (`web.md`); this file then holds for the routes other programs call.

## Features are journeys of a caller

Not one feature per route. A feature is what a client wants done, from its first request to the
state it relies on: "keep a list of todos" creates one, reads it back, changes it and deletes it.
Give a route a feature of its own when a client uses it alone, as a monitor uses a health check.

Each journey holds:

- **The state after every write, read from the database** (`drive db`). An answer of `201` says what
  the handler returned, not what it stored; a journey must fail when the app answers success
  without storing. A second `GET` is a check too, but of the app by the app.
- **One rejecting case at least**: the input the app refuses, with its status, its error and the
  proof that nothing was stored (a `db diff` that shows no change).
- The status and the members of the body a client reads, not the whole body when parts of it differ
  from run to run.

## What `launch` gives

`launch` resolves to `{ url, stop }` and whatever else the drivers need, such as the database: a
driver gets the same object as `app`. The data lives in a folder of the run's own, never in the
database a developer uses.

```js
export async function launch(ctx) {
  const db = join(await ctx.tempDir(), "app.db");
  const server = await ctx.start("node", ["server.js"], {
    env: { DATABASE_FILE: db, PORT: "0" },
    ready: /^listening on (http:\/\/\S+)$/,
  });
  return { url: server.match[1], stop: server.stop, db };
}
```

Migrations and seeds run before the start with `ctx.run`, unless the app does them itself. Take the
address from the ready line; where the app prints none, choose a port, and say so in `Launch`.
`doctor` checks the install, the build and the version of the runtime the app names, where it has
them; an app without dependencies and without a build needs no install, and still has files to check.

## The driver

Every call names the run's session, `ctx.session`; the runner closes it at the end, so a driver never
calls `close`. The session keeps cookies and saved values between calls. Its name is the same in every
run of a feature from one folder, so two drives of one feature never run at the same time.

```js
export default async function drive(ctx, app) {
  const http = (label, args, expect = {}) =>
    ctx.aletha(["drive", "http", ...args, "--session", ctx.session], { label, ...expect });
  const db = (label, args, expect = {}) =>
    ctx.aletha(["drive", "db", ...args, "--session", ctx.session], { label, ...expect });
  const todos = ["--table", "todos", "--sqlite", app.db];

  await db("the table before", ["snapshot", "start", ...todos]);
  await http("create a todo", [
    ...["POST", `${app.url}/todos`, "--body", '{"title":"Buy milk"}'],
    ...["--expect-status", "201", "--expect-json", '/title="Buy milk"', "--save", "id=/id"],
  ]);
  await db("it is stored, and nothing else changed", ["diff", "start"], {
    includes: ["table todos: 1 added, 0 removed, 0 changed", '"title":"Buy milk"'],
  });
  await db("the table with the todo", ["snapshot", "created", ...todos]);
  await http("an empty title is refused", [
    ...["POST", `${app.url}/todos`, "--body", '{"title":""}', "--expect-status", "422"],
  ]);
  await db("and stores nothing", ["diff", "created"], {
    includes: ["table todos: 0 added, 0 removed, 0 changed"],
  });
  await http("delete it", ["DELETE", `${app.url}/todos/%{id}`, "--expect-status", "204"]);
  await db("the row is gone", ["diff", "created"], {
    includes: ["table todos: 0 added, 1 removed, 0 changed"],
  });
}
```

## `drive http <METHOD> <url>`

| Option                                | What it does                                                              |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `--header "<name>: <value>"`          | sends a header; repeat it                                                 |
| `--body <json>`, `--body-file <file>` | the request's body, JSON unless the call names a `Content-Type`           |
| `--expect-status <n>`                 | fails the call on another status                                          |
| `--expect-header "<name>: <value>"`   | fails it unless the answer has the header with exactly this value         |
| `--expect-json <pointer>=<json>`      | fails it unless the body has this value at the JSON pointer; repeat it    |
| `--save <name>=<pointer>`             | keeps the value there; a later URL, header or body writes it as `%{name}` |
| `--save-secret <name>=<pointer>`      | the same, never printed: a token, a session id                            |
| `--secret-header <name>`              | a header whose value is never printed                                     |
| `--no-redirect`                       | judges a redirect itself; without it one on the same origin is followed   |
| `--allow-origin <origin>`             | lets the call reach another origin than this machine                      |
| `--timeout <seconds>`                 | how long to wait for the answer, 30 unless you set it                     |

- Without an `--expect-…` a call passes on any answer, a `500` too: give every call its status.
- A pointer starts with a slash: `/title`, `/items/0/id`; the whole body is the empty one
  (`--expect-json '=[]'`). The value after the first `=` is JSON, so a text needs its quotes
  (`/title="Buy milk"`). Objects compare without regard to the order of their members, arrays with it.
- The output is the request line, the headers sent, status and reason, the headers `content-type`,
  `location` and `set-cookie` and those an expectation names (`< location: /todos/3`), then the body,
  indented by two spaces. A failed expectation is one line: `/title: expected "Buy milk", got ""`.
- A body that is not JSON is refused, unless the call names its type: broken JSON is sent with
  `--header "Content-Type: application/json"`.
- `%{name}` stands for a value as it was saved: in a URL it is percent-encoded, in a JSON body
  escaped, so write the quotes around a text yourself (`{"parent":"%{id}"}`, or `{"parent":%{id}}`
  for a number).
- A sign-in is a call of the journey: `--save-secret token=/token`, then
  `--header "Authorization: Bearer %{token}"`. Cookies need nothing. The values of `Authorization`,
  `Cookie` and `Set-Cookie` are printed as `***`. The transcript shows a call's `--body` as it is, so
  a password goes into a file (`--body-file`) the run writes or the repository keeps out of git.
- Only this machine is reached (`127.0.0.1`, `localhost`, `[::1]`).

## `drive db`

- `query "<select>" --sqlite <file>` prints each row as a line of JSON, then `rows: <n>`.
  `--param <json>` gives the values of `?1`, `?2` in order, `--expect '<rows as JSON>'` compares all
  rows and columns with what the `SELECT` names, `--expect-rows <n>` their number.
- `snapshot <name> --table <table> --sqlite <file>` keeps the rows of a table with a primary key (up
  to 10000; repeat `--table`). `diff <name>` prints what changed since: a line of counts
  (`table todos: 1 added, 0 removed, 0 changed`), then `+ <row>`, `- <row>` or
  `~ id=3: done 0 -> 1`. Assert the line of counts, or a journey does not see a second row that
  should not be there.
- It only reads: the engine refuses everything but a `SELECT`. SQLite has no boolean, so `true` is
  read as `1`.
- PostgreSQL works through the `psql` on the `PATH`: `--postgres-env ALETHA_DB_URL` in place of
  `--sqlite <file>`, with `$1`, `$2` for the values. The option names the environment variable that
  holds the URL. The run passes on variables whose name starts with `ALETHA_DB_` and no other
  database variable, so whoever starts the drive sets it; `doctor` reports it when it is missing, and
  `launch` hands the app the same URL. Use a database made for tests, never production.
- A store neither can read (another database, files, a message that was sent) is read with `ctx.run`
  and the tool the repository has for it.

## What goes into the generated skill

- `Launch`: the start command, the ready line, where the run's database lies and what seeds it.
- `Drive`: that the drivers use `aletha drive http` and `aletha drive db`, how they sign in, and the
  call that explores by hand: `aletha drive http GET <url>` against an app the reader started.
- `Evidence`: a run leaves its transcript and no screenshot or video, so a proof is that transcript;
  where the repository has `.aletha/policy.json`, it is captured with `aletha evidence run`, without
  `evidence artifacts`. The snapshots stay as
  `.aletha/.cache/drive/<session>/db-<name>.json` below the top of the git repository, readable by
  the user only; `git check-ignore -q .aletha/.cache/probe` there exits 0 when git ignores them,
  otherwise add the line `.aletha/.cache/` to the `.gitignore`.
- `Cleanup`: the runner removes the database with its temp folder and closes the HTTP session; the
  snapshots stay until someone removes that folder.
- A map's `covers`: the modules that hold the route, the rule and the storage of the journey.
