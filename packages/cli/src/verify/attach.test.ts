import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  actions,
  calls,
  cleanTemps,
  closeEndpoints,
  drive,
  driveAsync,
  expectOneLine,
  fakeEndpoint,
  frameHeader,
  manyFragments,
  out,
  workspace,
} from "./drive-web-harness.ts";
import type { EndpointOptions } from "./drive-web-harness.ts";

afterEach(cleanTemps);
afterEach(closeEndpoints);

const notLoopback = (value: string) =>
  `drive web: attach takes a loopback endpoint such as http://127.0.0.1:9222, got "${value}"`;
const notDevTools = (url: string, what: string) =>
  `drive web: ${url} is not a DevTools endpoint: ${what}; pass the port the app was started with (--remote-debugging-port)`;
const answers = (body: unknown) => () => ({ status: 200, body: JSON.stringify(body) });
/** More than `attach` reads of one answer, frame or message (4 MiB). */
const TOO_MUCH = "a".repeat(5 * 1024 * 1024);

describe("drive web attach", () => {
  it("refuses every endpoint but http://<loopback host>:<port>, with no connection and no Playwright call", async () => {
    const ws = workspace();
    const endpoint = await fakeEndpoint({ targets: ["page"] });
    const { port } = new URL(endpoint.url);
    const forms = [
      "http://example.com:9222",
      "http://192.168.0.2:9222",
      "http://0.0.0.0:9222",
      `https://127.0.0.1:${port}`,
      `ws://127.0.0.1:${port}`,
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      "http://127.0.0.1",
      `${endpoint.url}/`,
      `${endpoint.url}/json`,
      `${endpoint.url}?x=1`,
      `${endpoint.url}#top`,
      `http://user@127.0.0.1:${port}`,
      `http://LOCALHOST:${port}`,
      "",
    ];
    for (const form of forms) {
      const result = await driveAsync(ws, ["attach", form]);
      expect(result.code).toBe(1);
      expectOneLine(result.out, notLoopback(form));
    }
    expect(endpoint.requests).toEqual([]);
    expect(actions(ws)).toEqual([]);
  });

  it("refuses a --timeout that is not a whole number of seconds from 1 to 600", async () => {
    const ws = workspace();
    const endpoint = await fakeEndpoint({ targets: ["page"] });
    for (const value of ["0", "601", "1.5", "soon"]) {
      const result = await driveAsync(ws, ["attach", endpoint.url, "--timeout", value]);
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: --timeout takes whole seconds from 1 to 600, got "${value}"`,
      );
    }
    expect(endpoint.requests).toEqual([]);
    expect(actions(ws)).toEqual([]);
  });

  it("says at once when nothing answers at the endpoint, on 127.0.0.1 and on [::1]", async () => {
    const ws = workspace();
    const endpoint = await fakeEndpoint();
    const { port } = new URL(endpoint.url);
    await endpoint.close();
    for (const url of [endpoint.url, `http://[::1]:${port}`]) {
      const result = drive(ws, ["attach", url]);
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: nothing answers at ${url}; start the app with --remote-debugging-port=${port} first`,
      );
    }
    expect(actions(ws)).toEqual([]);
    expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
  });

  it("refuses an endpoint that answers, but not as a DevTools endpoint", async () => {
    const noSocket = (host: string) =>
      `GET /json/version names no webSocketDebuggerUrl at ws://${host}`;
    const cases: [EndpointOptions, (host: string) => string, string[]][] = [
      [
        { version: () => ({ status: 404, body: "Not Found" }) },
        () => "GET /json/version answered 404",
        ["/json/version"],
      ],
      [{ version: () => ({ status: 200, body: "<!doctype html>" }) }, noSocket, ["/json/version"]],
      [
        { version: answers({ Browser: "node.js/v24.14.1", "Protocol-Version": "1.1" }) },
        noSocket,
        ["/json/version"],
      ],
      [
        { version: answers({ webSocketDebuggerUrl: "ws://example.com/devtools/browser/x" }) },
        noSocket,
        ["/json/version"],
      ],
      [
        {
          version: (host) =>
            answers({ webSocketDebuggerUrl: `wss://${host}/devtools/browser/x` })(),
        },
        noSocket,
        ["/json/version"],
      ],
      [{ upgrade: false }, () => "its DevTools socket failed", ["/json/version", "upgrade"]],
      [
        { upgrade: "bad-accept", targets: ["page"] },
        () => "its DevTools socket failed",
        ["/json/version", "upgrade"],
      ],
      [
        { discovery: false },
        () => "it refused Target.setDiscoverTargets",
        ["/json/version", "upgrade"],
      ],
      [
        {
          version: (host) =>
            answers({ webSocketDebuggerUrl: `ws://${host}/devtools/browser/x`, pad: TOO_MUCH })(),
          targets: ["page"],
        },
        noSocket,
        ["/json/version"],
      ],
      [
        { targets: ["page"], targetUrl: TOO_MUCH },
        () => "its DevTools socket failed",
        ["/json/version", "upgrade"],
      ],
    ];
    for (const [options, what, requests] of cases) {
      const ws = workspace();
      const endpoint = await fakeEndpoint(options);
      const result = await driveAsync(ws, ["attach", endpoint.url]);
      expect(result.code).toBe(1);
      expectOneLine(result.out, notDevTools(endpoint.url, what(new URL(endpoint.url).host)));
      expect(endpoint.requests).toEqual(requests);
      expect(actions(ws)).toEqual([]);
    }
  });

  it("does not follow a redirect of /json/version: the server it points to is never asked", async () => {
    const ws = workspace();
    const elsewhere = await fakeEndpoint({ targets: ["page"] });
    const location = `${elsewhere.url}/json/version`;
    const endpoint = await fakeEndpoint({ version: () => ({ status: 302, body: "", location }) });
    const result = await driveAsync(ws, ["attach", endpoint.url]);
    expect(result.code).toBe(1);
    expectOneLine(result.out, notDevTools(endpoint.url, "GET /json/version answered 302"));
    expect(endpoint.requests).toEqual(["/json/version"]);
    expect(elsewhere.requests).toEqual([]);
    expect(actions(ws)).toEqual([]);
  });

  it("gives up when the app opened no window within --timeout", async () => {
    const ws = workspace();
    const endpoint = await fakeEndpoint({ targets: ["browser", "service_worker"] });
    const result = await driveAsync(ws, ["attach", endpoint.url, "--timeout", "1"]);
    expect(result.code).toBe(1);
    expectOneLine(result.out, `drive web: the app at ${endpoint.url} opened no window within 1 s`);
    expect(actions(ws)).toEqual([]);
    expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
  });

  it("says so when the app quits or closes its DevTools socket before it opened a window, also when a page follows the close frame", async () => {
    const ends = ["quit", "close", "close-then-page"] as const;
    for (const end of ends) {
      const ws = workspace();
      const endpoint = await fakeEndpoint();
      const running = driveAsync(ws, ["attach", endpoint.url]);
      await endpoint.discovering;
      if (end === "quit") endpoint.quit();
      if (end === "close") endpoint.sayClose();
      if (end === "close-then-page") endpoint.sayClose("page");
      const result = await running;
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: the app at ${endpoint.url} closed its DevTools connection before it opened a window; start it again`,
      );
      expect(actions(ws)).toEqual([]);
    }
  });

  it("refuses what no DevTools server sends: a message above 4 MiB in fragments below it, a frame that announces more before its bytes come, a message in thousands of fragments", async () => {
    const floods = [() => manyFragments(5000), () => frameHeader(5 * 1024 * 1024), () => undefined];
    for (const flood of floods) {
      const ws = workspace();
      const endpoint = await fakeEndpoint();
      const running = driveAsync(ws, ["attach", endpoint.url, "--timeout", "5"]);
      await endpoint.discovering;
      const bytes = flood();
      if (bytes === undefined) endpoint.createTarget("page", TOO_MUCH);
      else endpoint.send(bytes);
      const result = await running;
      expect(result.code).toBe(1);
      expectOneLine(result.out, notDevTools(endpoint.url, "its DevTools socket failed"));
      expect(actions(ws)).toEqual([]);
    }
  });

  it("reads a target event that arrives in the same chunk as the answer to the upgrade", async () => {
    const ws = workspace();
    const endpoint = await fakeEndpoint({ early: ["page"] });
    const result = await driveAsync(ws, ["attach", endpoint.url, "--timeout", "2"]);
    expect(result).toEqual({ code: 0, out: `attached: ${endpoint.url} (session aletha)\n` });
    expect(actions(ws)).toEqual(["close", "attach", "run-code"]);
  });

  it("waits for a window that opens after the wait began, then hands Playwright the socket it checked, an output-only config and the code that keeps the page rendering", async () => {
    const ws = workspace();
    const endpoint = await fakeEndpoint();
    const running = driveAsync(ws, ["attach", endpoint.url, "--session", "s1"]);
    await endpoint.discovering;
    expect(actions(ws)).toEqual([]);
    endpoint.createTarget("service_worker");
    endpoint.createTarget("page");
    expect(await running).toEqual({ code: 0, out: `attached: ${endpoint.url} (session s1)\n` });
    expect(endpoint.requests).toEqual(["/json/version", "upgrade"]);
    expect(actions(ws)).toEqual(["close", "attach", "run-code"]);
    const [, attach, keep] = calls(ws);
    const configFile = join(out(ws, "s1"), "cli.config.json");
    expect(attach?.args).toEqual([
      "cli",
      "-s=s1",
      "attach",
      `--cdp=ws://${new URL(endpoint.url).host}/devtools/browser/fake`,
      `--config=${configFile}`,
      "--idle-timeout=900000",
      "--raw",
    ]);
    expect(attach?.config).toEqual({ outputDir: out(ws, "s1"), outputMode: "stdout" });
    expect(keep?.args.slice(0, 3)).toEqual(["cli", "-s=s1", "run-code"]);
    const code = keep?.args[3] ?? "";
    expect(code).toContain("page.context().newCDPSession(page)");
    expect(code).toContain("'Emulation.setFocusEmulationEnabled', { enabled: true }");
    expect(code).toContain(
      "session.send('Page.startScreencast', { format: 'jpeg', maxWidth: 1, maxHeight: 1 })",
    );
    expect(code).toContain("page.waitForLoadState('load')");
    expect(code).not.toContain("detach(");
  });

  it("attaches at once to an app whose window is open, by the name localhost too, closing a stale session first", async () => {
    const ws = workspace();
    const targetUrl = `data:text/plain,${"a".repeat(70_000)}`;
    const endpoint = await fakeEndpoint({ targets: ["browser", "page"], targetUrl });
    const { port } = new URL(endpoint.url);
    const url = `http://localhost:${port}`;
    const replies = { close: { out: "Browser 'aletha' closed\n", code: 0 } };
    expect(await driveAsync(ws, ["attach", url], { replies })).toEqual({
      code: 0,
      out: `drive web: closed stale session "aletha" before opening\nattached: ${url} (session aletha)\n`,
    });
    expect(actions(ws)).toEqual(["close", "attach", "run-code"]);
    expect(calls(ws)[1]?.args).toContain(`--cdp=ws://localhost:${port}/devtools/browser/fake`);
  });

  it("closes the session again and leaves no config and no directory when Playwright's attach or its run-code fails", async () => {
    const refused = "### Error\nError: Protocol error (Target.createTarget): Not supported\n";
    const cases: [string, string, string[]][] = [
      ["attach", `### Session \`aletha\` created.\n\n${refused}`, ["close", "attach", "close"]],
      ["run-code", refused, ["close", "attach", "run-code", "close"]],
    ];
    for (const [action, text, expected] of cases) {
      const ws = workspace();
      const endpoint = await fakeEndpoint({ targets: ["page"] });
      const replies = { [action]: { out: text, code: 1 } };
      const result = await driveAsync(ws, ["attach", endpoint.url], { replies });
      expect(result.code).toBe(1);
      expectOneLine(result.out, "drive web: Protocol error (Target.createTarget): Not supported");
      expect(actions(ws)).toEqual(expected);
      expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
    }
  });

  it("an action on a session that is not open names open and attach", () => {
    const ws = workspace();
    const gone =
      "The browser 's1' is not open, please run open first\n\n  playwright-cli -s=s1 open [params]\n";
    const result = drive(ws, ["click", "#greet", "--session", "s1"], {
      replies: { click: { out: gone, code: 1 } },
    });
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: session "s1" is not open; run `aletha drive web open <url> --session s1` or `aletha drive web attach <endpoint> --session s1`',
    );
  });
});
