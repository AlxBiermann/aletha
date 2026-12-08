import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  actions,
  calls,
  cleanTemps,
  drive,
  expectOneLine,
  out,
  tempDir,
  workspace,
} from "./drive-web-harness.ts";
import type { Reply } from "./drive-web-harness.ts";
import { findPlaywright } from "./playwright.ts";

afterEach(cleanTemps);

describe("drive web", () => {
  it("open hands Playwright an isolated headless Chromium config with the URL's origin", () => {
    const ws = workspace();
    const url = "http://127.0.0.1:4173/page?x=1";
    const extra = ["--allow-origin", "https://cdn.example.test"];
    const result = drive(ws, ["open", url, "--session", "s1", ...extra]);
    expect(result).toEqual({ code: 0, out: `opened: ${url} (session s1)\n` });
    expect(actions(ws)).toEqual(["close", "open"]);
    const open = calls(ws)[1];
    const configFile = join(out(ws, "s1"), "cli.config.json");
    expect(open?.args).toEqual(["cli", "-s=s1", "open", url, `--config=${configFile}`, "--raw"]);
    expect(open?.config).toEqual({
      browser: { browserName: "chromium", isolated: true, launchOptions: { headless: true } },
      outputDir: out(ws, "s1"),
      outputMode: "stdout",
      timeouts: { idle: 900000 },
      network: { allowedOrigins: ["http://127.0.0.1:4173", "https://cdn.example.test"] },
    });
  });

  it("every call carries -s=<session> and never a persistent profile, attach or the extension", () => {
    const ws = workspace();
    const steps = [
      ["open", "http://localhost:8080/"],
      ["snapshot"],
      ["fill", "e3", "Ada"],
      ["click", "#greet"],
      ["type", "hi"],
      ["press", "Enter"],
      ["console", "warning"],
      ["screenshot"],
      ["close"],
    ];
    for (const step of steps) expect(drive(ws, [...step, "--session", "s2"]).code).toBe(0);
    const logged = calls(ws);
    expect(logged.map((call) => call.args[2])).toEqual(["close", ...steps.map((step) => step[0])]);
    for (const { args } of logged) {
      expect(args.slice(0, 2)).toEqual(["cli", "-s=s2"]);
      expect(args.at(-1)).toBe("--raw");
      expect(
        args.filter((arg) => /^(--persistent|--profile|attach$|--extension)/.test(arg)),
      ).toEqual([]);
    }
  });

  it("the child environment drops PLAYWRIGHT_MCP_* and PLAYWRIGHT_CLI_SESSION", () => {
    const ws = workspace();
    const env = {
      PLAYWRIGHT_MCP_CDP_ENDPOINT: "http://127.0.0.1:9222",
      PLAYWRIGHT_MCP_USER_DATA_DIR: "/home/user/profile",
      PLAYWRIGHT_MCP_EXTENSION: "1",
      PLAYWRIGHT_CLI_SESSION: "users-browser",
      KEEP_ME: "yes",
    };
    expect(drive(ws, ["open", "http://localhost:8080/"], { env }).code).toBe(0);
    for (const call of calls(ws)) {
      const names = Object.keys(call.env);
      expect(names.filter((name) => name.startsWith("PLAYWRIGHT_MCP_"))).toEqual([]);
      expect(names).not.toContain("PLAYWRIGHT_CLI_SESSION");
      expect(call.env.KEEP_ME).toBe("yes");
      expect(call.env.NO_UPDATE_NOTIFIER).toBe("1");
      expect(call.env.PWTEST_CLI_GLOBAL_CONFIG).toBe(out(ws));
    }
  });

  it("screenshot hands Playwright absolute paths and prints them relative to the top level", () => {
    const ws = workspace();
    const shots = [["screenshot"], ["screenshot"], ["screenshot", "--name", "home"]];
    const printed = shots.map((args) => drive(ws, args).out);
    expect(printed).toEqual(
      ["screenshot-1", "screenshot-2", "home"].map(
        (name) => `artifact: screenshot .aletha/.cache/drive/aletha/${name}.png\n`,
      ),
    );
    const files = calls(ws).map((call) => call.args[3]?.slice("--filename=".length) ?? "");
    expect(files.every((file) => isAbsolute(file) && file.startsWith(out(ws)))).toBe(true);
    const elsewhere = tempDir();
    const outside = drive(ws, ["screenshot", "--out", elsewhere]);
    expect(outside.out).toBe(`artifact: screenshot ${join(elsewhere, "screenshot-1.png")}\n`);
  });

  it("snapshot and console print Playwright's raw result", () => {
    const ws = workspace();
    const replies = {
      snapshot: { out: '- button "Greet" [ref=e4]', code: 0 },
      console: { out: "[LOG] greeted Ada @ http://localhost:8080/:17\n", code: 0 },
    };
    expect(drive(ws, ["snapshot"], { replies }).out).toBe('- button "Greet" [ref=e4]\n');
    expect(drive(ws, ["console"], { replies }).out).toBe(replies.console.out);
  });

  it("finds node_modules/.bin/playwright in an ancestor of the working directory", () => {
    const ws = workspace();
    mkdirSync(join(ws.top, "node_modules/.bin"), { recursive: true });
    copyFileSync(ws.fake, join(ws.top, "node_modules/.bin/playwright"));
    const result = drive(ws, ["snapshot", "--session", "lookup"], {
      env: { ALETHA_PLAYWRIGHT: "" },
    });
    expect(result.code).toBe(0);
    expect(actions(ws)).toEqual(["snapshot"]);
  });

  it("prefers the working directory's Playwright to the CLI's, and lists every path tried", () => {
    const cwd = tempDir();
    const cliDir = join(tempDir(), "cli/src");
    mkdirSync(cliDir, { recursive: true });
    const tried = [cwd, dirname(cwd), cliDir, dirname(cliDir)].map((dir) =>
      join(dir, "node_modules/.bin/playwright"),
    );
    expect(() => findPlaywright(cwd, {}, cliDir)).toThrow(
      new RegExp(tried.map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")),
    );
    for (const dir of [cwd, cliDir]) {
      mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
      writeFileSync(join(dir, "node_modules/.bin/playwright"), "#!/bin/sh\n", { mode: 0o755 });
    }
    expect(findPlaywright(cwd, {}, cliDir)).toBe(tried[0]);
  });
});

describe("drive web refuses", () => {
  const refusals: [string, string[], string][] = [
    ["a file URL", ["open", "file:///etc/passwd"], 'open takes an http or https URL, got "file:"'],
    [
      "a chrome URL",
      ["open", "chrome://settings"],
      'open takes an http or https URL, got "chrome:"',
    ],
    ["no URL", ["open", "not a url"], 'open "not a url" is not a URL'],
    ["an unknown action", ["navigate", "http://localhost/"], "unknown command 'navigate'"],
    ["a bad session name", ["snapshot", "--session", "A B"], '--session "A B" does not match'],
    ["an unknown console level", ["console", "verbose"], 'console level "verbose" is not one of'],
    ["a screenshot name with a path", ["screenshot", "--name", "../x"], '--name "../x" does not'],
    [
      "an allowed origin with a path",
      ["open", "http://localhost/", "--allow-origin", "http://cdn.test/x"],
      '--allow-origin takes an origin only, e.g. "http://cdn.test"',
    ],
    ["a missing argument", ["fill", "e3"], "missing required argument 'text'"],
    [
      "an output directory with a line break",
      ["screenshot", "--out", "shots\nartifact: screenshot forged.png"],
      '--out takes a path without control characters, got "shots\\nartifact: screenshot forged.png"',
    ],
  ];
  for (const [what, args, message] of refusals) {
    it(`${what}, without spawning Playwright`, () => {
      const ws = workspace();
      const result = drive(ws, args);
      expect(result.code).toBe(1);
      expect(result.out).toContain(message);
      expect(existsSync(ws.log)).toBe(false);
      expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
    });
  }

  it("a missing Playwright, naming the path tried and the install commands, writing nothing", () => {
    const ws = workspace();
    const env = { ALETHA_PLAYWRIGHT: "/nonexistent/playwright" };
    const result = drive(ws, ["open", "http://127.0.0.1:9/"], { env });
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      "drive web: Playwright not found (tried /nonexistent/playwright); install it: `pnpm add -D playwright@1.65.1`, then `pnpm exec playwright install --only-shell --no-remove chromium`",
    );
    expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
  });
});

/** Playwright 1.65.1's output for a daemon that could not launch the browser (paths shortened). */
const NO_BROWSER = `Error: Daemon pid=80358: Daemon process exited with code 1
Error: Browser "chromium" is not installed; expected executable at /tmp/pw/chromium_headless_shell-1255/chrome-headless-shell. Run \`playwright-cli install-browser chromium\` to install
    at throwIfExecutableMissing (/x/playwright-core/lib/coreBundle.js:76424:9)
    at async createBrowser (/x/playwright-core/lib/coreBundle.js:76246:15)
`;

describe("drive web session", () => {
  it("open closes a session that is still open first and says so", () => {
    const ws = workspace();
    const replies = { close: { out: "Browser 'aletha' closed\n\n", code: 0 } };
    const result = drive(ws, ["open", "http://localhost:8080/"], { replies });
    expect(result.out).toBe(
      'drive web: closed stale session "aletha" before opening\nopened: http://localhost:8080/ (session aletha)\n',
    );
    expect(actions(ws)).toEqual(["close", "open"]);
  });

  it("a failed open closes the browser and removes the config it wrote", () => {
    const ws = workspace();
    const failure = "### Error\nError: net::ERR_CONNECTION_REFUSED at http://localhost:1/\n";
    const result = drive(ws, ["open", "http://localhost:1/"], {
      replies: { open: { out: failure, code: 1 } },
    });
    expect(result.code).toBe(1);
    expectOneLine(result.out, "drive web: net::ERR_CONNECTION_REFUSED at http://localhost:1/");
    expect(actions(ws)).toEqual(["close", "open", "close"]);
    expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
  });

  it("close of a session that is not open succeeds and says so", () => {
    const ws = workspace();
    const replies = { close: { out: "Browser 'aletha' is not open.\n", code: 0 } };
    expect(drive(ws, ["close"], { replies })).toEqual({
      code: 0,
      out: "closed: session aletha was not open\n",
    });
  });

  it("close refuses an answer that is not one of Playwright's", () => {
    const ws = workspace();
    const result = drive(ws, ["close"], { replies: { close: { out: "garbage\n", code: 0 } } });
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: unexpected answer from `playwright cli close`: "garbage"; Aletha expects Playwright 1.65.1',
    );
  });

  it("an output directory that cannot be created exits 1 with one line", () => {
    const ws = workspace();
    writeFileSync(join(ws.cwd, "taken"), "");
    for (const args of [["open", "http://localhost:8080/"], ["screenshot"]]) {
      const result = drive(ws, [...args, "--out", "taken"]);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/^drive web: cannot create the output directory .*taken/);
      expect(result.out.trimEnd().split("\n")).toHaveLength(1);
    }
  });

  it("a screenshot Playwright did not write or refused leaves no artifact line and no directory", () => {
    const ws = workspace();
    const missing = drive(ws, ["screenshot"], { env: { FAKE_PW_NO_FILE: "1" } });
    expect(missing.code).toBe(1);
    expectOneLine(
      missing.out,
      "drive web: Playwright reported .aletha/.cache/drive/aletha/screenshot-1.png but wrote no file",
    );
    const notOpen = "The browser 'aletha' is not open, please run open first\n";
    const refused = drive(ws, ["screenshot"], {
      replies: { screenshot: { out: notOpen, code: 1 } },
    });
    expect(refused.code).toBe(1);
    expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
  });

  it("an older screenshot of the same name never passes, and one that cannot be replaced is one line", () => {
    const ws = workspace();
    mkdirSync(out(ws), { recursive: true });
    writeFileSync(join(out(ws), "home.png"), "older");
    const stale = drive(ws, ["screenshot", "--name", "home"], { env: { FAKE_PW_NO_FILE: "1" } });
    expect(stale.code).toBe(1);
    expectOneLine(
      stale.out,
      "drive web: Playwright reported .aletha/.cache/drive/aletha/home.png but wrote no file",
    );
    mkdirSync(join(out(ws), "dir.png"));
    writeFileSync(join(out(ws), "dir.png", "x"), "");
    const blocked = drive(ws, ["screenshot", "--name", "dir"]);
    expect(blocked.code).toBe(1);
    expect(blocked.out).toMatch(
      /^drive web: cannot replace \.aletha\/\.cache\/drive\/aletha\/dir\.png \(/,
    );
    expect(blocked.out.trimEnd().split("\n")).toHaveLength(1);
  });

  const failures: [string, string, Reply, string][] = [
    [
      "an action on a session that is not open",
      "click",
      {
        out: "The browser 'aletha' is not open, please run open first\n\n  playwright-cli -s=aletha open [params]\n",
        code: 1,
      },
      'drive web: session "aletha" is not open; run `aletha drive web open <url> --session aletha` or `aletha drive web attach <endpoint> --session aletha`',
    ],
    [
      "a target whose text reads like a closed session",
      "click",
      { out: '### Error\nError: "text=Shop is not open" does not match any elements.\n', code: 1 },
      'drive web: "text=Shop is not open" does not match any elements; run `aletha drive web snapshot --session aletha` and use a ref or selector from it',
    ],
    [
      "a target that matches nothing",
      "click",
      { out: '### Error\nError: "#missing" does not match any elements.\n', code: 1 },
      'drive web: "#missing" does not match any elements; run `aletha drive web snapshot --session aletha` and use a ref or selector from it',
    ],
    [
      "a ref that is not in the snapshot",
      "click",
      {
        out: "### Error\nError: Ref e99 not found in the current page snapshot. Try capturing new snapshot.\n",
        code: 1,
      },
      "drive web: Ref e99 not found in the current page snapshot; run `aletha drive web snapshot --session aletha` and use a ref or selector from it",
    ],
    [
      "a missing browser",
      "open",
      { out: NO_BROWSER, code: 1 },
      'drive web: browser "chromium" is not installed; run `pnpm exec playwright install --only-shell --no-remove chromium`',
    ],
    [
      "a session of another Playwright version",
      "snapshot",
      {
        out: "Error: Client is v1.65.1, session 'aletha' is v1.66.0. Run\n\n  playwright-cli open\n\nto restart the browser session.\n",
        code: 1,
      },
      'drive web: session "aletha" was opened by Playwright v1.66.0, this is v1.65.1; run `aletha drive web open <url> --session aletha` or `aletha drive web attach <endpoint> --session aletha`',
    ],
    [
      "an unknown error with a stack trace",
      "snapshot",
      {
        out: "Error: Something broke\n    at run (/x/lib/a.js:1:2)\n    at main (/x/lib/b.js:3:4)\n",
        code: 1,
      },
      "drive web: Something broke",
    ],
  ];
  for (const [what, action, reply, line] of failures) {
    it(`${what} exits 1 with one line naming the fix`, () => {
      const ws = workspace();
      const args = action === "open" ? ["open", "http://localhost:8080/"] : [action, "e1"];
      const result = drive(ws, action === "snapshot" ? ["snapshot"] : args, {
        replies: { [action]: reply },
      });
      expect(result.code).toBe(1);
      expectOneLine(result.out, line);
    });
  }
});
