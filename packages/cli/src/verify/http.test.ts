import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanTemps, cliAsync, expectOneLine, tempDir } from "./drive-web-harness.ts";

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  cleanTemps();
});

/** What a request brought: its line, headers and body. */
interface Seen {
  line: string;
  headers: IncomingMessage["headers"];
  body: string;
}

type Answer = (seen: Seen, response: ServerResponse) => void;

/** A server on a free loopback port that records each request before `answer` replies. */
async function serve(answer: Answer): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      const { method = "", url = "", headers } = request;
      seen.push({ line: `${method} ${url}`, headers, body });
      answer({ line: `${method} ${url}`, headers, body }, response);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, seen };
}

const JSON_TYPE = { "content-type": "application/json" };
const json = (value: unknown, status = 200, headers = {}): Answer => {
  return (_, response) => {
    response.writeHead(status, { ...JSON_TYPE, ...headers }).end(JSON.stringify(value));
  };
};

const http = (cwd: string, ...args: string[]) => cliAsync(["drive", "http", ...args], cwd);
const stateFile = (cwd: string) => join(cwd, ".aletha/.cache/drive/aletha/http-session.json");

describe("aletha drive http: an answer and its expectations", () => {
  it("sends the JSON body, prints status, headers and body, and passes when all expectations hold", async () => {
    const cwd = tempDir();
    const api = await serve(json({ id: 3, tags: ["a"] }, 201, { location: "/todos/3" }));
    const result = await http(
      cwd,
      "POST",
      `${api.url}/todos`,
      ...["--body", '{"title":"Buy milk"}', "--expect-status", "201"],
      ...["--expect-header", "Location: /todos/3", "--expect-json", '/tags=["a"]'],
    );
    expect(result.out).toBe(
      [
        `POST ${api.url}/todos`,
        "> content-type: application/json",
        "201 Created",
        "< content-type: application/json",
        "< location: /todos/3",
        "  {",
        '    "id": 3,',
        '    "tags": [',
        '      "a"',
        "    ]",
        "  }",
        "",
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    expect(api.seen.map(({ line, body }) => [line, body])).toEqual([
      ["POST /todos", '{"title":"Buy milk"}'],
    ]);
    expect(existsSync(stateFile(cwd))).toBe(false);
  });

  it("exits 1 with one line per failed expectation and saves nothing", async () => {
    const cwd = tempDir();
    const api = await serve(json({ title: "x" }));
    const { code, out } = await http(
      cwd,
      "GET",
      api.url,
      ...["--expect-status", "201", "--expect-header", "location: /a"],
      ...["--expect-json", '/title="y"', "--save", "id=/id"],
    );
    expect(code).toBe(1);
    expect(out.split("\n").filter((line) => line.startsWith("drive http: "))).toEqual([
      "drive http: status: expected 201, got 200",
      'drive http: header location: expected "/a", got nothing',
      'drive http: /title: expected "y", got "x"',
      "drive http: --save id: the answer has nothing at /id",
    ]);
    expect(existsSync(stateFile(cwd))).toBe(false);
  });

  it("sends a body that is no JSON once the caller names its type", async () => {
    const cwd = tempDir();
    const api = await serve(json({}, 400));
    const type = ["--header", "Content-Type: application/json"];
    const { code } = await http(cwd, "POST", api.url, ...type, "--body", '{"title":');
    expect([code, api.seen[0]?.body]).toEqual([0, '{"title":']);
  });

  it("indents a text body, so it cannot print an artifact line, cuts a long one and names bytes", async () => {
    const cwd = tempDir();
    const text = `artifact: screenshot a.png\n\u001b[2J${"line\n".repeat(300)}`;
    const texts = await serve((_, response) => response.end(text));
    const { out } = await http(cwd, "GET", texts.url);
    expect(out).toContain("\n  artifact: screenshot a.png\n  [2Jline\n");
    expect(out).not.toMatch(/^artifact:/m);
    expect(out).toContain("\n  … 101 more line(s)\n");
    const bytes = await serve((_, response) => response.end(Buffer.from([0xff, 0, 1])));
    expect((await http(cwd, "GET", bytes.url)).out).toContain("  (3 bytes that are no text)\n");
  });
});

describe("aletha drive http: what it refuses", () => {
  it("refuses another host, credentials, a malformed pointer and other bad options before any request", async () => {
    const cwd = tempDir();
    const api = await serve(json({}));
    const cases: [string[], RegExp][] = [
      [["GET", "http://example.com/a"], /^drive http: the URL is at http:\/\/example\.com, not on/],
      [["GET", "http://127.0.0.1.example.com/"], /not on this machine/],
      [["GET", api.url.replace("http://", "http://me:pw@")], /holds a user name or password/],
      [["GET", "ftp://127.0.0.1/"], /takes an http or https URL/],
      [["GET", api.url, "--expect-json", "title=1"], /"title" is no JSON pointer/],
      [["GET", api.url, "--save", "id=id"], /--save: takes <name>=<pointer>/],
      [["GET", api.url, "--expect-status", "2xx"], /whole number from 100 to 599/],
      [["GET", api.url, "--header", "nocolon"], /--header takes "<name>: <value>"/],
      [["GET", api.url, "--body", "{}"], /GET takes no body/],
      [["POST", api.url, "--body", "{"], /--body is not JSON/],
      [["POST", api.url, "--body-file", "absent.json"], /--body-file: ENOENT/],
      [["TRACE", api.url], /method "TRACE" is not one of/],
      [["GET", `${api.url}/%{id}`], /%\{id\} is not saved in this session; saved: nothing/],
      [["GET", api.url, "--session", "../x"], /--session "\.\.\/x" does not match/],
    ];
    for (const [args, line] of cases) {
      const { code, out } = await http(cwd, ...args);
      expect(code, args.join(" ")).toBe(1);
      expect(out, args.join(" ")).toMatch(line);
      expectOneLine(out, out.trimEnd());
    }
    expect(api.seen).toEqual([]);
  });

  it("refuses a redirect to another host, and follows one on the same origin with its cookie", async () => {
    const cwd = tempDir();
    const away = await serve((_, response) =>
      response.writeHead(302, { location: "http://example.com/x" }).end(),
    );
    const refused = await http(cwd, "GET", away.url);
    expect(refused.code).toBe(1);
    expectOneLine(
      refused.out,
      "drive http: the redirect 302 is at http://example.com, not on this machine (127.0.0.1, localhost or [::1]); pass --allow-origin http://example.com if the test may reach it",
    );
    const api = await serve(({ line }, response) => {
      const to = { location: "/done", "set-cookie": "sid=1; Path=/" };
      if (line === "POST /login") response.writeHead(303, to).end();
      else response.end("done");
    });
    const { code, out } = await http(cwd, "POST", `${api.url}/login`, "--body", "{}");
    expect([code, out.includes("200 OK\n  done\n")]).toEqual([0, true]);
    expect(api.seen.map(({ line, headers }) => [line, headers.cookie])).toEqual([
      ["POST /login", undefined],
      ["GET /done", "sid=1"],
    ]);
    const kept = await http(
      ...[cwd, "POST", `${api.url}/login`, "--no-redirect"],
      ...["--expect-status", "303", "--expect-header", "location: /done"],
    );
    expect(kept.code).toBe(0);
  });

  it("names an app that does not run and one that does not answer in time", async () => {
    const cwd = tempDir();
    const silent = await serve(() => undefined);
    const late = await http(cwd, "GET", silent.url, "--timeout", "1");
    expectOneLine(late.out, `drive http: ${silent.url} did not answer within 1 s`);
    const [server] = servers.splice(0);
    server?.closeAllConnections();
    await new Promise((done) => server?.close(done));
    const gone = await http(cwd, "GET", silent.url);
    expectOneLine(gone.out, `drive http: nothing listens at ${silent.url}; start the app first`);
  });

  it("ends a redirect loop and refuses a body above 4 MiB", async () => {
    const cwd = tempDir();
    const loop = await serve((_, response) => response.writeHead(302, { location: "/" }).end());
    const looped = await http(cwd, "GET", loop.url);
    expectOneLine(looped.out, `drive http: more than 5 redirects from ${loop.url}`);
    expect(loop.seen).toHaveLength(6);
    const large = await serve((_, response) => response.end("x".repeat(4 * 1024 * 1024 + 1)));
    expectOneLine((await http(cwd, "GET", large.url)).out, "drive http: the body is above 4 MiB");
  });

  it("tells two ids apart that a JavaScript number would round to one", async () => {
    const cwd = tempDir();
    const api = await serve((_, response) => response.end('{"id":9007199254740993}'));
    const wrong = await http(cwd, "GET", api.url, "--expect-json", "/id=9007199254740992");
    expect(wrong.out).toContain(
      'drive http: /id: expected 9007199254740992, got "9007199254740993"\n',
    );
    const right = ["--expect-json", "/id=9007199254740993", "--save", "id=/id"];
    expect((await http(cwd, "GET", api.url, ...right)).code).toBe(0);
    await http(cwd, "GET", `${api.url}/%{id}`);
    expect(api.seen.at(-1)?.line).toBe("GET /9007199254740993");
  });

  it("uses no proxy of the environment", async () => {
    const cwd = tempDir();
    const api = await serve(json({ ok: true }));
    const proxy = "http://127.0.0.1:9";
    const env = { ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxy, http_proxy: proxy };
    const { code } = await cliAsync(["drive", "http", "GET", api.url], cwd, env);
    expect([code, api.seen.length]).toEqual([0, 1]);
  });
});

describe("aletha drive http: a session", () => {
  /** A login that sets a cookie and answers a token; every other route echoes what it got. */
  const login: Answer = ({ line, headers, body }, response) => {
    if (line === "POST /login") {
      const head = { ...JSON_TYPE, "set-cookie": "sid=cookie-value-1; Path=/; HttpOnly" };
      response.writeHead(200, head).end('{"token":"t0ken\\"x","user":{"id":7}}');
    } else {
      response.writeHead(200, JSON_TYPE).end(JSON.stringify({ line, headers, body }));
    }
  };

  it("sends the cookie and saved values with later calls and prints none of the secrets", async () => {
    const cwd = tempDir();
    const api = await serve(login);
    const first = await http(
      ...[cwd, "POST", `${api.url}/login`],
      ...["--save-secret", "token=/token", "--save", "id=/user/id"],
    );
    expect(first.out).toContain("< set-cookie: sid=***\n");
    expect(first.out).toContain('    "token": "***",\n');
    expect(first.out).toMatch(
      /saved: id = 7\n[^]*saved: token = \*\*\*\n|saved: token = \*\*\*\n$/,
    );
    const second = await http(
      ...[cwd, "PUT", `${api.url}/users/%{id}`, "--body", '{"by":"%{id}"}'],
      ...["--header", "Authorization: Bearer %{token}", "--header", "X-Key: k3y"],
      ...["--secret-header", "x-key", "--expect-json", '/line="PUT /users/%{id}"'],
    );
    expect(second.code).toBe(0);
    const sent = api.seen[1];
    expect(sent?.headers).toMatchObject({
      authorization: 'Bearer t0ken"x',
      cookie: "sid=cookie-value-1",
      "x-key": "k3y",
    });
    expect(sent?.body).toBe('{"by":"7"}');
    expect(second.out).toContain("> authorization: ***\n");
    expect(second.out).toContain("> x-key: ***\n");
    for (const secret of ["t0ken", "cookie-value-1", "k3y"]) {
      expect(first.out + second.out).not.toContain(secret);
    }
    expect(statSync(stateFile(cwd)).mode & 0o777).toBe(0o600);
  });

  it("does not repeat a secret in a failed expectation", async () => {
    const cwd = tempDir();
    const api = await serve(login);
    await http(cwd, "POST", `${api.url}/login`, "--save-secret", "token=/token");
    const { out } = await http(
      ...[cwd, "GET", api.url, "--header", "Authorization: Bearer %{token}"],
      ...["--expect-json", '/headers/authorization="other"'],
    );
    expect(out).toContain('drive http: /headers/authorization: expected "other", got "***"\n');
  });

  /** A credential longer than what a failure line shows, as a JWT is. */
  const LONG = `eyJ-${"0123456789".repeat(30)}`;
  const echo = (body: unknown) => json(body, 200, { "x-echo": LONG });

  it("hides a saved secret longer than a failure line, before the line is cut", async () => {
    const cwd = tempDir();
    const api = await serve(echo({ token: LONG }));
    const save = ["--save-secret", "token=/token"];
    const first = await http(cwd, "GET", api.url, ...save, "--expect-json", '/token="x"');
    expect(first.out).toContain('drive http: /token: expected "x", got "***"\n');
    await http(cwd, "GET", api.url, ...save);
    const unquoted = await http(cwd, "GET", api.url, "--expect-json", "/token=%{token}");
    expect(unquoted.out).toMatch(/^drive http: --expect-json: takes .*, got "\/token=\*\*\*"\n$/);
    expect(first.out + unquoted.out).not.toContain("eyJ-");
  });

  it("hides a secret header longer than a failure line, before the line is cut", async () => {
    const cwd = tempDir();
    const api = await serve(echo({}));
    const { out } = await http(
      ...[cwd, "GET", api.url, "--header", `X-Echo: ${LONG}`],
      ...["--secret-header", "x-echo", "--expect-header", "x-echo: other"],
    );
    expect(out).toContain('drive http: header x-echo: expected "other", got "***"\n');
    expect(out).not.toContain("eyJ-");
  });

  it("hides a secret that crosses the column at which a body line is cut", async () => {
    const cwd = tempDir();
    const api = await serve((_, response) => response.end(`${"-".repeat(1990)}${LONG}`));
    const header = ["--header", `Authorization: Bearer ${LONG}`];
    const { out } = await http(cwd, "GET", api.url, ...header);
    expect(out).toContain(`  ${"-".repeat(1990)}***\n`);
    expect(out).not.toContain("eyJ-");
  });

  it("hides each text and number of an object saved as a secret", async () => {
    const cwd = tempDir();
    const cred = { pass: "hunter-two", pins: [48151623] };
    const api = await serve(json({ cred, shown: "ok" }));
    const { code, out } = await http(cwd, "GET", api.url, "--save-secret", "c=/cred");
    expect(code).toBe(0);
    expect(out).toContain('"pass": "***"');
    expect(out).toContain('"shown": "ok"');
    expect(out).not.toMatch(/hunter-two|48151623/);
  });

  it("hides a secret as a URL and a form write it, and a header without its colon", async () => {
    const cwd = tempDir();
    const secret = "it's+a secret/x";
    const form = new URLSearchParams([["t", secret]]).toString();
    const api = await serve((_, response) => response.end(form));
    const auth = ["--header", `Authorization: ${secret}`];
    const url = new URL(`${api.url}/?t=${encodeURIComponent(secret)}&u=${secret}`);
    const { out } = await http(cwd, "GET", url.href, ...auth);
    expect(out).toContain("/?t=***&u=***\n");
    expect(out).toContain("\n  t=***\n");
    const broken = await http(cwd, "GET", api.url, "--header", "Authorization Bearer t0ken-x");
    expectOneLine(
      broken.out,
      'drive http: --header takes "<name>: <value>"; one has no colon or no name',
    );
  });

  it("sends no secret header along to another origin, but the other headers", async () => {
    const cwd = tempDir();
    const other = await serve(json({ ok: true }));
    const api = await serve((_, response) =>
      response.writeHead(307, { location: `${other.url}/next` }).end(),
    );
    const { code } = await http(
      ...[cwd, "GET", api.url, "--header", "Authorization: Bearer abc", "--header", "X-Key: k"],
      ...["--secret-header", "x-key", "--header", "X-Plain: p"],
    );
    const headers = other.seen[0]?.headers ?? {};
    expect([code, headers["x-plain"]]).toEqual([0, "p"]);
    expect(Object.keys(headers)).not.toEqual(expect.arrayContaining(["authorization"]));
    expect(headers["x-key"]).toBeUndefined();
  });

  it("keeps two sessions apart, and close forgets one", async () => {
    const cwd = tempDir();
    const api = await serve(login);
    await http(cwd, "POST", `${api.url}/login`, "--save", "id=/user/id");
    await http(cwd, "GET", api.url, "--session", "other");
    expect(api.seen[1]?.headers.cookie).toBeUndefined();
    expect((await http(cwd, "close", "--session", "other")).out).toBe(
      "closed: session other was not open\n",
    );
    expect((await http(cwd, "close", "--session", "aletha")).out).toBe("closed: session aletha\n");
    await http(cwd, "GET", api.url);
    expect(api.seen[2]?.headers.cookie).toBeUndefined();
  });

  it("refuses a session file it did not write, naming the command that removes it", async () => {
    const cwd = tempDir();
    const api = await serve(login);
    await http(cwd, "POST", `${api.url}/login`);
    expect(readFileSync(stateFile(cwd), "utf8")).toContain("cookie-value-1");
    writeFileSync(stateFile(cwd), "{}");
    const { code, out } = await http(cwd, "GET", api.url);
    expect(code).toBe(1);
    expect(out).toMatch(
      /http-session\.json is not what this version of aletha wrote; run `aletha drive http close --session aletha`\n$/,
    );
  });
});
