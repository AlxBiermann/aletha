// Driver of features/factory-run.md: `aletha factory run` with a stub agent, a Node script that
// commits to the branch it is given. No model, no network. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  commitAt,
  git,
  gitAt,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const AGENT = join("factory", "agent", "agent.mjs");
const POLICY = "policy/valid/.aletha/policy.json";
export const fixtures = [AGENT, POLICY];

const DATE = "2026-12-01T10:00:00Z";
const GATE = { schema: 1, checks: [{ id: "whole", run: "test ! -e broken.txt" }] };

function check(ok, problem) {
  if (!ok) throw new DriveFailure(problem);
}

function automations(mode) {
  return {
    schema: 1,
    agent: { command: [process.execPath, join(FIXTURES, AGENT), mode], timeoutMinutes: 2 },
    budget: { perRunTokens: 5000, perDayTokens: 50000 },
    automations: { maps: { enabled: true } },
  };
}

/** A repository whose agent is the stub in `mode`, and the audit log that admitted one run of it. */
function repository(mode) {
  const dir = makeTempDir();
  const cwd = join(dir, "repo");
  for (const name of ["repo", "home", "tmp"]) mkdirSync(join(dir, name));
  initRepo(cwd, [OWNER_MARKER]);
  mkdirSync(join(cwd, ".aletha"));
  const policy = JSON.parse(readFileSync(join(FIXTURES, POLICY), "utf8"));
  policy.protectedPaths = [".aletha/gate.json"];
  const base = commitAt(cwd, "base", DATE, {
    ".aletha/policy.json": JSON.stringify(policy),
    ".aletha/gate.json": JSON.stringify(GATE),
    ".aletha/automations.json": JSON.stringify(automations(mode)),
  });
  writeFileSync(join(dir, "brief.md"), "Update the feature map of the cart.\n");
  return { dir, cwd, base };
}

function admit({ cwd, base }) {
  const at = new Date().toISOString();
  const entry = {
    schema: 1,
    at,
    run: "local",
    automation: "maps",
    action: "agent-run",
    subject: base,
    head: base,
    level: null,
    policy: "a".repeat(64),
    outcome: "intended",
    reason: "drive",
  };
  git(["switch", "-q", "--orphan", "aletha/audit"], cwd);
  mkdirSync(join(cwd, "audit"), { recursive: true });
  commitAt(cwd, "audit", DATE, { [`audit/${at.slice(0, 7)}.jsonl`]: `${JSON.stringify(entry)}\n` });
  git(["switch", "-q", "main"], cwd);
}

function run({ dir, cwd, base }, { label, exit, expected, env = {} }) {
  const args = ["factory", "run", "maps", "--subject", base];
  args.push("--brief", "../brief.md", "--result", "../result.json", "--log", "../agent.log");
  const own = { ...ENV, HOME: join(dir, "home"), TMPDIR: join(dir, "tmp") };
  const cleared = { GITHUB_TOKEN: "", GH_TOKEN: "" };
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...own, ...cleared, ...env },
    encoding: "utf8",
  });
  const out = `${result.stdout}${result.stderr}`
    .replaceAll(base, "<base>")
    .replace(/local-\d{14}/, "local-<time>");
  console.log(
    `## ${label}\n$ aletha ${args.join(" ").replaceAll(base, "<base>")}\n${out}exit ${result.status}`,
  );
  check(result.status === exit, `${label}: expected exit ${exit}, got ${result.status}`);
  check(out.includes(expected), `${label}: expected ${expected}`);
}

/** The worktree and its folder are gone, whatever happened. */
function expectClean({ dir, cwd }) {
  const worktrees = gitAt(["worktree", "list"], cwd, DATE).split("\n").length;
  check(worktrees === 1, "a worktree was left behind");
  check(readdirSync(join(dir, "tmp")).length === 0, "a temp folder was left behind");
  console.log("no worktree and no temp folder left\nok\n");
}

const CASES = [
  { mode: "red", label: "a red gate", expected: "gate-red: the gate is red: whole" },
  {
    mode: "protected",
    label: "a protected file",
    expected: "protected-path: changed .aletha/gate.json",
  },
  {
    mode: "replace",
    label: "a protected file hidden with git replace",
    expected: "protected-path: changed .aletha/gate.json",
  },
  { mode: "idle", label: "no commit", expected: "no-commit: the agent committed nothing" },
  {
    mode: "greedy",
    label: "a spent budget",
    expected: "budget-spent: 1000000 tokens used, 5000 allowed",
  },
  {
    mode: "unmeasured",
    label: "an agent nobody can measure",
    expected: "unmeasured: no session file",
  },
];

export default function drive() {
  const good = repository("good");
  run(good, {
    label: "without the audit log nothing starts",
    exit: 1,
    expected: "no branch aletha/audit in this clone",
  });
  admit(good);
  run(good, {
    label: "a job that holds a token runs no agent",
    exit: 1,
    expected: "GITHUB_TOKEN is set; a job that runs an agent holds no token",
    env: { GITHUB_TOKEN: "dummy" },
  });
  const url = "https://dummy-token@github.com/acme/widgets";
  git(["remote", "add", "origin", url], good.cwd);
  run(good, {
    label: "nor one whose git config holds a credential",
    exit: 1,
    expected: "the git config holds credentials: a remote URL",
  });
  git(["remote", "remove", "origin"], good.cwd);
  run(good, {
    label: "an admitted run: the branch passes the gate of the default branch",
    exit: 0,
    expected: "passed: the gate is green over 1 commit(s) (aletha/maps-local-<time>; 1200 tokens",
  });
  const result = JSON.parse(readFileSync(join(good.dir, "result.json"), "utf8"));
  const names = gitAt(["show", `${result.branch}:env.txt`], good.cwd, DATE).split("\n");
  check(!names.some((name) => /TOKEN|^GH_|^GITHUB_/.test(name)), "the agent saw a token's name");
  const brief = gitAt(["show", `${result.branch}:brief.txt`], good.cwd, DATE);
  check(brief.includes("feature map of the cart"), "the agent did not get the brief");
  check(result.gate === "green" && result.tokens === 1200, "the result lacks gate or tokens");
  console.log(
    `result: gate ${result.gate}, ${result.tokens} tokens, ${result.commits.length} commit`,
  );
  console.log(`the agent had the brief and these variables: ${names.filter(Boolean).join(", ")}`);
  expectClean(good);
  run(good, {
    label: "the same admission starts no second run",
    exit: 1,
    expected: "every admission of this run already started an agent",
  });
  expectClean(good);
  for (const { mode, label, expected } of CASES) {
    const repo = repository(mode);
    admit(repo);
    run(repo, { label: `${label} fails the run`, exit: 1, expected });
    const said = readFileSync(join(repo.dir, "agent.log"), "utf8").trim();
    console.log(`the agent had printed: ${said}`);
    check(said.includes("gate: GREEN"), "the stub did not claim success");
    expectClean(repo);
  }
}
