// A small repository with open pull requests for the cockpit's tests and drives: the clone of a
// reviewer who fetched every head but one, and the snapshot `aletha cockpit fetch` would have
// written. The evidence bundles are real records of each branch: `keyOf` gives the change key the
// product computes for the checked-out branch.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { initScratchGit } from "../git/scratch.ts";

export interface SceneOptions {
  /** An empty folder that becomes the clone. */
  readonly dir: string;
  /** The caller's isolated Git environment. */
  readonly env: NodeJS.ProcessEnv;
  readonly keyOf: (dir: string) => string;
}

/** Runs the CLI in `cwd`, as the drives' `aletha` helper does. */
type Cli = (
  args: readonly string[],
  cwd: string,
) => { readonly code: number; readonly out: string };

/** A `keyOf` for the drives: the change key the real `aletha evidence run` records on a branch. */
export const recordedKey =
  (aletha: Cli) =>
  (dir: string): string => {
    const { code, out } = aletha(["evidence", "run", "P1", "its key", "--", "true"], dir);
    const folder = /\.aletha\/evidence\/\d+(?=\/P1\.txt)/.exec(out)?.[0];
    if (code !== 0 || folder === undefined) throw new Error(`evidence run failed: ${out}`);
    const record = readFileSync(join(dir, folder, "evidence.json"), "utf8");
    rmSync(join(dir, folder), { recursive: true });
    const { runs } = JSON.parse(record) as { runs: { changeHash: string }[] };
    return runs[0]?.changeHash ?? "";
  };

/** The day the scene is looked at. */
export const SCENE_DAY = "2026-12-21";

/** What a hostile pull request writes wherever it may write text. */
export const HOSTILE =
  '<script>alert(1)</script><img src=x onerror=alert(1)> [here](javascript:alert(1)) \u001b[31mred\u001b[0m\u202Etxt "quoted"';

interface Proof {
  readonly id: string;
  readonly claim?: string;
  readonly command?: string;
  readonly exitCode?: number;
  readonly output?: string;
  readonly expectOutput?: string;
  readonly artifacts?: readonly { readonly kind: string; readonly path: string }[];
}

/** One branch: its ticket, what it changes, and the files of its evidence folder. */
interface Branch {
  readonly number: number;
  readonly branch: string;
  readonly files: Readonly<Record<string, string>>;
  readonly criteria?: readonly string[];
  readonly proofs?: readonly Proof[];
  /** Files changed after the proofs ran: the proofs are stale then. */
  readonly later?: Readonly<Record<string, string>>;
  readonly summary?: string;
  readonly verdict?: "approve" | "changes-requested";
}

const MEDIA = ".aletha/.cache/drive/greeting";
const LONG = Array.from({ length: 60 }, (_, i) => `line ${String(i + 1)}`).join("\n");

const BRANCHES: readonly Branch[] = [
  {
    number: 11,
    branch: "agent/111-greeting",
    files: { "src/greeting.txt": "Hello, {name}\n", "README.md": "Widgets greet by name.\n" },
    criteria: ["The greeting names the visitor", "An empty name is refused"],
    proofs: [
      {
        id: "P1",
        claim: "The page greets Ada by name",
        command: "node drive/greeting.mjs --name Ada",
        output: `${LONG}\nHello, Ada\nTests  4 passed\n`,
        expectOutput: "Tests +4 passed",
        artifacts: [
          { kind: "video", path: `${MEDIA}/greeting.webm` },
          { kind: "screenshot", path: `${MEDIA}/greeting.png` },
        ],
      },
      {
        id: "P2",
        claim: "Without a name the form says what is missing",
        command: "node drive/greeting.mjs --name ''",
        output: "refused: a name is needed\n",
      },
    ],
    summary:
      "## Summary\n\nVisitors were greeted without their name. The page now greets them by name and refuses an empty one.\n\n## Changes\n\n- The greeting\n",
    verdict: "approve",
  },
  {
    number: 12,
    branch: "agent/112-farewell",
    files: { "src/farewell.txt": "Goodbye\n", "tools.txt": "outside\n" },
    criteria: ["The farewell is shown", "It is translated"],
    proofs: [{ id: "P1", output: "Goodbye\n" }],
    later: { "src/farewell.txt": "Goodbye, {name}\n" },
  },
  {
    number: 13,
    branch: "agent/113-orders",
    files: { "src/migrations/0002_orders.sql": "alter table orders add note text;\n" },
    criteria: ["The migration runs both ways"],
    proofs: [{ id: "P1", output: "up, down: ok\n" }],
  },
  { number: 14, branch: "revert-9-broken-login", files: { "login.txt": "the old login\n" } },
  {
    number: 16,
    branch: "agent/116-hostile",
    files: { "src/<script>alert(1)<|script>.txt": "x\n", "notes.txt": "x\n" },
    criteria: [HOSTILE],
    proofs: [{ id: "P1", claim: HOSTILE, command: `echo ${HOSTILE}`, output: `${HOSTILE}\n` }],
    summary: `## Summary\n\n${HOSTILE}\n`,
    verdict: "approve",
  },
];

const CHECKS = [
  { name: "aletha/guardrails", conclusion: "success", counts: { passed: 4, total: 4 } },
  { name: "aletha/evidence", conclusion: "success", counts: { passed: 1, total: 1 } },
  { name: "aletha/feature-map", conclusion: "success", counts: { passed: 1, total: 1 } },
  { name: "gate", conclusion: "success", counts: null },
];

/** What GitHub says about a pull request; `extra` changes any key of it. */
function pullOf(number: number, branch: string, headSha: string, extra: object) {
  const ticket = /^agent\/(\d+)-/.exec(branch)?.[1];
  return {
    number,
    title: `Change ${String(number)}`,
    headSha,
    headBranch: branch,
    base: "main",
    draft: false,
    createdAt: `2026-12-${String(number)}T09:00:00Z`,
    author: "bot",
    files: [] as string[],
    renamed: [],
    checks: CHECKS,
    reviews: [],
    unresolvedThreads: 0,
    autoMerge: false,
    evidencePage: null,
    ticket: ticket === undefined ? null : { number: Number(ticket), author: "member" },
    evidence: { state: "none" } as object,
    ...extra,
  };
}

/** Per pull request, what differs from a green one of a member's ticket. */
const EXTRAS: Readonly<Record<number, object>> = {
  11: {
    title: "Greet visitors by name",
    evidencePage: "https://github.com/acme/widgets/actions/runs/7001/artifacts/9001",
  },
  12: {
    title: "Say goodbye",
    checks: [
      ...CHECKS.slice(1),
      { name: "aletha/guardrails", conclusion: "failure", counts: { passed: 3, total: 4 } },
    ],
    unresolvedThreads: 2,
  },
  13: { title: "Add a note to orders" },
  14: { title: 'Revert "Broken login"', author: "human" },
  16: { title: "<script>alert(1)</script> \"quoted\" & 'single'", author: "unknown" },
};

const write = (dir: string, path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

/** The record of `proof` on the change `key`, as `aletha evidence run` writes it. */
function runOf(issue: number, proof: Proof, key: string) {
  return {
    id: proof.id,
    claim: proof.claim ?? `Criterion ${proof.id} holds`,
    command: proof.command ?? "node drive/all.mjs",
    expectExit: 0,
    ...(proof.expectOutput === undefined ? {} : { expectOutput: proof.expectOutput }),
    exitCode: proof.exitCode ?? 0,
    transcript: `.aletha/evidence/${String(issue)}/${proof.id}.txt`,
    sourceHash: "b".repeat(64),
    changeHash: key,
    ...(proof.artifacts === undefined ? {} : { artifacts: proof.artifacts }),
  };
}

/** Writes the evidence folder of `branch`; returns what the snapshot holds of it. */
function writeEvidence(dir: string, issue: number, branch: Branch, key: string): object {
  const { proofs = [], criteria = [], summary, verdict } = branch;
  if (proofs.length === 0) return { state: "none" };
  const folder = `.aletha/evidence/${String(issue)}`;
  const json = (name: string, value: object) => {
    write(dir, `${folder}/${name}`, `${JSON.stringify(value, null, 2)}\n`);
  };
  const runs = proofs.map((proof) => runOf(issue, proof, key));
  json("evidence.json", { schema: 1, issue, runs });
  const list = criteria.map((text, i) => `- [ ] **P${String(i + 1)}** ${text}`).join("\n");
  const hash = createHash("sha256").update(list).digest("hex");
  const frozen = { frozenAt: "2026-12-10", changes: [] };
  json("criteria.json", { schema: 1, issue, hash, criteria: list, ...frozen });
  if (verdict !== undefined) {
    const finding = {
      severity: "major",
      file: "src/greeting.txt",
      line: 1,
      summary: branch.number === 16 ? HOSTILE : "An empty name was greeted",
      resolution: "fixed",
    };
    const record = { schema: 1, issue, reviewer: "omp task", changedHash: key, verdict };
    json("review.json", { ...record, findings: [finding] });
  }
  if (summary !== undefined) write(dir, `${folder}/summary.md`, summary);
  for (const { id, output = "" } of proofs) write(dir, `${folder}/${id}.txt`, output);
  return {
    state: "valid",
    proofs: runs.map(({ id, exitCode, expectExit, artifacts = [] }) => ({
      id,
      exitCode,
      expectExit,
      changeHash: key,
      media: artifacts.length,
    })),
  };
}

/**
 * Builds the clone in `dir`, writes the snapshot to its default place and leaves `main` checked
 * out. Pull request 11 can be judged on its evidence; 12 is stale, lacks a proof and is red; 13
 * holds a migration; 14 is a revert; 15 is a draft; 16 is hostile; 17 is a stranger's ticket whose
 * head the clone lacks; 18 merges by itself; 19 shares no history with main. Returns the head of each branch.
 */
export function buildScene({ dir, env, keyOf }: SceneOptions): Record<number, string> {
  const date = "2026-12-10T10:00:00Z";
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd: dir,
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  initScratchGit({ cwd: dir, env, quiet: true, branch: "main" });
  git("remote", "add", "origin", "https://github.com/acme/widgets.git");
  write(dir, ".gitignore", ".aletha/.cache/\n");
  write(dir, "README.md", "Widgets.\n");
  const policy = readFileSync(join(import.meta.dirname, "policy.json"), "utf8");
  write(dir, ".aletha/policy.json", policy);
  const gate = readFileSync(join(import.meta.dirname, "gate.json"), "utf8");
  write(dir, ".aletha/gate.json", gate);
  git("update-ref", "refs/remotes/origin/main", commit("Widgets"));
  const heads: Record<number, string> = {};
  const pulls: object[] = [];
  for (const branch of BRANCHES) {
    git("checkout", "-q", "-b", branch.branch, "main");
    const files = { ...branch.files, ...branch.later };
    for (const [path, text] of Object.entries(branch.files)) write(dir, path, text);
    commit("The change");
    const issue = Number(/^agent\/(\d+)-/.exec(branch.branch)?.[1] ?? 0);
    const key = branch.proofs === undefined ? "" : keyOf(dir);
    const evidence = writeEvidence(dir, issue, branch, key);
    for (const [path, text] of Object.entries(branch.later ?? {})) write(dir, path, text);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "Its evidence");
    const head = git("rev-parse", "HEAD");
    heads[branch.number] = head;
    const extra = { files: Object.keys(files), evidence, ...EXTRAS[branch.number] };
    pulls.push(pullOf(branch.number, branch.branch, head, extra));
  }
  // A head that shares no history with main: nobody can say what it changes.
  git("checkout", "-q", "--orphan", "pages");
  const pages = commit("Pages");
  heads[19] = pages;
  const site = { title: "Publish the pages", files: ["index.html"], evidence: { state: "none" } };
  pulls.push(pullOf(19, "pages", pages, { ...site, author: "human" }));
  git("checkout", "-q", "main");
  const away = "d".repeat(40);
  const proven = {
    state: "valid",
    proofs: [{ id: "P1", exitCode: 0, expectExit: 0, changeHash: "c".repeat(64), media: 0 }],
  };
  const stranger = { ticket: { number: 117, author: "stranger" }, evidence: proven };
  pulls.push(
    pullOf(15, "agent/115-draft", away, { draft: true, files: ["infra/main.tf"] }),
    pullOf(17, "agent/117-idea", away, { title: "An idea", files: ["src/idea.txt"], ...stranger }),
    pullOf(18, "agent/118-typo", away, { title: "Fix a typo", files: ["docs/a.md"] }),
  );
  const numbered = pulls as { number: number }[];
  const open = {
    schema: 1,
    repo: "acme/widgets",
    url: "https://github.com/acme/widgets",
    defaultBranch: "main",
    fetchedAt: `${SCENE_DAY}T08:00:00Z`,
    required: [{ base: "main", known: true, checks: ["gate"] }],
    pulls: numbered.sort((a, b) => a.number - b.number),
  };
  write(dir, ".aletha/.cache/cockpit/open.json", `${JSON.stringify(open, null, 2)}\n`);
  return heads;
}

/** Copies the media pull request 11 registered to where its proof wrote them in `dir`. */
export function copyMedia(dir: string): void {
  mkdirSync(join(dir, MEDIA), { recursive: true });
  for (const name of ["greeting.webm", "greeting.png", "greeting.chapters.json"]) {
    copyFileSync(join(import.meta.dirname, "media", name), join(dir, MEDIA, name));
  }
}
