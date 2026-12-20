import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  TRANSCRIPT_MAX_BYTES,
  parseCorrectionQueue,
  parseTranscriptSession,
  transcriptCandidates,
} from "@aletha/core";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localFolder } from "../local/index.ts";
import { initScratchGit } from "../testing/index.ts";
import { prepareTranscriptInput } from "./index.ts";
import type { TranscriptInput, TranscriptInputOptions, TranscriptInputRefusal } from "./index.ts";

/** Access traps: every path the code under test looks at or writes, and the bytes it reads. */
const trap = vi.hoisted(() => ({
  on: false,
  touched: [] as string[],
  writes: [] as string[],
  bytesRead: 0,
  beforeOpen: undefined as ((path: string) => void) | undefined,
}));

vi.mock(import("node:fs"), async (importOriginal) => {
  const fs = await importOriginal();
  const shown = (path: unknown) => (typeof path === "string" ? path : "(not a path)");
  const watch = (names: string, into: "touched" | "writes") =>
    Object.fromEntries(
      names.split(" ").map((name) => {
        const real = fs[name as keyof typeof fs] as (...args: unknown[]) => unknown;
        const watched = (...args: unknown[]) => {
          if (trap.on) trap[into].push(shown(args[0]));
          return real(...args);
        };
        return [name, watched];
      }),
    );
  const writing = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT;
  const overrides = {
    ...watch("readFileSync lstatSync statSync existsSync readdirSync accessSync", "touched"),
    ...watch(
      "writeFileSync appendFileSync mkdirSync rmSync unlinkSync renameSync linkSync symlinkSync copyFileSync chmodSync writeSync",
      "writes",
    ),
    openSync: ((path, flags, mode) => {
      if (trap.on) {
        trap.touched.push(shown(path));
        if (typeof flags !== "number" || (flags & writing) !== 0) trap.writes.push(shown(path));
        trap.beforeOpen?.(shown(path));
      }
      return fs.openSync(path, flags, mode);
    }) as typeof fs.openSync,
    readSync: ((...args: Parameters<typeof fs.readSync>) => {
      const read = fs.readSync(...args);
      if (trap.on) trap.bytesRead += read;
      return read;
    }) as typeof fs.readSync,
  };
  return { ...fs, ...overrides, default: { ...fs.default, ...overrides } };
});

const CACHE = ".aletha/.cache/corrections";
const POLICY_PATH = ".aletha/policy.json";
const QUEUE_PATH = ".aletha/corrections.jsonl";
const MARKER = "PRIVATE-7f3a91";
const SESSION = "session-7f3a91.json";
const SESSION_ID = "0f8e2c4a-7b1d-4e3f-9a2b-5c6d7e8f9a0b";
const BASE = "refs/remotes/origin/main";
const OPT_IN =
  "opt in on main: a reviewed change to .aletha/policy.json that names a local decisionModel on a loopback baseUrl and lists the file in protectedPaths";
const NONLOCAL = {
  refused: 'L-4 runs locally: set decisionModel.provider to "local"',
  fix: OPT_IN,
};
const NO_POLICY = { refused: `no valid .aletha/policy.json committed on ${BASE}`, fix: OPT_IN };
const NAME_FIX = `name one session file in ${CACHE}/ by its basename, ending in .json`;
const SHELL = "prepare from an ordinary shell";
const no = (refused: string, fix = OPT_IN) => ({ refused, fix });
/** The only variables the preparation may read of the environment it is given. */
const ALLOWED = new Set(
  "PATH SYSTEMROOT TMPDIR TEMP TMP ALETHA_EVIDENCE_RUN ALETHA_GATE_JUDGE ALETHA_GATE_ROOT CI GITHUB_ACTIONS".split(
    " ",
  ),
);
const CREDENTIAL = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;

const contacts: string[] = [];
const server = createServer((socket) => {
  contacts.push("connection");
  socket.destroy();
});
await new Promise<void>((resolve) => {
  server.listen(0, "127.0.0.1", resolve);
});
const PORT = (server.address() as AddressInfo).port;
const LOCAL = {
  provider: "local",
  model: "kev-latest",
  baseUrl: `http://127.0.0.1:${String(PORT)}/`,
};
const HOSTED = { provider: "typesafe", model: "jev-1.14.0" };
const POLICY = {
  schema: 1,
  board: { repo: "acme/widgets" },
  branchPrefix: "agent/",
  wip: { maxInProgress: 1 },
  protectedPaths: [POLICY_PATH],
  autoMerge: { enabled: false, mode: "native", method: "squash" },
};
const WITH_LOCAL = { ...POLICY, decisionModel: LOCAL };
const QUEUE = ["flaky-test", "unclassified"]
  .map((name, i) => {
    const source = `https://github.com/acme/widgets/pull/${String(i + 1)}`;
    const entry = { date: "2026-12-01", class: name, source, note: "A test raced.", rule: null };
    return `${JSON.stringify(entry)}\n`;
  })
  .join("");
const TURNS = [
  { turn: 1, date: "2026-12-01", role: "human", text: `Please add a cache. ${MARKER}` },
  { turn: 4, date: "2026-12-01", role: "agent", text: `Added a cache. ${MARKER}` },
  { turn: 5, date: "2026-12-02", role: "human", text: `Use the shared helper. ${MARKER}` },
];
const sessionText = (turns: readonly object[] = TURNS) =>
  JSON.stringify({ schema: 1, harness: "omp", session: SESSION_ID, turns });

const fetchTrap = vi.fn<typeof fetch>(() => Promise.reject(new Error("network trapped")));
const temps: string[] = [];
beforeEach(() => {
  vi.stubGlobal("fetch", fetchTrap);
});
afterEach(() => {
  trap.beforeOpen = undefined;
  vi.unstubAllGlobals();
  expect(fetchTrap).not.toHaveBeenCalled();
  expect(contacts).toEqual([]);
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-transcript-input-")));
  temps.push(dir);
  return dir;
}

const GIT_HOME = realpathSync(mkdtempSync(join(tmpdir(), "aletha-transcript-git-")));
afterAll(() => {
  server.close();
  rmSync(GIT_HOME, { recursive: true, force: true });
});
const GIT_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: GIT_HOME,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

/** `script` in `dir`; `$C` is the private cache, `$S` the session in it, `$Q` the queue. */
function sh(dir: string, script: string): void {
  const env = { ...GIT_ENV, C: CACHE, S: `${CACHE}/${SESSION}`, Q: QUEUE_PATH };
  const result = spawnSync("sh", ["-c", script], { cwd: dir, env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${script}: ${result.stderr}`);
}

function write(dir: string, path: string, text: string | Buffer, mode = 0o644): void {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, mode);
}

const putSession = (dir: string, text: string | Buffer = sessionText()) => {
  write(dir, `${CACHE}/${SESSION}`, text, 0o600);
};
const json = (policy: object | string) =>
  typeof policy === "string" ? policy : JSON.stringify(policy);

interface Setup {
  /** Committed on `main` and `origin/main`; null: no policy there. */
  readonly main?: object | string | null;
  /** The work tree's policy after every commit; null: removed. */
  readonly tree?: object | string | null;
  /** Committed on the branch `agent/1-x`, checked out after `main`. */
  readonly branch?: object;
  /** Committed on the local `main` after `origin/main`. */
  readonly local?: object;
  readonly origin?: string;
  /** The queue committed with the first commit; null: none. */
  readonly queue?: string | null;
  /** Without `refs/remotes/origin/main`. */
  readonly noRef?: true;
}

/** A scratch repository opted in on `origin/main`, with an owner-only private session. */
function repo(setup: Setup = {}): string {
  const { main = WITH_LOCAL, queue = QUEUE } = setup;
  const dir = tempDir();
  initScratchGit({ cwd: dir, env: GIT_ENV, quiet: true, branch: "main" });
  write(dir, ".gitignore", ".aletha/.cache/\n");
  write(dir, "src/app.txt", "a\n");
  if (main !== null) write(dir, POLICY_PATH, json(main));
  if (queue !== null) write(dir, QUEUE_PATH, queue);
  sh(dir, "git add -A && git commit -qm base");
  if (setup.noRef !== true) sh(dir, `git update-ref ${BASE} HEAD`);
  sh(dir, `git remote add origin ${setup.origin ?? "git@github.com:acme/widgets.git"}`);
  for (const [policy, branch] of [
    [setup.local, null],
    [setup.branch, "agent/1-x"],
  ] as const) {
    if (policy === undefined) continue;
    if (branch !== null) sh(dir, `git checkout -qb ${branch}`);
    write(dir, POLICY_PATH, json(policy));
    sh(dir, "git commit -qam policy");
  }
  if (setup.tree === null) rmSync(join(dir, POLICY_PATH));
  else if (setup.tree !== undefined) write(dir, POLICY_PATH, json(setup.tree));
  putSession(dir);
  return dir;
}

/** Every entry below `dir` but `.git`: path, kind, mode and content digest. */
function tree(dir: string, at = ""): string[] {
  return readdirSync(join(dir, at))
    .filter((name) => at !== "" || name !== ".git")
    .sort()
    .flatMap((name) => {
      const rel = at === "" ? name : `${at}/${name}`;
      const entry = lstatSync(join(dir, rel));
      const mode = (entry.mode & 0o777).toString(8);
      if (entry.isDirectory()) return [`${rel}/ ${mode}`, ...tree(dir, rel)];
      if (entry.isSymbolicLink()) return [`${rel} -> ${readlinkSync(join(dir, rel))}`];
      if (!entry.isFile()) return [`${rel} special`];
      const digest = createHash("sha256")
        .update(readFileSync(join(dir, rel)))
        .digest("hex");
      return [`${rel} ${mode} ${digest}`];
    });
}

interface Run {
  readonly result: TranscriptInput | TranscriptInputRefusal;
  readonly touched: readonly string[];
  readonly writes: readonly string[];
  readonly bytesRead: number;
  readonly envReads: ReadonlySet<string>;
  readonly processReads: ReadonlySet<string>;
}

/** One preparation from `cwd` under every trap, in a scrubbed environment with an empty home. */
function prepare(cwd: string, options: Partial<TranscriptInputOptions> = {}, extra = {}): Run {
  const home = tempDir();
  const envReads = new Set<string>();
  const processReads = new Set<string>();
  const recording = <T extends object>(target: T, reads: Set<string>) =>
    new Proxy(target, {
      get: (object, key) => {
        if (typeof key === "string") reads.add(key);
        return Reflect.get(object, key) as unknown;
      },
    });
  const scrubbed = { PATH: process.env.PATH, HOME: home, ALETHA_HOME: home, ...extra };
  const env = recording(scrubbed, envReads);
  const real = process.env;
  Object.assign(trap, { on: true, touched: [], writes: [], bytesRead: 0 });
  process.env = recording(real, processReads);
  try {
    const call = { cwd, env, consent: true, session: SESSION, ...options };
    const result = prepareTranscriptInput(call);
    return { result, ...trap, envReads, processReads };
  } finally {
    process.env = real;
    trap.on = false;
    expect(readdirSync(home)).toEqual([]);
  }
}

const isPrivate = (path: string) => path.includes("/.cache/") || path.endsWith(QUEUE_PATH);

/** Nothing written, no credential looked up, no input, value or path quoted in a refusal. */
function quiet(run: Run, dir: string, before: readonly string[]): void {
  expect(run.writes).toEqual([]);
  expect(tree(dir)).toEqual(before);
  expect([...run.envReads].filter((name) => !ALLOWED.has(name))).toEqual([]);
  expect([...run.processReads].filter((name) => CREDENTIAL.test(name))).toEqual([]);
  if (!("refused" in run.result)) return;
  const shown = `${run.result.refused}\n${run.result.fix}`;
  for (const secret of [MARKER, "7f3a91", SESSION_ID, dir, tmpdir(), "kev-", `:${String(PORT)}`]) {
    expect(shown).not.toContain(secret);
  }
}

/** Refused as `expected` before the queue or any private file was looked at. */
function refusedEarly(dir: string, expected: object, options = {}, extra = {}): Run {
  const before = tree(dir);
  const run = prepare(dir, options, extra);
  expect(run.result).toEqual(expected);
  expect(run.touched.filter(isPrivate)).toEqual([]);
  expect(run.bytesRead).toBe(0);
  quiet(run, dir, before);
  return run;
}

/** Refused with the reason `refused` and nothing released or written. */
function refusedAs(dir: string, refused: string): Run {
  const before = tree(dir);
  const run = prepare(dir);
  expect(run.result).toMatchObject({ refused });
  quiet(run, dir, before);
  return run;
}

function prepared(run: Run): TranscriptInput {
  if ("refused" in run.result) throw new Error(`refused: ${run.result.refused}`);
  return run.result;
}

describe("before private session access", () => {
  const changed = no(
    `the work tree's decisionModel differs from the one on ${BASE}`,
    `prepare with the policy main has: git restore --source ${BASE} ${POLICY_PATH}`,
  );
  const model = (change: object) => ({ ...WITH_LOCAL, decisionModel: { ...LOCAL, ...change } });
  const cases: Record<string, [Setup, object, Partial<TranscriptInputOptions>?]> = {
    "withheld opt-in": [
      {},
      no(
        "no explicit consent to read a private session",
        `consent for this run only, naming one session file in ${CACHE}/`,
      ),
      { consent: false },
    ],
    "withheld selection": [{}, no("no session named", NAME_FIX), { session: undefined }],
    "absent policy": [{ main: null, tree: WITH_LOCAL }, NO_POLICY],
    "omitted provider": [{ main: POLICY }, NONLOCAL],
    "hosted provider": [{ main: { ...POLICY, decisionModel: HOSTED } }, NONLOCAL],
    "invalid policy": [{ main: "{ not json" }, NO_POLICY],
    "unprotected policy": [
      { main: { ...WITH_LOCAL, protectedPaths: ["src/**"] } },
      no(`${POLICY_PATH} is not in protectedPaths on ${BASE}`),
    ],
    "unreadable work-tree policy": [
      { tree: "{" },
      no(
        `the work tree's ${POLICY_PATH} is not valid`,
        `check it from the work tree root: aletha policy check ${POLICY_PATH}`,
      ),
    ],
    "branch-only opt-in": [{ main: POLICY, branch: WITH_LOCAL }, NONLOCAL],
    "changed model": [{ tree: model({ model: "kev-other" }) }, changed],
    "changed endpoint": [{ tree: model({ baseUrl: "http://localhost:9/" }) }, changed],
    "main without the opt-in": [
      { local: POLICY },
      no(
        `the decisionModel committed on refs/heads/main differs from the one on ${BASE}`,
        "bring main up to date with origin/main, whose history collect reads, then prepare again",
      ),
    ],
    "changed origin": [
      { origin: "git@github.com:other/widgets.git" },
      no(
        "the origin remote is not the GitHub repository of the policy's board.repo",
        "prepare in a clone of that repository",
      ),
    ],
    "missing trusted ref": [
      { noRef: true },
      no(`no ${BASE}`, "fetch main first: git fetch origin main"),
    ],
  };

  it("the valid control prepares, so each case below differs from it by one thing", () => {
    const dir = repo();
    const before = tree(dir);
    const run = prepare(dir);
    expect(prepared(run).candidates).toHaveLength(2);
    quiet(run, dir, before);
  });

  it.each(Object.entries(cases))("%s is refused", (_name, [setup, expected, options = {}]) => {
    refusedEarly(repo(setup), expected, options);
  });
});

describe("isolated transcript contexts", () => {
  const url = (host: string, rest = "/") => `http://${host}:${String(PORT)}${rest}`;
  const gate = no("inside the gate", `${SHELL}, never from a gate check`);
  const ci = no("in CI", `${SHELL} on your machine, never in CI`);
  const contexts: Record<string, [Record<string, string>, object]> = {
    gate: [{ ALETHA_GATE_JUDGE: "/judge" }, gate],
    "gate root": [{ ALETHA_GATE_ROOT: "/root" }, gate],
    proof: [{ ALETHA_EVIDENCE_RUN: "1" }, no("inside a proof run", `${SHELL}, never from a proof`)],
    CI: [{ CI: "1" }, ci],
    "GitHub Actions": [{ GITHUB_ACTIONS: "true" }, ci],
  };

  it.each(Object.entries(contexts))("%s stops before private reads", (_name, [extra, expected]) => {
    refusedEarly(repo(), expected, {}, extra);
  });

  it("local task mode stops before private reads, the local folder unread", () => {
    const dir = repo({ tree: null });
    const home = tempDir();
    const folder = localFolder(dir, { env: { ...GIT_ENV, ALETHA_HOME: home } });
    write(folder, POLICY_PATH, JSON.stringify(WITH_LOCAL));
    write(folder, QUEUE_PATH, QUEUE);
    const expected = no(
      `local task mode: the work tree has no ${POLICY_PATH}`,
      "prepare only in a tracked setup whose policy is committed on main",
    );
    const run = refusedEarly(dir, expected, {}, { ALETHA_HOME: home });
    expect(run.touched.filter((path) => path.startsWith(home))).toEqual([]);
  });

  it("a local tracker on main is local task mode, not a local provider", () => {
    const main = { ...WITH_LOCAL, tracker: { adapter: "local" } };
    refusedEarly(repo({ main }), no('local task mode: tracker.adapter is "local" on main'));
  });

  it.each([url("127.0.0.1"), url("localhost", ""), url("[::1]")])(
    "a plain trusted control accepts literal %s without contact",
    (baseUrl) => {
      const main = { ...POLICY, decisionModel: { ...LOCAL, baseUrl } };
      const run = prepare(repo({ main }), {}, { CI: "false" });
      expect(prepared(run).policy.decisionModel).toEqual({ ...LOCAL, baseUrl });
    },
  );

  it.each([
    ["remote DNS", url("remote.example")],
    ["lookalike", url("localhost.example")],
    ["lookalike suffix", url("127.0.0.1.nip.io")],
    ["alternate IP", url("127.0.0.2")],
    ["short IP", url("127.1")],
    ["numeric IP", url("2130706433")],
    ["mapped IP", url("[::ffff:127.0.0.1]")],
    ["credentials", url("user:secret@127.0.0.1")],
    ["extra path", url("127.0.0.1", "/v1")],
    ["query", url("127.0.0.1", "/?q=1")],
    ["port zero", "http://127.0.0.1:0"],
  ])("%s is refused without contact", (_name, baseUrl) => {
    const main = { ...POLICY, decisionModel: { ...LOCAL, baseUrl } };
    refusedEarly(repo({ main, tree: WITH_LOCAL }), NO_POLICY);
  });
});

describe("refuse unsafe session files", () => {
  it.each([
    "https://example.com/session-7f3a91.json",
    "/tmp/session-7f3a91.json",
    "../session-7f3a91.json",
    `corrections/${SESSION}`,
    "session-7f3a91.txt",
    "session-7f3a91.json.txt",
    "-",
    "~/session-7f3a91.json",
    ".session-7f3a91.json",
    "session 7f3a91.json",
  ])("a session named %j is refused", (session) => {
    const refused = "the session is not named by one basename ending in .json";
    refusedEarly(repo(), no(refused, NAME_FIX), { session });
  });

  const at = (dir: string, name = SESSION) => join(dir, CACHE, name);
  const folder = `${CACHE}/ is missing, a link or has a link on its way`;
  it.each([
    ["tracked", "the session file is tracked by git", "git add -f $S && git commit -qm tracked"],
    ["not ignored", "the session file is not git-ignored", ": > .gitignore"],
    ["shared mode", "the session file is not owner-only", "chmod 640 $S"],
    ["missing", "the session file is missing", "rm $S"],
    ["directory", "the session file is not a regular file", "rm $S && mkdir $S"],
    ["named pipe", "the session file is not a regular file", "rm $S && mkfifo -m 600 $S"],
    ["final link", "the session file is a symbolic link", "mv $S $C/r.json && ln -s r.json $S"],
    ["hardlink", "the session file has more than one name", "ln $S $C/other.json"],
    ["linked parent", folder, "mv $C .aletha/.cache/real && ln -s real $C"],
    ["linked grandparent", folder, "mv .aletha/.cache x && ln -s ../x .aletha/.cache"],
  ])("%s is refused", (_name, refused, script) => {
    const dir = repo();
    sh(dir, script);
    refusedAs(dir, refused);
  });

  it("a file swapped in at open, its identity changed, is refused unread", () => {
    const dir = repo();
    trap.beforeOpen = (opened) => {
      if (opened !== at(dir)) return;
      trap.on = false;
      write(dir, `${CACHE}/swap.json`, sessionText(TURNS.slice(0, 1)), 0o600);
      renameSync(at(dir, "swap.json"), at(dir));
      trap.on = true;
    };
    const run = prepare(dir);
    expect(run.result).toEqual(
      no(
        "the session file changed while it was opened or read",
        "run again once nothing writes the session file",
      ),
    );
    expect(run.bytesRead).toBe(0);
  });

  it("an oversized stream stops one byte past the cap, with no candidate", () => {
    const dir = repo();
    putSession(dir, `${sessionText()}${" ".repeat(TRANSCRIPT_MAX_BYTES)}`);
    const max = String(TRANSCRIPT_MAX_BYTES);
    const run = refusedAs(dir, `the session file takes more than ${max} bytes`);
    expect(run.bytesRead).toBe(TRANSCRIPT_MAX_BYTES + 1);
  });

  it("exactly the cap is read whole", () => {
    const dir = repo();
    putSession(dir, sessionText().padEnd(TRANSCRIPT_MAX_BYTES, " "));
    const run = prepare(dir);
    expect(prepared(run).candidates).toHaveLength(2);
    expect(run.bytesRead).toBe(TRANSCRIPT_MAX_BYTES);
  });

  it("invalid UTF-8 is refused with no candidate", () => {
    const dir = repo();
    const text = sessionText();
    const cut = text.indexOf(MARKER);
    const bad = Buffer.from([0xc3, 0x28]);
    putSession(
      dir,
      Buffer.concat([Buffer.from(text.slice(0, cut)), bad, Buffer.from(text.slice(cut))]),
    );
    refusedAs(dir, "the session file is not valid UTF-8");
  });
});

describe("one session snapshot", () => {
  const queueOf = (text: string) => ({
    revision: `sha256:${createHash("sha256").update(text).digest("hex")}`,
    entries: parseCorrectionQueue(text),
  });

  it("from a subdirectory reads the authorized file only and binds policy, worktree and queue", () => {
    const dir = repo();
    write(dir, `${CACHE}/neighbor.json`, sessionText(), 0o600);
    const before = tree(dir);
    const run = prepare(join(dir, "src"));
    expect(prepared(run)).toEqual({
      worktree: dir,
      policy: WITH_LOCAL,
      queue: queueOf(QUEUE),
      candidates: transcriptCandidates(parseTranscriptSession(sessionText())),
    });
    const inCache = run.touched.filter((path) => path.startsWith(`${join(dir, CACHE)}/`));
    expect(new Set(inCache)).toEqual(new Set([join(dir, CACHE, SESSION)]));
    quiet(run, dir, before);
  });

  it("a later change to the session cannot change the frozen windows", () => {
    const dir = repo();
    const input = prepared(prepare(dir));
    const windows = structuredClone(input.candidates);
    putSession(dir, sessionText(TURNS.map((turn) => ({ ...turn, text: "changed" }))));
    expect(input.candidates).toEqual(windows);
    for (const part of [input, input.candidates, input.queue.entries[0], input.policy.board]) {
      expect(Object.isFrozen(part)).toBe(true);
    }
    const [first] = input.candidates;
    expect(() => Object.assign(first?.window ?? {}, { human: "x" })).toThrow(TypeError);
  });

  it("a missing queue is empty", () => {
    expect(prepared(prepare(repo({ queue: null }))).queue).toEqual(queueOf(""));
  });

  it("a bad final session turn refuses the whole run", () => {
    const dir = repo();
    putSession(
      dir,
      sessionText([...TURNS, { turn: 6, date: "2026-12-02", role: "tool", text: MARKER }]),
    );
    const run = refusedAs(dir, "the session file is not a valid normalized session");
    expect(run.result).toHaveProperty(
      "fix",
      'write it in the format of docs/architecture/correction-loop.md, "Normalized session input"',
    );
  });

  const alias = no(
    `${QUEUE_PATH} is a link, has more than one name or is not a regular file`,
    `keep ${QUEUE_PATH} a regular file with one name in the work tree's own .aletha/ folder`,
  );
  const invalid = no(
    `${QUEUE_PATH} is unreadable or invalid`,
    "run aletha correct check and correct each line it names",
  );
  it.each([
    ["malformed final queue line", `echo '{"source":"${MARKER}"' >> $Q`, invalid],
    ["queue alias by symbolic link", "cp $Q q.jsonl && rm $Q && ln -s ../q.jsonl $Q", alias],
    ["queue alias by hard link", "ln $Q queue-copy.jsonl", alias],
    ["session linked as the queue", "rm $Q && ln $S $Q", alias],
  ])("%s refuses the whole run before the session", (_name, script, expected) => {
    const dir = repo();
    sh(dir, script);
    const before = tree(dir);
    const run = prepare(dir);
    expect(run.result).toEqual(expected);
    expect(run.touched.filter((path) => path.includes("/.cache/"))).toEqual([]);
    quiet(run, dir, before);
  });
});
