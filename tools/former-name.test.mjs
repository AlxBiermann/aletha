// The former name Trellis does not come back (#450). The rename to Aletha (#449, #471) proved once
// that the old name remains only where it is allowed; this test keeps it so. It reads every path
// and every text file `git ls-files` lists (tracked files only) and fails on each case-insensitive
// mention that no entry of `ALLOW` covers, naming the file, the line and the new form. An entry
// that matches no tracked file or covers no mention fails too, so the list cannot rot.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../fixtures/git/scratch.ts";
import { isBinary } from "./lib/change-key.mjs";
import { EVIDENCE_ROOT } from "./lib/evidence-bundle.mjs";
import { firstMatch } from "./lib/glob.mjs";
import { ROOT, run } from "./lib/sh.mjs";

const FORMER = /trellis/gi;
/** The rename table, case kept; any other spelling reads `aletha`. */
const NEW_NAME = { trellis: "aletha", Trellis: "Aletha", TRELLIS: "ALETHA" };
/** Characters that end the word a mention is part of, for the new form in the message. */
const WORD_END = /[\s`'"(),;:=[\]{}<>]/;
/** git's mode of a symlink (its text is the target) and of a submodule (no text here). */
const SYMLINK = "120000";
const GITLINK = "160000";
/** git without the caller's `GIT_*` variables, so a hook's `GIT_DIR` cannot redirect it. */
const GIT_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

const APP_LOGIN = "trellis-ai-workflow-agent";
const APP_LOGIN_REASON =
  "the GitHub App's login: the rename kept it (AGENTS.md); delete this entry when the App is renamed";
const APP_LOGIN_FILES = [
  "AGENTS.md",
  "docs/architecture/agent-identity.md",
  "docs/architecture/principles.md",
  "docs/architecture/this-repo.md",
  "tools/ci/workflows.test.mjs",
  "tools/hooks/command-guard.mjs",
  "tools/ticket/body.test.mjs",
  "tools/ticket/disarm.test.mjs",
  "tools/ticket/identity.test.mjs",
  "tools/ticket/keep-current.test.mjs",
  "tools/ticket/plan.test.mjs",
  "tools/ticket/summary.test.mjs",
  "tools/ticket/wait.test.mjs",
];
const FORMER_ROOT_REASON =
  "the former evidence root: readers of git history (metrics, correct collect) still find records " +
  "committed under it, and the evidence check proves it is no evidence today";

/**
 * Where the former name may stay: `path` is a glob (`tools/lib/glob.mjs`, case sensitive), `literal`
 * the text on the line that holds the mention (null: any mention in the file), `reason` why.
 * `tools/vendor/aletha.mjs` needs no entry for the former evidence root it carries: it holds a
 * literal U+FFFD (inside `isBinary` itself), so the scan reads it as binary; its text comes from
 * the sources scanned here.
 */
const ALLOW = [
  {
    path: `${EVIDENCE_ROOT}**`,
    literal: null,
    reason:
      "evidence records (transcripts, criteria, reviews, summaries) are what ran and what was " +
      "decided under the old name: immutable",
  },
  {
    path: "tools/former-name.test.mjs",
    literal: null,
    reason: "this test names the former name it looks for",
  },
  {
    path: "AGENTS.md",
    literal: "Aletha's former name is Trellis",
    reason: "the note that tells agents the former name",
  },
  {
    path: "AGENTS.md",
    literal:
      "says `trellis`, `.trellis/`, `@trellis/…`, `TRELLIS_…`, `tools/vendor/trellis.mjs` or `verify-trellis`",
    reason: "the note's list of old forms to read as the new name",
  },
  ...APP_LOGIN_FILES.map((path) => ({ path, literal: APP_LOGIN, reason: APP_LOGIN_REASON })),
  {
    path: "packages/core/src/evidence.ts",
    literal: '".trellis/evidence/"',
    reason: FORMER_ROOT_REASON,
  },
  {
    path: "packages/cli/src/evidence/check.test.ts",
    literal: ".trellis/evidence",
    reason: FORMER_ROOT_REASON,
  },
  {
    path: "docs/architecture/gate-runner.md",
    literal: ".trellis/evidence/",
    reason: FORMER_ROOT_REASON,
  },
  {
    path: ".agents/skills/verify-aletha/features/evidence.md",
    literal: ".trellis/evidence/",
    reason: FORMER_ROOT_REASON,
  },
  {
    path: "packages/core/src/repo-signals.test.ts",
    literal: ".omp/hooks/pre/trellis.ts",
    reason: "proves an omp hook module under the old name is not read as the stop hook",
  },
];

function git(args, cwd) {
  return run("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    env: GIT_ENV,
    replaceEnv: true,
  });
}

/** Whether `root` is the top of a git checkout (not a tree without git, or inside another repo). */
function isCheckout(root) {
  const top = git(["rev-parse", "--show-toplevel"], root);
  return top.code === 0 && realpathSync(top.stdout.trim()) === realpathSync(root);
}

/** `{ mode, path }` of every file in the index of the checkout at `root`. */
function trackedFiles(root) {
  const listed = git(["ls-files", "-s", "-z"], root);
  if (listed.code !== 0) throw new Error(`git ls-files failed in the repository: ${listed.out}`);
  return listed.stdout
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf("\t");
      return { mode: entry.slice(0, entry.indexOf(" ")), path: entry.slice(tab + 1) };
    });
}

/** The text of a tracked file as checked out, or null: binary, a submodule, missing on disk. */
function textOf(root, { mode, path }) {
  if (mode === GITLINK) return null;
  try {
    if (mode === SYMLINK) return readlinkSync(join(root, path));
    const text = readFileSync(join(root, path), "utf8");
    return isBinary(text) ? null : text;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") return null;
    throw error;
  }
}

/** The word around the mention at `index` of `text`, and that word in the new name. */
function forms(text, index) {
  let start = index;
  while (start > 0 && !WORD_END.test(text[start - 1])) start--;
  let end = index;
  while (end < text.length && !WORD_END.test(text[end])) end++;
  const word = text.slice(start, end);
  return { word, renamed: word.replace(FORMER, (old) => NEW_NAME[old] ?? "aletha") };
}

/** Whether `entry` allows the mention at `index` of `text` (a line, or the path) in `path`. */
function allows(entry, path, text, index) {
  if (firstMatch(path, [entry.path], { caseSensitive: true }) === null) return false;
  if (entry.literal === null) return true;
  for (let at = text.indexOf(entry.literal); at !== -1; at = text.indexOf(entry.literal, at + 1)) {
    if (at <= index && index < at + entry.literal.length) return true;
  }
  return false;
}

/** The places of `file` to read: its path, then each line of its text. */
function places(root, file) {
  const lines = textOf(root, file)?.split("\n") ?? [];
  return [
    { where: `${file.path}: path`, text: file.path },
    ...lines.map((text, i) => ({ where: `${file.path}:${String(i + 1)}`, text })),
  ];
}

/** Problems of one tracked file under `allow`; marks the entries it uses in `used`. */
function fileProblems(root, file, allow, used) {
  const problems = [];
  for (const { where, text } of places(root, file)) {
    for (const match of text.matchAll(FORMER)) {
      const entry = allow.findIndex((candidate) => allows(candidate, file.path, text, match.index));
      if (entry !== -1) used.add(entry);
      else {
        const { word, renamed } = forms(text, match.index);
        problems.push(`${where}: ${word} → ${renamed}`);
      }
    }
  }
  return problems;
}

/** Every mention of the former name in the checkout at `root` that `allow` does not cover. */
function scan(root, allow) {
  const files = trackedFiles(root);
  const used = new Set();
  const problems = files.flatMap((file) => fileProblems(root, file, allow, used));
  allow.forEach((entry, i) => {
    if (used.has(i)) return;
    const name = `allow-list entry ${entry.path} (${entry.literal ?? "any mention"})`;
    const matched = files.some((file) =>
      firstMatch(file.path, [entry.path], { caseSensitive: true }),
    );
    problems.push(
      `${name}: ${matched ? "covers no mention" : "matches no tracked file"}; delete it`,
    );
  });
  return problems;
}

/** The failure message: each problem and how to fix it; empty when there are none. */
function report(problems) {
  if (problems.length === 0) return "";
  return [
    "The former name Trellis is back (#450). Rename each mention to the new form shown, or add an " +
      "entry { path, literal, reason } to ALLOW in tools/former-name.test.mjs when the old name " +
      "must stay:",
    ...problems.map((problem) => `  ${problem}`),
  ].join("\n");
}

const CHECKOUT = isCheckout(ROOT);
if (!CHECKOUT) {
  console.log(
    "former-name: no git checkout at the repository root; skipping the tracked-files scan",
  );
}

describe("the former name in this repository", () => {
  it.skipIf(!CHECKOUT)("only allow-listed mentions in its tracked files", () => {
    expect(report(scan(ROOT, ALLOW))).toBe("");
  });
});

describe("the former-name scan", () => {
  let repo;

  afterEach(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
    repo = undefined;
  });

  /** A temp git repo with `tracked` added to the index and `untracked` only on disk. */
  function makeRepo(tracked, untracked = {}) {
    repo = mkdtempSync(join(tmpdir(), "aletha-former-name-"));
    initScratchGit({ cwd: repo, env: GIT_ENV, quiet: true, branch: "main" });
    for (const [path, content] of Object.entries({ ...tracked, ...untracked })) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), content);
    }
    expect(git(["add", "--", ...Object.keys(tracked)], repo).code).toBe(0);
    return repo;
  }

  it("refuses a tracked old path and an old variable, naming both and their new forms", () => {
    const root = makeRepo({
      ".trellis/policy.json": "{}\n",
      "docs/x.md": "# x\nTRELLIS_GATE_ROOT=1\n",
    });
    const problems = scan(root, []);
    expect(problems).toEqual([
      ".trellis/policy.json: path: .trellis/policy.json → .aletha/policy.json",
      "docs/x.md:2: TRELLIS_GATE_ROOT → ALETHA_GATE_ROOT",
    ]);
    expect(report(problems)).toMatch(/^The former name Trellis is back .*add an entry/);
  });

  it("refuses a second mention on a line an entry covers in part", () => {
    const root = makeRepo({ "docs/a.md": `by \`${APP_LOGIN}\` for Trellis\n` });
    const allow = [{ path: "docs/a.md", literal: APP_LOGIN, reason: "login" }];
    expect(scan(root, allow)).toEqual(["docs/a.md:1: Trellis → Aletha"]);
  });

  it("refuses an allow-list entry that matches no tracked file or covers no mention", () => {
    const root = makeRepo({ "docs/a.md": "clean\n" }, { "docs/gone.md": "trellis\n" });
    const allow = [
      { path: "docs/gone.md", literal: null, reason: "untracked" },
      { path: "docs/*.md", literal: "Trellis", reason: "nothing to cover" },
    ];
    expect(scan(root, allow)).toEqual([
      "allow-list entry docs/gone.md (any mention): matches no tracked file; delete it",
      "allow-list entry docs/*.md (Trellis): covers no mention; delete it",
    ]);
  });

  it("accepts the mentions its entries cover, by glob and by literal", () => {
    const root = makeRepo({
      ".aletha/evidence/1/P1.txt": "TRELLIS_GATE_ROOT=1\n",
      "docs/a.md": `the App \`${APP_LOGIN}[bot]\`\n`,
    });
    const allow = [
      { path: ".aletha/evidence/**", literal: null, reason: "records" },
      { path: "docs/a.md", literal: APP_LOGIN, reason: "login" },
    ];
    expect(scan(root, allow)).toEqual([]);
  });

  it("skips binary files and untracked ones, and reads a symlink's target", () => {
    const root = makeRepo({ "a.bin": "trellis\0" }, { "notes.md": "trellis\n" });
    symlinkSync(".trellis/x", join(root, "link"));
    expect(git(["add", "link"], root).code).toBe(0);
    expect(scan(root, [])).toEqual(["link:1: .trellis/x → .aletha/x"]);
  });
});
