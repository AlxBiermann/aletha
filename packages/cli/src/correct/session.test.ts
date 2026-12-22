import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { parseTranscriptSession } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/corrections/sessions");
const CACHE = ".aletha/.cache/corrections";
const OUT = "session.json";
/** A token's shape, put together here so that no file of this repository holds one. */
const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const ID = {
  claude: "claude-session-1",
  omp: "0199aaaa-0000-7000-8000-00000000omp1",
  codex: "0199bbbb-0000-7000-8000-00000000cdx1",
} as const;
type Harness = keyof typeof ID;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function put(path: string, text: string | Uint8Array): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

/** A home folder and a work tree in it that ignores its cache; no file of this machine's harnesses. */
function machine() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "aletha-session-")));
  temps.push(home);
  const tree = join(home, "work/app");
  put(join(tree, ".gitignore"), ".aletha/.cache/\n");
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, NO_COLOR: "1" };
  initScratchGit({ cwd: tree, env, quiet: true });
  const sessionFiles: Record<Harness, string> = {
    claude: `.claude/projects/-work-app/${ID.claude}.jsonl`,
    omp: `.omp/agent/sessions/-work-app/2026-12-02T09-00-00-000Z_${ID.omp}.jsonl`,
    codex: `.codex/sessions/2026/12/03/rollout-2026-12-03T08-00-00-${ID.codex}.jsonl`,
  };
  const store = (harness: Harness, cwd = tree, fixture: string = harness) => {
    const text = readFileSync(join(FIXTURES, `${fixture}.jsonl`), "utf8");
    const own = text.replaceAll("<WORKTREE>", cwd).replaceAll("<TOKEN>", TOKEN);
    return put(join(home, sessionFiles[harness]), own);
  };
  const session = (...args: string[]) =>
    runCli(["correct", "session", ...args], { cwd: tree, env });
  const read = (harness: Harness, named: string = ID[harness], ...more: string[]) =>
    session("--opt-in", "--harness", harness, "--session", named, "--out", OUT, ...more);
  const written = () => readFileSync(join(tree, CACHE, OUT), "utf8");
  return { home, tree, env, store, session, read, written };
}

const turnsIn = (json: string) =>
  parseTranscriptSession(json).turns.map(({ role, text }) => [role, text]);

const EXPECTED: Record<Harness, string[][]> = {
  claude: [
    ["human", "Add a retry to the upload."],
    ["agent", "The upload retries three times.\n\nTests pass."],
    ["human", "No, never retry a failed payment."],
    ["agent", "Payments are left out now."],
    ["human", "Thanks, the key is [redacted] for the test."],
  ],
  omp: [
    ["human", "Rename the flag to --quiet."],
    ["agent", "Renamed in four files."],
    ["human", "You missed the docs again."],
    ["agent", "The docs are renamed too."],
  ],
  codex: [
    ["human", "Sort the list by date."],
    ["agent", "The list is sorted by date."],
    ["human", "Newest first, as I said."],
    ["agent", "Newest first now."],
  ],
};

describe("aletha correct session", () => {
  it.each(["claude", "omp", "codex"] as const)(
    "writes a %s session found by its id: the typed turns alone, private and unlinked to its source",
    (harness) => {
      const { tree, home, store, read, written } = machine();
      const file = store(harness);
      const before = readFileSync(file, "utf8");
      const { status, stdout } = read(harness);
      const json = written();
      expect(status).toBe(0);
      expect(turnsIn(json)).toEqual(EXPECTED[harness]);
      expect(parseTranscriptSession(json).harness).toBe(harness);
      expect(stdout).toMatch(
        /^correct session: \d turn\(s\), \d of them yours, written to \.aletha/,
      );
      for (const secret of [ID[harness], home, TOKEN, "synthetic"]) {
        expect(json).not.toContain(secret);
        expect(stdout).not.toContain(secret);
      }
      expect(statSync(join(tree, CACHE, OUT)).mode & 0o777).toBe(0o600);
      expect(readdirSync(join(tree, CACHE))).toEqual([OUT]);
      expect(readFileSync(file, "utf8")).toBe(before);
    },
  );

  it("gives a new session id each time", () => {
    const { store, read, session, tree } = machine();
    store("omp");
    read("omp");
    session("--opt-in", "--harness", "omp", "--session", ID.omp, "--out", "again.json");
    const ids = [OUT, "again.json"].map(
      (name) => parseTranscriptSession(readFileSync(join(tree, CACHE, name), "utf8")).session,
    );
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("reads a file by its path, and a compressed Codex file", () => {
    const { tree, home, store, read, written } = machine();
    const file = store("codex");
    put(`${file}.zst`, zstdCompressSync(readFileSync(file)));
    rmSync(file);
    expect(read("codex", `${file}.zst`).status).toBe(0);
    expect(turnsIn(written())).toEqual(EXPECTED.codex);
    rmSync(join(tree, CACHE, OUT));
    expect(read("codex").status).toBe(0);
    expect(existsSync(join(home, ".codex"))).toBe(true);
  });

  it("reads a Codex file of the legacy history mode, without the turn that was taken back", () => {
    const { tree, store, read, written } = machine();
    store("codex", tree, "codex-legacy");
    expect(read("codex").status).toBe(0);
    expect(turnsIn(written())).toEqual(EXPECTED.codex);
  });

  it("applies --redact to a turn longer than its matcher takes", () => {
    const { tree, home, read, written } = machine();
    const lines = [
      { type: "session", version: 3, id: "x", cwd: tree },
      {
        type: "message",
        id: "a",
        message: { role: "user", content: `acme ${"b ".repeat(600_000)}` },
      },
    ];
    const file = put(join(home, "s.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n"));
    expect(read("omp", file, "--redact", "acme").status).toBe(0);
    expect(written()).toContain("[redacted] b b");
    expect(written()).not.toContain("acme");
    rmSync(join(tree, CACHE, OUT));
    const long = `${"x".repeat(1_048_560)} b secretABCDEFGH`;
    put(file, readFileSync(file, "utf8").replace(/acme (?:b )+/, long));
    expect(read("omp", file, "--redact", "secretABCDEFGH", "--redact", "x+").status).toBe(0);
    expect(turnsIn(written())).toEqual([["human", "[redacted] b […]"]]);
  });

  it("reads where a Claude session ran from a first line longer than its usual head", () => {
    const { tree, home, read } = machine();
    const line = { type: "user", message: { content: "a ".repeat(50_000) }, cwd: tree };
    expect(read("claude", put(join(home, "s.jsonl"), JSON.stringify(line))).status).toBe(0);
  });

  it("replaces every --redact match and says on stderr what it changed", () => {
    const { store, read, written } = machine();
    store("claude");
    const { stderr } = read(
      "claude",
      ID.claude,
      "--redact",
      "payments?",
      "--redact",
      "UPLOAD|upload",
    );
    expect(written()).not.toMatch(/upload|\bpayments?\b/);
    expect(stderr).toBe(
      "correct session: 4 match(es) replaced; other secrets may be left: read the file\n",
    );
  });

  it("does nothing without --opt-in", () => {
    const { tree, store, session } = machine();
    store("omp");
    const { status, stdout, stderr } = session(
      "--harness",
      "omp",
      "--session",
      ID.omp,
      "--out",
      OUT,
    );
    expect([status, stdout]).toEqual([1, ""]);
    expect(stderr).toContain("--opt-in");
    expect(existsSync(join(tree, ".aletha"))).toBe(false);
  });

  it("refuses with a fixed text that quotes no path, id or text, and writes nothing", () => {
    const refused = (
      why: string,
      run: (setup: ReturnType<typeof machine>) => ReturnType<typeof runCli>,
    ) => {
      const setup = machine();
      const { status, stdout, stderr } = run(setup);
      expect([why, status, stdout]).toEqual([why, 1, ""]);
      expect(stderr).toContain(why);
      expect(stderr).toContain("; nothing written\nfix: ");
      for (const quoted of [setup.home, ...Object.values(ID), "Rename the flag", "(a+"]) {
        expect(stderr).not.toContain(quoted);
      }
      expect(existsSync(join(setup.tree, CACHE, OUT))).toBe(false);
    };
    refused("did not run in this work tree", ({ home, store, read }) => {
      mkdirSync(join(home, "other"));
      store("omp", join(home, "other"));
      return read("omp");
    });
    refused("did not run in this work tree", ({ tree, env, store, read }) => {
      const nested = join(tree, ".claude/worktrees/other");
      mkdirSync(nested, { recursive: true });
      initScratchGit({ cwd: nested, env, quiet: true });
      store("claude", nested);
      return read("claude");
    });
    refused("there is no such session", ({ read }) => read("claude"));
    refused("there is no such session", ({ read }) => read("omp", "*"));
    refused("more than one session file", ({ home, store, read }) => {
      put(join(home, `.omp/agent/sessions/other/x_${ID.omp}.jsonl`), readFileSync(store("omp")));
      return read("omp");
    });
    refused("no turn a person typed", ({ tree, store, read }) => {
      store("codex", tree, "codex-subagent");
      return read("codex");
    });
    refused("no regular file", ({ home, read }) => {
      const pipe = join(home, "pipe.jsonl");
      expect(spawnSync("mkfifo", [pipe]).status).toBe(0);
      return read("omp", pipe);
    });
    refused("no regular file", ({ home, store, read }) => {
      const link = join(home, "link.jsonl");
      symlinkSync(store("omp"), link);
      return read("omp", link);
    });
    refused("--redact number 1 is no regular expression", ({ store, read }) => {
      store("omp");
      return read("omp", ID.omp, "--redact", "(a+");
    });
    refused("does not name exactly one session", ({ store, read }) => {
      store("omp");
      return read("omp", ID.omp, "--session", "another");
    });
    refused("inside a proof run", ({ store, session, env }) => {
      store("omp");
      env.ALETHA_EVIDENCE_RUN = "1";
      return session("--opt-in", "--harness", "omp", "--session", ID.omp, "--out", OUT);
    });
    refused("is not git-ignored", ({ tree, store, read }) => {
      store("omp");
      put(join(tree, ".gitignore"), "");
      return read("omp");
    });
  });

  it("stops at an expression that takes too long on a turn", () => {
    const { tree, home, read } = machine();
    const lines = [
      { type: "session", version: 3, id: "x", cwd: tree },
      { type: "message", id: "a", message: { role: "user", content: `${"a".repeat(60)}!` } },
    ];
    const file = put(join(home, "s.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n"));
    const { status, stderr } = read("omp", file, "--redact", "(a+)+$");
    expect(status).toBe(1);
    expect(stderr).toContain("--redact number 1 did not finish on a turn in time");
  });

  it("never writes over a file, the metadata snapshot or a path outside the cache", () => {
    const { tree, store, read, session, written } = machine();
    store("omp");
    put(join(tree, CACHE, OUT), "mine");
    chmodSync(join(tree, CACHE, OUT), 0o600);
    const again = read("omp");
    expect(again.stderr).toContain("exists; no file is ever replaced; nothing written");
    expect([again.status, written()]).toEqual([1, "mine"]);
    for (const name of ["github.json", "../x.json", "x.txt", "/tmp/x.json"]) {
      const args = ["--opt-in", "--harness", "omp", "--session", ID.omp, "--out", name];
      expect([name, session(...args).status]).toEqual([name, 1]);
    }
    expect(readdirSync(join(tree, CACHE))).toEqual([OUT]);
  });

  it("refuses Cursor with the reason and what the person can do instead", () => {
    const { read } = machine();
    const { status, stderr } = runCursor(read);
    expect(status).toBe(1);
    expect(stderr).toMatch(/^correct session: Cursor's sessions are not read: .*databases/);
    expect(stderr).toMatch(/\nfix: share the chat in Cursor/);
  });
});

const runCursor = (read: ReturnType<typeof machine>["read"]) =>
  read("cursor" as Harness, "some-session");
