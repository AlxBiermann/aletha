import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadPolicy } from "../lib/policy.mjs";
import { ROOT } from "../lib/sh.mjs";
import {
  BIN_DIR,
  agentConfigDir,
  appHelper,
  checkOrigin,
  main,
  realGh,
  sessionEnv,
} from "./agent-session.mjs";
import {
  TIER_LINE,
  checkReport,
  observeOwner,
  observeSession,
  ownerVerdict,
} from "./session-check.mjs";

const CLI = fileURLToPath(new URL("./agent-session.mjs", import.meta.url));
const WRAPPER = join(ROOT, BIN_DIR, "gh");
const REPO = loadPolicy(ROOT).board.repo;
const NO_CONFIG = "/nonexistent/agent-app.json";
// Not token-shaped on purpose: gate:secrets scans this file too.
const OWNER_SECRET = "owner-secret-value";
const APP_SECRET = "stub-installation-value";
const NODE = process.execPath;
const IDENTITY = { login: "trellis-test[bot]", id: 4242 };
const BOT_EMAIL = "4242+trellis-test[bot]@users.noreply.github.com";

let scratch;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "trellis-agent-session-"));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function dir(...parts) {
  const path = join(scratch, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
}

function writeExec(file, text) {
  writeFileSync(file, text);
  chmodSync(file, 0o755);
  return file;
}

/** A stand-in for the real gh that records each run in `<dir>/ran` and answers a few calls. */
function stubGh(name) {
  const bin = dir(name);
  writeExec(
    join(bin, "gh"),
    `#!/bin/sh
echo "$*" >> "${bin}/ran"
if [ "$1 $2" = "auth status" ]; then
  if [ -f "\${GH_CONFIG_DIR:-$HOME/.config/gh}/hosts.yml" ]; then
    echo "github.com"
    echo "  ✓ Logged in to github.com account owner (keyring)"
    echo "  - Token: ${OWNER_SECRET}"
    exit 0
  fi
  echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2
  exit 1
fi
case "$2" in
  users/*) echo 4242 ;;
  user) echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1 ;;
  installation/repositories) echo "${REPO}" ;;
esac
`,
  );
  return bin;
}

function git(args, opts) {
  return spawnSync("git", args, { encoding: "utf8", ...opts });
}

/** A checkout stand-in: a git repo with `origin` at `url` and this repo's policy. */
function checkout(name, url) {
  const root = dir(name);
  git(["init", "-q", root]);
  git(["remote", "add", "origin", url], { cwd: root });
  mkdirSync(join(root, ".trellis"), { recursive: true });
  copyFileSync(join(ROOT, ".trellis", "policy.json"), join(root, ".trellis", "policy.json"));
  return root;
}

function collector() {
  const chunks = [];
  return { write: (text) => chunks.push(text), text: () => chunks.join("") };
}

describe("sessionEnv", () => {
  const root = "/work/trellis";
  const bin = join(root, BIN_DIR);
  const origin = "https://github.com/o/r.git";
  const env = sessionEnv({
    env: {
      PATH: `/usr/bin${delimiter}${bin}${delimiter}${delimiter}/bin`,
      HOME: "/home/a",
      TERM: "xterm",
      GH_PAGER: "cat",
      GH_TOKEN: OWNER_SECRET,
      GITHUB_TOKEN: OWNER_SECRET,
      GH_ENTERPRISE_TOKEN: OWNER_SECRET,
      GITHUB_ENTERPRISE_TOKEN: OWNER_SECRET,
      GITHUB_PERSONAL_ACCESS_TOKEN: OWNER_SECRET,
      GIT_CONFIG_PARAMETERS: "'credential.helper'='store'",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.editor",
      GIT_CONFIG_VALUE_0: "vi",
    },
    root,
    home: "/home/a",
    identity: IDENTITY,
    gh: "/opt/homebrew/bin/gh",
    config: "/home/a/.config/trellis/agent-app.json",
    originUrls: [origin],
    node: "/usr/local/bin/node",
  });
  const helper =
    "!'/usr/local/bin/node' '/work/trellis/tools/identity/app-token.mjs' git-credential";

  it("puts the wrapper directory first on PATH, once, without empty entries", () => {
    expect(env.PATH.split(delimiter)).toEqual([bin, "/usr/bin", "/bin"]);
  });

  it("removes every token variable, GIT_CONFIG_PARAMETERS and SSH_AUTH_SOCK", () => {
    expect(Object.keys(env).filter((name) => /TOKEN|PARAMETERS|SSH_AUTH_SOCK/.test(name))).toEqual(
      [],
    );
    expect(Object.values(env)).not.toContain(OWNER_SECRET);
  });

  it("sets exactly these variables, variable by variable", () => {
    expect(env).toEqual({
      PATH: env.PATH,
      HOME: "/home/a",
      TERM: "xterm",
      GH_PAGER: "cat",
      TRELLIS_REAL_GH: "/opt/homebrew/bin/gh",
      GH_CONFIG_DIR: "/home/a/.config/trellis/gh-agent",
      TRELLIS_APP_CONFIG: "/home/a/.config/trellis/agent-app.json",
      TRELLIS_AGENT_SESSION: "convention",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      GIT_AUTHOR_NAME: "trellis-test[bot]",
      GIT_AUTHOR_EMAIL: BOT_EMAIL,
      GIT_COMMITTER_NAME: "trellis-test[bot]",
      GIT_COMMITTER_EMAIL: BOT_EMAIL,
      GIT_CONFIG_COUNT: "6",
      GIT_CONFIG_KEY_0: "core.editor",
      GIT_CONFIG_VALUE_0: "vi",
      GIT_CONFIG_KEY_1: "credential.helper",
      GIT_CONFIG_VALUE_1: "",
      GIT_CONFIG_KEY_2: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_2: "",
      GIT_CONFIG_KEY_3: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_3: "",
      GIT_CONFIG_KEY_4: `http.${origin}.extraheader`,
      GIT_CONFIG_VALUE_4: "",
      GIT_CONFIG_KEY_5: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_5: helper,
    });
  });

  it("quotes the helper's paths for the shell git runs it with", () => {
    expect(appHelper({ root: "/it's here", node: "/n" })).toBe(
      `!'/n' '/it'\\''s here/tools/identity/app-token.mjs' git-credential`,
    );
  });
});

describe("realGh", () => {
  it("takes the first gh outside the wrapper directory, also behind a symlink or another checkout", () => {
    const bin = dir("real", "checkout", BIN_DIR);
    writeExec(join(bin, "gh"), "#!/bin/sh\n");
    const linked = join(scratch, "real", "linked-bin");
    symlinkSync(bin, linked);
    const other = dir("real", "other", BIN_DIR);
    writeExec(join(other, "gh"), "#!/bin/sh\n");
    const notExec = dir("real", "plain");
    writeFileSync(join(notExec, "gh"), "");
    const real = stubGh("real/usr-bin");
    const path = [linked, bin, other, notExec, "relative", real].join(delimiter);
    expect(realGh(path, bin)).toBe(join(real, "gh"));
  });

  it("refuses when only the wrapper is on PATH", () => {
    const bin = dir("only", BIN_DIR);
    writeExec(join(bin, "gh"), "#!/bin/sh\n");
    expect(() => realGh(`${bin}${delimiter}/nonexistent`, bin)).toThrow(/no gh on PATH outside/);
  });
});

describe("checkOrigin", () => {
  it("accepts https://github.com/ URLs", () => {
    expect(() =>
      checkOrigin(["https://github.com/o/r.git", "https://github.com/o/r"]),
    ).not.toThrow();
  });

  it.each([
    "git@github.com:o/r.git",
    "ssh://git@github.com/o/r.git",
    "https://example.com/o/r.git",
  ])("refuses %s, naming git remote set-url", (url) => {
    expect(() => checkOrigin(["https://github.com/o/r.git", url])).toThrow(
      /git remote set-url origin/,
    );
  });

  it("refuses an origin without URLs", () => {
    expect(() => checkOrigin([])).toThrow(/add an origin remote/);
  });
});

describe("git in the session", () => {
  it("calls none of the owner's credential helpers, only the App's", () => {
    const home = dir("git-home");
    const marker = join(home, "owner-helper-called");
    const owner = `!f() { echo called >> '${marker}'; }; f`;
    writeFileSync(
      join(home, ".gitconfig"),
      `[credential]\n\thelper = "${owner}"\n[credential "https://github.com"]\n\thelper = "${owner}"\n`,
    );
    const ownerEnv = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
    const input = "protocol=https\nhost=github.com\n\n";
    const fill = (env) => git(["credential", "fill"], { cwd: home, env, input });
    fill({ ...ownerEnv, GIT_TERMINAL_PROMPT: "0" });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    const env = sessionEnv({
      env: ownerEnv,
      root: ROOT,
      home,
      identity: IDENTITY,
      gh: "/nonexistent/gh",
      config: NO_CONFIG,
      originUrls: [],
      node: NODE,
    });
    const result = fill(env);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`no App config at ${NO_CONFIG}`);
    expect(existsSync(marker)).toBe(false);
    const shown = git(["config", "--get-urlmatch", "credential.helper", "https://github.com/"], {
      cwd: home,
      env,
    });
    expect(shown.stdout.trim()).toBe(appHelper({ root: ROOT, node: NODE }));
  });
});

describe("gh wrapper", () => {
  function wrapper(args, extra = {}) {
    const real = stubGh(`wrapper-${args.join("-").replace(/\W/g, "_")}`);
    const env = {
      PATH: process.env.PATH,
      HOME: dir("wrapper-home"),
      TRELLIS_REAL_GH: join(real, "gh"),
      ...extra,
    };
    const result = spawnSync(WRAPPER, args, { encoding: "utf8", env });
    return { ...result, ran: existsSync(join(real, "ran")) };
  }

  it.each(["login", "logout", "switch", "setup-git", "token", "refresh", "git-credential"])(
    "refuses gh auth %s before anything runs",
    (sub) => {
      const result = wrapper(["auth", sub]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`refuses gh auth ${sub}`);
      expect(result.ran).toBe(false);
    },
  );

  it.each([["-t"], ["--show-token"], ["-at"], ["-h", "github.com", "--show-token=true"]])(
    "refuses gh auth status %s",
    (...flags) => {
      const result = wrapper(["auth", "status", ...flags]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("it prints the session's token");
      expect(result.ran).toBe(false);
    },
  );

  it("never runs the real gh without an App config, gh auth status included", () => {
    for (const args of [
      ["api", "user"],
      ["auth", "status"],
      ["auth", "-h", "github.com", "status"],
    ]) {
      const result = wrapper(args, { TRELLIS_APP_CONFIG: NO_CONFIG });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`no App config at ${NO_CONFIG}`);
      expect(result.ran).toBe(false);
    }
  });

  it("refuses without TRELLIS_REAL_GH, or when it names the wrapper", () => {
    const unset = wrapper(["api", "user"], { TRELLIS_REAL_GH: "" });
    expect(unset.status).toBe(1);
    expect(unset.stderr).toContain("TRELLIS_REAL_GH is not an executable file");
    const self = wrapper(["api", "user"], { TRELLIS_REAL_GH: WRAPPER });
    expect(self.status).toBe(1);
    expect(self.stderr).toContain("names this wrapper");
  });
});

/** `main` against a checkout stand-in, a stub gh and a token source that never mints. */
async function launchWith({
  name,
  origin = "https://github.com/o/r.git",
  argv,
  extraEnv = {},
  io = {},
}) {
  const root = checkout(`${name}-root`, origin);
  const home = dir(`${name}-home`);
  const real = stubGh(`${name}-gh`);
  let minted = 0;
  let launched = null;
  const stdout = collector();
  const stderr = collector();
  const code = await main(argv, {
    env: {
      PATH: `${real}${delimiter}${process.env.PATH}`,
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      ...extraEnv,
    },
    stdout,
    stderr,
    root,
    tokenSource: () => async () => {
      minted++;
      return { token: APP_SECRET, slug: "trellis-test", appId: 7 };
    },
    launch: (command, env) => {
      launched = { command, env };
      return 0;
    },
    ...io,
  });
  return {
    code,
    root,
    home,
    real,
    minted: () => minted,
    launched,
    out: stdout.text(),
    err: stderr.text(),
  };
}

describe("main", () => {
  it("fails closed without an App config", () => {
    const result = spawnSync(NODE, [CLI, "--check"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir("cli-home"), TRELLIS_APP_CONFIG: NO_CONFIG },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`no App config at ${NO_CONFIG}`);
  });

  it.each([[[]], [["--bogus", "--", "true"]], [["omp"]]])("refuses usage %j", async (argv) => {
    const stderr = collector();
    expect(await main(argv, { env: {}, stdout: collector(), stderr })).toBe(2);
    expect(stderr.text()).toContain("usage: node tools/identity/agent-session.mjs");
  });

  it("starts the command in the session environment, with no token in it", async () => {
    const run = await launchWith({
      name: "launch",
      argv: ["--", "omp", "--resume"],
      extraEnv: { GH_TOKEN: OWNER_SECRET },
    });
    expect(run.code).toBe(0);
    expect(run.minted()).toBe(1);
    expect(run.launched.command).toEqual(["omp", "--resume"]);
    const { env } = run.launched;
    expect(Object.values(env).join("\n")).not.toMatch(new RegExp(`${APP_SECRET}|${OWNER_SECRET}`));
    expect(env.GIT_AUTHOR_EMAIL).toBe(BOT_EMAIL);
    expect(env.TRELLIS_REAL_GH).toBe(join(run.real, "gh"));
    expect(env.PATH.split(delimiter)[0]).toBe(join(run.root, BIN_DIR));
    expect(statSync(agentConfigDir(run.home)).mode & 0o777).toBe(0o700);
    expect(run.err).toContain(TIER_LINE);
    expect(run.err).toContain("agent session: gh and git act as trellis-test[bot] (GitHub App 7)");
  });

  it("refuses an SSH origin before it mints", async () => {
    const run = await launchWith({
      name: "ssh",
      origin: "git@github.com:o/r.git",
      argv: ["--", "omp"],
    });
    expect(run.code).toBe(1);
    expect(run.err).toContain("git remote set-url origin https://github.com/");
    expect(run.minted()).toBe(0);
    expect(run.launched).toBe(null);
  });

  it("refuses a session config dir that holds a stored login", async () => {
    const home = dir("stored-home");
    mkdirSync(agentConfigDir(home), { recursive: true });
    writeFileSync(join(agentConfigDir(home), "hosts.yml"), "github.com:\n");
    const run = await launchWith({ name: "stored", argv: ["--", "omp"], extraEnv: { HOME: home } });
    expect(run.code).toBe(1);
    expect(run.err).toContain("holds a stored gh login (hosts.yml)");
    expect(run.launched).toBe(null);
  });

  it("passes the harness's exit code through", async () => {
    const run = await launchWith({
      name: "exit",
      argv: ["--", NODE, "-e", "process.exit(3)"],
      io: { launch: undefined },
    });
    expect(run.code).toBe(3);
  });
});

/** The observations of a session whose gh holds an installation token for exactly `REPO`. */
function appSession(helper, overrides = {}) {
  return {
    user: { code: 1, stdout: "", out: "gh: Resource not accessible by integration (HTTP 403)" },
    repos: { code: 0, stdout: `${REPO}\n`, out: `${REPO}\n` },
    helper,
    lsRemote: { code: 0, stdout: "", out: "" },
    ...overrides,
  };
}

describe("--check: owner credential", () => {
  it("owner credential reachable: names a stored gh login, git helper and header, ssh agent, token variable", () => {
    const home = dir("reach-home");
    dir("reach-home", ".config", "gh");
    writeFileSync(join(home, ".config", "gh", "hosts.yml"), "github.com:\n");
    writeFileSync(
      join(home, ".gitconfig"),
      `[credential]\n\thelper = store\n[http "https://github.com/"]\n\textraheader = X: ${OWNER_SECRET}\n`,
    );
    const socket = join(home, "agent.sock");
    writeFileSync(socket, "");
    const real = stubGh("reach-gh");
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      SSH_AUTH_SOCK: socket,
      GH_TOKEN: OWNER_SECRET,
      GH_CONFIG_DIR: agentConfigDir(home),
    };
    const owner = observeOwner({
      env,
      gh: join(real, "gh"),
      agentDir: agentConfigDir(home),
      root: home,
    });
    const { lines, reachable } = ownerVerdict(owner);
    const text = lines.join("\n");
    expect(text).toContain("stored gh login outside the session: yes (owner, keyring;");
    expect(text).toContain(
      "git credential helper for https://github.com/ outside the session: yes (global config",
    );
    expect(text).toContain(
      "git extra header for https://github.com/ outside the session: yes (global config",
    );
    expect(text).toContain("ssh agent socket: yes");
    expect(text).toContain(
      "token variables in the launcher's environment: GH_TOKEN (removed inside)",
    );
    expect(text).not.toContain(OWNER_SECRET);
    expect(reachable).toBe(true);
  });

  it("owner credential unreachable: a home without any says no", () => {
    const home = dir("empty-home");
    const real = stubGh("empty-gh");
    const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
    const owner = observeOwner({
      env,
      gh: join(real, "gh"),
      agentDir: agentConfigDir(home),
      root: home,
    });
    const { lines, reachable } = ownerVerdict(owner);
    expect(lines.filter((line) => line.includes(": yes"))).toEqual([]);
    expect(lines.at(-1)).toBe(
      "owner credential: token variables in the launcher's environment: none",
    );
    expect(reachable).toBe(false);
  });

  it("owner credential: --check end to end reports ok, the tier and the verdict, and no secret", async () => {
    let observedEnv = null;
    const run = await launchWith({
      name: "check",
      argv: ["--check"],
      extraEnv: { GH_TOKEN: OWNER_SECRET },
      io: {
        observeSession: ({ env }) => {
          observedEnv = env;
          return appSession(env.GIT_CONFIG_VALUE_4);
        },
      },
    });
    expect(run.code).toBe(0);
    expect(run.launched).toBe(null);
    expect(observedEnv.TRELLIS_AGENT_SESSION).toBe("convention");
    expect(run.out.split("\n")[0]).toBe(TIER_LINE);
    expect(run.out).toContain(
      "owner credential: token variables in the launcher's environment: GH_TOKEN",
    );
    expect(run.out.trim().split("\n").at(-1)).toBe(
      "agent session ok: trellis-test[bot]; gh and git act as the App; tier convention; owner-capable credential reachable: yes",
    );
    expect(`${run.out}${run.err}`).not.toMatch(new RegExp(`${APP_SECRET}|${OWNER_SECRET}`));
  });

  it("owner credential: --check reports the owner findings even when the App cannot mint", async () => {
    const run = await launchWith({
      name: "nomint",
      argv: ["--check"],
      io: {
        tokenSource: () => async () => {
          throw new Error("POST /app/installations/1/access_tokens: 401");
        },
      },
    });
    expect(run.code).toBe(1);
    expect(run.out).toContain("owner credential: stored gh login outside the session: no");
    expect(run.err).toContain("agent-session: POST /app/installations/1/access_tokens: 401");
  });

  it("owner credential: gh acting as a user fails the check, naming the login", () => {
    const expected = { repo: REPO, appHelper: "h", login: "x[bot]" };
    const user = { code: 0, stdout: "AlxBiermann\n", out: "AlxBiermann\n" };
    const report = checkReport({ reachable: false, session: appSession("h", { user }), expected });
    expect(report.code).toBe(1);
    expect(report.lines.at(-1)).toBe(
      'agent session: gh in the session acts as the user "AlxBiermann", not as the App',
    );
  });

  it.each([
    [
      "a failed wrapper",
      { user: { code: 1, stdout: "", out: `app-token: no App config at ${NO_CONFIG}` } },
      /gh api \/user: app-token: no App config/,
    ],
    [
      "another repository",
      { repos: { code: 0, stdout: `${REPO}\no/other\n`, out: "" } },
      /expected exactly/,
    ],
    ["another helper", { helper: "!gh auth git-credential" }, /not the App's/],
    [
      "a failed ls-remote",
      { lsRemote: { code: 128, stdout: "", out: "fatal: could not read Username" } },
      /git ls-remote origin HEAD: fatal/,
    ],
  ])("owner credential: the check fails on %s", (_name, overrides, message) => {
    const expected = { repo: REPO, appHelper: "h", login: "x[bot]" };
    const session = { ...appSession("h"), ...overrides };
    const report = checkReport({ reachable: false, session, expected });
    expect(report.code).toBe(1);
    expect(report.lines.at(-1)).toMatch(message);
  });

  it("owner credential: observeSession runs gh from the session's PATH and git in the checkout", () => {
    const real = stubGh("session-gh");
    const upstream = dir("session-upstream");
    git(["init", "-q", upstream]);
    git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], {
      cwd: upstream,
    });
    const root = checkout("session-root", upstream);
    const env = {
      PATH: `${real}${delimiter}${process.env.PATH}`,
      HOME: dir("session-home"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    };
    const observed = observeSession({ env, root });
    expect(observed.user.out).toContain("Resource not accessible by integration");
    expect(observed.repos.stdout.trim()).toBe(REPO);
    expect(observed.lsRemote.code).toBe(0);
  });
});
