import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serializeEvidenceBundle } from "@aletha/core";
import type { EvidenceRun } from "@aletha/core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runCli } from "../testing/index.ts";
import { branchChangeKey } from "./change-key.ts";

// `node tools/evidence.mjs rerun`, the command agents and CI type, and the product's
// `aletha evidence rerun` on the same record and tree. Each case builds a small git history and a
// record at test time, copies the repo, runs `tools/evidence.mjs` in one copy and the product in
// the other, and asserts that both print the same lines and exit code and write the same files of
// the record folder (a file is written when its bytes or its mtime changed), and that the case's
// expected lines and files are those. `tools/evidence.mjs` works on the repo it sits in, so every
// repo holds a copy of this repo's `tools/` on `main`. Its `rerun --check` is its own; its `rerun`
// and `--refresh` run the vendored CLI of that copy (#402), here a shim that starts this
// checkout's `bin.ts`: so the cases pin that Stage 0's rules in front and its check of the record
// pass the product's lines, exit code and files through unchanged.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const ORIGIN_MAIN = "refs/remotes/origin/main";
const BRANCH = "agent/7-probe";
const DIR = ".aletha/evidence/7/";
const NOTES = "notes.txt";

const transcript = (id: string) => `${DIR}${id}.txt`;
const line = (mark: string, id: string, verdict: string, note: string) =>
  `${mark} ${id} ${verdict} → ${transcript(id)} (${note})`;
const kept = (id: string, verdict = "exit 0") => line("✔", id, verdict, "transcript kept");
const rewritten = (id: string, reason: string, verdict = "exit 0", mark = "✔") =>
  line(mark, id, verdict, `transcript rewritten: ${reason}`);
const SUMMARY = "evidence: 1 run(s) no longer match their expected exit code or output";

/** A stored run as the case writes it; `keyed: false` stores it without `changeHash`. */
interface Stored {
  readonly id: string;
  readonly command: string;
  readonly exitCode?: number;
  readonly expectExit?: number;
  readonly expectOutput?: string;
  readonly transcript: string;
  readonly keyed?: boolean;
}

/** One `rerun` of both implementations and what both must report. */
interface Step {
  readonly args: readonly string[];
  readonly code: number;
  readonly stdout: readonly string[];
  /** The first line of stderr (the usage that may follow names each implementation's command). */
  readonly stderr?: string;
  /** Files of the record folder either implementation writes. */
  readonly written: readonly string[];
  /** Whether `git status --porcelain` is empty afterwards. */
  readonly clean?: boolean;
}

interface Case {
  readonly name: string;
  readonly runs: readonly Stored[];
  /** What changes after the record was committed. */
  readonly change?: (repo: string) => void;
  readonly steps: readonly Step[];
}

let template = "";
const dirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-rerun-case-"));
  dirs.push(dir);
  return dir;
}

const notes = (edits: Record<number, string> = {}) =>
  `${Array.from({ length: 20 }, (_, i) => edits[i + 1] ?? `note ${String(i + 1)}`).join("\n")}\n`;

/** Replaces line `at` (1-based) of `notes.txt` in `repo`. */
function editNote(repo: string, at: number, row: string): void {
  const rows = readFileSync(join(repo, NOTES), "utf8").split("\n");
  rows[at - 1] = row;
  writeFileSync(join(repo, NOTES), rows.join("\n"));
}

/** `main` edits line `at` of `notes.txt`, origin/main follows, the branch merges it (as `ship`). */
function mainEditsNote(repo: string, at: number): void {
  git(repo, "switch", "-q", "main");
  editNote(repo, at, `main's note ${String(at)}`);
  git(repo, "commit", "-qam", "main moves");
  git(repo, "update-ref", ORIGIN_MAIN, "main");
  git(repo, "switch", "-q", BRANCH);
  git(repo, "merge", "-q", "--no-edit", ORIGIN_MAIN);
}

/** A file under the git-ignored `ignored/`: proofs read it, no key sees it. */
function ignored(repo: string, name: string, content: string): void {
  mkdirSync(join(repo, "ignored"), { recursive: true });
  writeFileSync(join(repo, "ignored", name), content);
}

/**
 * `main` holds `tools/` (tests and the vendored bundles left out; in their place a shim
 * `tools/vendor/aletha.mjs` that runs this checkout's `bin.ts`), this repo's policy, a
 * `.gitignore` for `ignored/` and `notes.txt`; origin/main is `main`; the branch edits line 15.
 */
function buildTemplate(): string {
  const dir = tempDir();
  const tools = join(REPO_ROOT, "tools");
  cpSync(tools, join(dir, "tools"), {
    recursive: true,
    filter: (src) => {
      const path = relative(tools, src);
      return !path.endsWith(".test.mjs") && path !== "vendor" && !path.startsWith("vendor/");
    },
  });
  mkdirSync(join(dir, "tools/vendor"));
  const shim = `import ${JSON.stringify(pathToFileURL(BIN).href)};\n`;
  writeFileSync(join(dir, "tools/vendor/aletha.mjs"), shim);
  mkdirSync(join(dir, ".aletha"));
  cpSync(join(REPO_ROOT, ".aletha/policy.json"), join(dir, ".aletha/policy.json"));
  writeFileSync(join(dir, ".gitignore"), "ignored/\n");
  writeFileSync(join(dir, NOTES), notes());
  git(dir, "init", "-q", "-b", "main");
  // No `git maintenance run --auto --detach` after a commit or merge (#911): it takes
  // `.git/objects/maintenance.lock` and removes it after the command returned, so a copy of the
  // repo right after the commit could list the lock and find it gone (ENOENT). Either setting
  // suffices with git 2.56 (`gc.auto 0` while `maintenance.auto` is unset); both, as the other
  // tests set them. Every copy inherits this config.
  git(dir, "config", "gc.auto", "0");
  git(dir, "config", "maintenance.auto", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  git(dir, "update-ref", ORIGIN_MAIN, "main");
  git(dir, "switch", "-q", "-c", BRANCH);
  editNote(dir, 15, "branch's note 15");
  git(dir, "commit", "-qam", "the branch's change");
  return dir;
}

/** Writes and commits the record of `runs`, keyed to the branch's change key now. */
function writeRecord(repo: string, runs: readonly Stored[]): void {
  const current = branchChangeKey(repo);
  mkdirSync(join(repo, DIR), { recursive: true });
  const entries: EvidenceRun[] = runs.map((r) => {
    writeFileSync(join(repo, transcript(r.id)), r.transcript);
    return {
      id: r.id,
      claim: `claim of ${r.id}`,
      command: r.command,
      expectExit: r.expectExit ?? 0,
      ...(r.expectOutput === undefined ? {} : { expectOutput: r.expectOutput }),
      exitCode: r.exitCode ?? 0,
      transcript: transcript(r.id),
      sourceHash: "0".repeat(64),
      ...(r.keyed === false ? {} : { changeHash: current }),
    };
  });
  writeFileSync(join(repo, `${DIR}evidence.json`), serializeEvidenceBundle(7, entries));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "the record");
}

type Snapshot = Map<string, { bytes: Buffer; mtime: bigint }>;

function snapshot(repo: string): Snapshot {
  const dir = join(repo, DIR);
  return new Map(
    readdirSync(dir).map((name) => [
      name,
      {
        bytes: readFileSync(join(dir, name)),
        mtime: statSync(join(dir, name), { bigint: true }).mtimeNs,
      },
    ]),
  );
}

/** Files of the record folder added, removed, or with other bytes or mtime. */
function written(before: Snapshot, after: Snapshot): string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names]
    .filter((name) => {
      const [a, b] = [before.get(name), after.get(name)];
      return a === undefined || b === undefined || !a.bytes.equals(b.bytes) || a.mtime !== b.mtime;
    })
    .sort();
}

/** One `rerun` in `repo` by `argv` (Stage 0's or the product's), with what it wrote. */
function rerun(repo: string, argv: readonly string[]) {
  const before = snapshot(repo);
  const result =
    argv[0] === BIN
      ? runCli(argv.slice(1), { cwd: repo })
      : spawnSync(process.execPath, argv, { cwd: repo, encoding: "utf8" });
  return {
    code: result.status,
    stdout: result.stdout,
    stderr: result.stderr.split("\n")[0] ?? "",
    written: written(before, snapshot(repo)),
    clean: git(repo, "status", "--porcelain") === "",
  };
}

const CASES: Case[] = [
  {
    name: "an unchanged branch keeps every run although its output differs on every run",
    runs: [
      { id: "P1", command: 'echo "pid $$"', transcript: "pid 1\n" },
      { id: "P2", command: 'echo "ok $$"', expectOutput: "^ok \\d+$", transcript: "ok 1\n" },
      { id: "P3", command: 'echo "pid $$"; exit 3', expectExit: 3, exitCode: 3, transcript: "" },
    ],
    steps: [
      {
        args: [],
        code: 0,
        stdout: [
          kept("P1"),
          kept("P2", "exit 0, output matches /^ok \\d+$/"),
          kept("P3", "exit 3"),
        ],
        written: [],
        clean: true,
      },
      {
        args: ["--check"],
        code: 0,
        stdout: [
          `✔ P1 exit 0 → ${transcript("P1")}`,
          `✔ P2 exit 0, output matches /^ok \\d+$/ → ${transcript("P2")}`,
          `✔ P3 exit 3 → ${transcript("P3")}`,
          "evidence: 3 proofs pass, 0 fail",
        ],
        written: [],
        clean: true,
      },
    ],
  },
  {
    name: "--refresh rewrites every run; the next rerun keeps them",
    runs: [
      { id: "P1", command: 'echo "pid $$"', transcript: "pid 1\n" },
      { id: "P2", command: "echo ok", expectOutput: "^ok$", transcript: "ok\n" },
    ],
    steps: [
      {
        args: ["--refresh"],
        code: 0,
        stdout: [
          rewritten("P1", "--refresh"),
          rewritten("P2", "--refresh", "exit 0, output matches /^ok$/"),
        ],
        written: ["P1.txt", "P2.txt", "evidence.json"],
      },
      {
        args: [],
        code: 0,
        stdout: [kept("P1"), kept("P2", "exit 0, output matches /^ok$/")],
        written: [],
      },
    ],
  },
  {
    name: "a run without changeHash is rewritten once, the kept run's transcript untouched",
    runs: [
      { id: "P1", command: 'echo "pid $$"', transcript: "pid 1\n" },
      { id: "P2", command: 'echo "pid $$"', transcript: "pid 1\n", keyed: false },
    ],
    steps: [
      {
        args: [],
        code: 0,
        stdout: [kept("P1"), rewritten("P2", "no changeHash")],
        written: ["P2.txt", "evidence.json"],
      },
      { args: [], code: 0, stdout: [kept("P1"), kept("P2")], written: [] },
    ],
  },
  {
    name: "the branch's next edit rewrites every run",
    runs: [{ id: "P1", command: 'echo "pid $$"', transcript: "pid 1\n" }],
    change: (repo) => {
      editNote(repo, 16, "branch's note 16");
      git(repo, "commit", "-qam", "the branch's next edit");
    },
    steps: [
      {
        args: [],
        code: 0,
        stdout: [rewritten("P1", "the branch's change differs")],
        written: ["P1.txt", "evidence.json"],
      },
    ],
  },
  {
    name: "a merge of main far from the branch's hunk keeps every run",
    runs: [{ id: "P1", command: 'echo "pid $$"', transcript: "pid 1\n" }],
    change: (repo) => {
      mainEditsNote(repo, 2);
    },
    steps: [{ args: [], code: 0, stdout: [kept("P1")], written: [], clean: true }],
  },
  {
    name: "a merge of main next to the branch's hunk rewrites every run",
    runs: [{ id: "P1", command: 'echo "pid $$"', transcript: "pid 1\n" }],
    change: (repo) => {
      mainEditsNote(repo, 12);
    },
    steps: [
      {
        args: [],
        code: 0,
        stdout: [rewritten("P1", "the branch's change differs")],
        written: ["P1.txt", "evidence.json"],
      },
    ],
  },
  {
    name: "another exit code is rewritten and fails; --check then writes nothing",
    runs: [{ id: "P1", command: "test ! -e ignored/flag", transcript: "" }],
    change: (repo) => {
      ignored(repo, "flag", "");
    },
    steps: [
      {
        args: [],
        code: 1,
        stdout: [rewritten("P1", "exit code 0 → 1", "exit 1, expected 0", "✖"), SUMMARY],
        written: ["P1.txt", "evidence.json"],
      },
      {
        args: ["--check"],
        code: 1,
        stdout: [
          `✖ P1 exit 1, expected 0 → ${transcript("P1")}`,
          SUMMARY,
          "evidence: 0 proofs pass, 1 fail",
        ],
        written: [],
      },
    ],
  },
  {
    name: "a run that failed when recorded and still fails is kept and fails",
    runs: [{ id: "P1", command: "echo failing; exit 1", exitCode: 1, transcript: "failing\n" }],
    steps: [
      {
        args: [],
        code: 1,
        stdout: [line("✖", "P1", "exit 1, expected 0", "transcript kept"), "failing", SUMMARY],
        written: [],
        clean: true,
      },
    ],
  },
  {
    name: "an output verdict that flips to no match is rewritten and fails",
    runs: [{ id: "P1", command: "cat ignored/out.txt", expectOutput: "^ok$", transcript: "ok\n" }],
    change: (repo) => {
      ignored(repo, "out.txt", "not ok\n");
    },
    steps: [
      {
        args: [],
        code: 1,
        stdout: [
          rewritten("P1", "output no longer matches /^ok$/", "output does not match /^ok$/", "✖"),
          "not ok",
          SUMMARY,
        ],
        written: ["P1.txt", "evidence.json"],
      },
    ],
  },
  {
    name: "an output verdict that flips to a match is rewritten and passes",
    runs: [
      { id: "P1", command: "cat ignored/out.txt", expectOutput: "^ok$", transcript: "nope\n" },
    ],
    change: (repo) => {
      ignored(repo, "out.txt", "ok\n");
    },
    steps: [
      {
        args: [],
        code: 0,
        stdout: [rewritten("P1", "output matches /^ok$/ now", "exit 0, output matches /^ok$/")],
        written: ["P1.txt", "evidence.json"],
      },
    ],
  },
  {
    name: "--check with --refresh is refused before any proof runs",
    runs: [{ id: "P1", command: "touch ignored/ran", transcript: "" }],
    steps: [
      {
        args: ["--check", "--refresh"],
        code: 1,
        stdout: [],
        stderr:
          "evidence rerun: --refresh rewrites transcripts and --check writes nothing; pass one",
        written: [],
        clean: true,
      },
    ],
  },
  {
    name: "a missing transcript is refused before any proof runs",
    runs: [{ id: "P1", command: "touch ignored/ran", transcript: "" }],
    change: (repo) => {
      rmSync(join(repo, transcript("P1")));
    },
    steps: [
      {
        args: [],
        code: 1,
        stdout: [],
        stderr: "evidence rerun: the evidence bundle is invalid:",
        written: [],
      },
    ],
  },
];

beforeAll(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(GIT|GH|ALETHA)_|^GITHUB_(HEAD_REF|ACTIONS)$/.test(key)) vi.stubEnv(key, undefined);
  }
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  for (const role of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${role}_NAME`, "probe");
    vi.stubEnv(`GIT_${role}_EMAIL`, "probe@example.invalid");
  }
  template = buildTemplate();
});

afterEach(() => {
  for (const dir of dirs.splice(1)) rmSync(dir, { recursive: true, force: true });
});

afterAll(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("rerun cases: tools/evidence.mjs and the product print the same rewrite reason lines", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("%s", (_name, { runs, change, steps }) => {
    const stage0 = tempDir();
    cpSync(template, stage0, { recursive: true });
    writeRecord(stage0, runs);
    change?.(stage0);
    const product = tempDir();
    cpSync(stage0, product, { recursive: true });
    for (const step of steps) {
      const byStage0 = rerun(stage0, ["tools/evidence.mjs", "rerun", ...step.args]);
      const byProduct = rerun(product, [BIN, "evidence", "rerun", ...step.args]);
      expect(byProduct, step.args.join(" ")).toEqual(byStage0);
      const stdout = step.stdout.map((row) => `${row}\n`).join("");
      expect(byStage0, step.args.join(" ")).toEqual({
        code: step.code,
        stdout,
        stderr: step.stderr ?? "",
        written: step.written,
        clean: step.clean ?? byStage0.clean,
      });
      // `evidence.json` and every transcript whose proof prints the same on each run (no `$$`).
      const steady = runs.filter((r) => !r.command.includes("$$")).map((r) => transcript(r.id));
      for (const path of [`${DIR}evidence.json`, ...steady]) {
        const [ours, theirs] = [product, stage0].map((repo) =>
          existsSync(join(repo, path)) ? readFileSync(join(repo, path), "utf8") : null,
        );
        expect(ours, path).toBe(theirs);
      }
    }
    for (const repo of [stage0, product]) expect(existsSync(join(repo, "ignored/ran"))).toBe(false);
  });
});
