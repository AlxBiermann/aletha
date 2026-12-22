// Driver of features/drive-http.md: `aletha drive http` against a scratch API on a free loopback
// port. Contract: ../SKILL.md. The API is a process of its own, so the CLI can run synchronously.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DriveFailure, FIXTURES, aletha, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["drive/http/server.mjs"];

const SECRETS = ["scratch-token-value", "scratch-cookie-value", "s3cret-key"];

/** Starts the scratch API; resolves to the process and its address. */
function serve() {
  const child = spawn(process.execPath, [join(FIXTURES, fixtures[0])], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.once("exit", (code) => reject(new DriveFailure(`the scratch API exited with ${code}`)));
    createInterface({ input: child.stdout }).once("line", (line) => {
      resolve({ child, url: line.replace("listening on ", "") });
    });
  });
}

/** `aletha drive http <args>` in `cwd`: prints the call, checks exit code and texts. */
function caller(cwd, url) {
  return (label, args, { exit = 0, includes = [], excludes = SECRETS } = {}) => {
    const { code, out } = aletha(["drive", "http", ...args], cwd);
    const shown = (text) => text.replaceAll(url, "<url>");
    console.log(`## ${label}\n$ aletha drive http ${shown(args.join(" "))}`);
    console.log(`${shown(out)}exit ${code}\n`);
    if (code !== exit) throw new DriveFailure(`${label}: expected exit ${exit}, got ${code}`);
    for (const text of includes) {
      if (!out.includes(text)) throw new DriveFailure(`${label}: missing ${JSON.stringify(text)}`);
    }
    for (const text of excludes) {
      if (out.includes(text)) throw new DriveFailure(`${label}: printed ${JSON.stringify(text)}`);
    }
  };
}

function answers(http, url) {
  http(
    "a wrong status, header and value each get a line",
    [
      ...["GET", `${url}/new`, "--expect-status", "201", "--expect-header", "x-id: 1"],
      ...["--expect-json", "/moved=false"],
    ],
    {
      exit: 1,
      includes: [
        "drive http: status: expected 201, got 200\n",
        'drive http: header x-id: expected "1", got nothing\n',
        "drive http: /moved: expected false, got true\n",
      ],
    },
  );
  http("a redirect on the same origin is followed", [
    "GET",
    `${url}/old`,
    "--expect-json",
    "/moved=true",
  ]);
  http("a redirect can be judged itself", [
    ...["GET", `${url}/old`, "--no-redirect", "--expect-status", "302"],
    ...["--expect-header", "location: /new"],
  ]);
}

function refusals(http, url) {
  http("a redirect to another host is refused", ["GET", `${url}/away`], {
    exit: 1,
    includes: ["drive http: the redirect 302 is at http://example.com, not on this machine"],
  });
  http("another host is refused", ["GET", "http://example.com/"], {
    exit: 1,
    includes: ["drive http: the URL is at http://example.com, not on this machine"],
  });
  http("a malformed pointer is refused", ["GET", url, "--expect-json", "moved=true"], {
    exit: 1,
    includes: ['drive http: --expect-json: "moved" is no JSON pointer'],
  });
}

function session(http, url, cwd) {
  const user = ["GET", `${url}/users/%{id}`];
  http(
    "a login keeps its cookie, a value and a secret value",
    [
      ...["POST", `${url}/login`, "--body", '{"name":"ada"}'],
      ...["--save", "id=/user/id", "--save-secret", "token=/token", "--expect-status", "200"],
    ],
    { includes: ["< set-cookie: sid=***\n", '"token": "***"', "saved: id = 7\n"] },
  );
  http(
    "later calls send them, masked in the output",
    [
      ...[...user, "--header", "Authorization: Bearer %{token}"],
      ...["--header", "X-Key: s3cret-key", "--secret-header", "x-key"],
      ...[
        "--expect-status",
        "200",
        "--expect-json",
        '/tags=["admin"]',
        "--expect-json",
        "/id=%{id}",
      ],
    ],
    { includes: ["> authorization: ***\n", "> x-key: ***\n", '"name": "Ada"'] },
  );
  http("close forgets the session", ["close"], { includes: ["closed: session aletha\n"] });
  http("a value of a closed session is unknown", user, {
    exit: 1,
    includes: ["%{id} is not saved in this session; saved: nothing"],
  });
  if (existsSync(join(cwd, ".aletha/.cache/drive/aletha/http-session.json"))) {
    throw new DriveFailure("close left the session's file");
  }
}

export default async function drive() {
  const { child, url } = await serve();
  child.removeAllListeners("exit");
  try {
    const cwd = makeTempDir();
    const http = caller(cwd, url);
    answers(http, url);
    refusals(http, url);
    session(http, url, cwd);
  } finally {
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await ended;
  }
}
