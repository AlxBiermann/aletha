import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_BASE,
  GATE_CONFIG_PATH,
  LINT_PRESET_ROWS,
  RATCHET_ESLINT_CONFIG_PATH,
  UPGRADE_PATH,
  initialGateConfig,
  initialPolicy,
  ratchetCommands,
  ratchetEslintConfig,
} from "@aletha/core";
import type { InitialGateConfig, Policy, RatchetCommandLines, SarifStep } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { gatePlanFixture, initScratchGit, runCli } from "../testing/index.ts";

const { LINES, REPO_ROOT, quote } = gatePlanFixture;
const SARIF = join(REPO_ROOT, "fixtures/sarif");
const RUFF = join(SARIF, "ruff");
const RECORDING = "file:///private/tmp/aletha-ruff-upgrade-1060/";
const POLICY = ".aletha/policy.json";
const BASELINE = ".aletha/baseline.json";
const REPLAY = ".aletha/.cache/recordings";
const PIN = "requirements.txt";
const CONFIG = ".aletha/ratchet/ruff.toml";
const env: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
};

type Project = "eslint" | "coverage" | "pin" | "mixed";
type Phase = "static" | "exec";

interface Consumer {
  root: string;
  project: Project;
  judge: string;
  gate: InitialGateConfig;
  policy: Policy;
  lines: RatchetCommandLines & { sarifSteps: SarifStep[] };
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
}

function commit(cwd: string, message: string) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", message);
}

function read(cwd: string, path: string) {
  return readFileSync(join(cwd, path), "utf8");
}

function put(cwd: string, path: string, content: string) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function shell(cwd: string, command: string) {
  return execFileSync("/bin/sh", ["-c", command], { cwd, env, encoding: "utf8", stdio: "pipe" });
}

function javascript(cwd: string) {
  const config = ratchetEslintConfig({
    presets: [],
    typescript: false,
    plugin: join(REPO_ROOT, "packages/eslint-plugin/src/index.ts"),
  });
  const rules = "...aletha.configs.node.rules,";
  put(
    cwd,
    RATCHET_ESLINT_CONFIG_PATH,
    config.replace(rules, `${rules}\n      "max-params": ["error", 4],`),
  );
  put(cwd, "src/app.js", "export function five(a,b,c,d,e) {}\nexport function four(a,b,c,d) {}\n");
}

function python(cwd: string, pin: boolean) {
  put(cwd, CONFIG, read(RUFF, pin ? "upgrade/pin.toml" : "upgrade/before.toml"));
  put(cwd, PIN, pin ? "ruff==0.5.7\n" : "ruff==0.17.6\n");
  const module = read(RUFF, "package.py");
  if (pin) {
    put(cwd, "package.py", module);
    put(cwd, "probe.ipynb", read(RUFF, "upgrade/probe.ipynb"));
    return;
  }
  put(cwd, "probe.py", read(RUFF, "probe.py"));
  put(cwd, ".gitignore", ".aletha/.cache/\nprobe.py\n");
  put(cwd, ".ignore", "probe.py\n");
  git(cwd, "add", "-f", "probe.py");
  for (const dir of [
    "src/build",
    "src/dist",
    "src/out",
    "build/lib",
    "dist",
    "out",
    "node_modules/pkg",
    "src/node_modules/pkg",
  ]) {
    put(cwd, `${dir}/package.py`, module);
  }
}

function rust(cwd: string) {
  put(cwd, "src/lib.rs", read(SARIF, "clippy/probe.rs"));
  put(cwd, ".aletha/ratchet/clippy.toml", read(SARIF, "clippy/clippy.toml"));
  put(cwd, "Cargo.toml", '[package]\nname = "probe"\nversion = "0.1.0"\nedition = "2024"\n');
  put(cwd, "rust-toolchain.toml", '[toolchain]\nchannel = "1.96.1"\ncomponents = ["clippy"]\n');
}

/** Relocate the recorded URIs in each scratch checkout, never in the committed logs. */
function recordings(cwd: string, project: Project) {
  if (project === "eslint") return;
  function relocate(name: string, file: string, prefix: string) {
    const log = read(RUFF, file);
    if (!log.includes(prefix)) throw new Error(`unexpected recording root in ${file}`);
    put(cwd, `${REPLAY}/${name}.sarif`, log.replaceAll(prefix, `${pathToFileURL(cwd).href}/`));
  }
  if (project === "pin") {
    relocate("old", "upgrade/0.5.7.sarif", `${RECORDING}pin/`);
    relocate("new", "upgrade/0.6.0.sarif", `${RECORDING}pin/`);
  } else {
    relocate("old", "upgrade/before.sarif", `${RECORDING}coverage/`);
    relocate("new", "base.sarif", "file:///private/tmp/aletha-ruff-probe/");
  }
  if (project === "mixed") {
    mkdirSync(join(cwd, REPLAY, "exec"));
    copyFileSync(join(SARIF, "clippy/base.sarif"), join(cwd, REPLAY, "exec/clippy.sarif"));
  }
}

/** Only substitute recorded analyzers at the planner input. Keep their real phases and paths. */
function steps(project: Project): SarifStep[] {
  if (project === "eslint") return [];
  const { pip, cargo } = LINT_PRESET_ROWS;
  if (!pip || !cargo) throw new Error("missing lint presets");
  const matches = (file: string, version: string) =>
    `cmp -s ${CONFIG} ${quote(join(RUFF, file))} && printf 'ruff==${version}\\n' | cmp -s - ${PIN}`;
  const pin = project === "pin";
  const before = pin
    ? matches("upgrade/pin.toml", "0.5.7")
    : matches("upgrade/before.toml", "0.17.6");
  const after = pin ? matches("upgrade/pin.toml", "0.6.0") : matches("ruff.toml", "0.17.6");
  const ruff = {
    ...pip.step,
    run: `if ${before}; then cp ${REPLAY}/old.sarif {reports}ruff.sarif; elif ${after}; then cp ${REPLAY}/new.sarif {reports}ruff.sarif; else echo 'no matching Ruff recording' >&2; exit 2; fi`,
  };
  const ast = quote(join(REPO_ROOT, "node_modules/.bin/ast-grep"));
  const own: SarifStep = {
    id: "aletha-rules",
    phase: "static",
    admission: [GATE_CONFIG_PATH],
    run: `${LINES.cli} rules --ast-grep ${ast} --out {reports}aletha-rules.sarif`,
  };
  if (project !== "mixed") return [ruff, own];
  const clippy = {
    ...cargo.step,
    run: `touch ${REPLAY}/exec-started && cp -R ${REPLAY}/exec/. {reports}`,
  };
  return [ruff, clippy, own];
}

/** A normal tracked install before the owner opts in, with its generated gate and first baseline. */
function consumer(root: string, project: Project): Consumer {
  const judge = join(root, "main");
  const eslint = project === "eslint" || project === "mixed";
  const sarifSteps = steps(project);
  const lines = { cli: LINES.cli, ...(eslint ? { eslint: LINES.eslint } : {}), sarifSteps };
  const gate = initialGateConfig({ ...lines, typescript: false });
  const policy = initialPolicy({ repo: "example/consumer" });
  mkdirSync(judge);
  initScratchGit({ cwd: judge, env, quiet: true, branch: "main" });
  put(judge, GATE_CONFIG_PATH, JSON.stringify(gate));
  put(judge, POLICY, JSON.stringify(policy));
  put(judge, ".gitignore", ".aletha/.cache/\n");
  if (eslint) javascript(judge);
  if (project !== "eslint") python(judge, project === "pin");
  if (project === "mixed") rust(judge);
  recordings(judge, project);
  shell(judge, ratchetCommands(lines).init);
  commit(judge, "original judge");
  git(judge, "update-ref", DEFAULT_BASE, "HEAD");
  return { root, project, judge, gate, policy, lines };
}

function checkout(repo: Consumer, name: string, from: string = DEFAULT_BASE) {
  const cwd = join(repo.root, name);
  git(repo.judge, "worktree", "add", "-qb", name, cwd, from);
  recordings(cwd, repo.project);
  return cwd;
}

function merge({ judge }: Consumer, branch: string) {
  git(judge, "merge", "--ff-only", "-q", branch);
  git(judge, "update-ref", DEFAULT_BASE, "HEAD");
}

function gate(repo: Consumer, cwd: string, phase: Phase = "static") {
  const only = repo.project === "mixed" ? "ratchet,ratchet-exec" : "ratchet";
  return runCli(["gate", "run", "--root", cwd, "--only", only, "--phase", phase], {
    cwd: repo.judge,
    env,
  });
}

function tighten(cwd: string) {
  const text = read(cwd, RATCHET_ESLINT_CONFIG_PATH);
  put(cwd, RATCHET_ESLINT_CONFIG_PATH, text.replace('["error", 4]', '["error", 3]'));
}

function optIn({ gate, project, judge, policy }: Consumer) {
  const checks = gate.checks.map((row) => {
    if (row.id !== "ratchet" && row.id !== "ratchet-exec") return row;
    if (!row.run || row.run.includes("--reviewed-upgrade"))
      throw new Error("expected ordinary row");
    const mode =
      row.id === "ratchet-exec" ? "exec+static" : project === "mixed" ? "static+exec" : "static";
    return { ...row, run: `${row.run} --reviewed-upgrade ${mode}` };
  });
  put(judge, GATE_CONFIG_PATH, JSON.stringify({ ...gate, checks }));
  put(
    judge,
    POLICY,
    JSON.stringify({ ...policy, protectedPaths: [...policy.protectedPaths, UPGRADE_PATH] }),
  );
  commit(judge, "S: protect proposal and opt both trusted rows in before widening");
  git(judge, "update-ref", DEFAULT_BASE, "HEAD");
}

/** Independent report runs: all old inputs, then exactly the new inputs of each phase. */
function plan(repo: Consumer) {
  optIn(repo);
  const { project, lines, root } = repo;
  const before = join(root, "before.json");
  shell(checkout(repo, "old"), `${ratchetCommands(lines).init} --baseline ${quote(before)}`);
  const candidate = checkout(repo, "candidate");
  if (project === "eslint") tighten(candidate);
  else if (project === "pin") put(candidate, PIN, "ruff==0.6.0\n");
  else put(candidate, CONFIG, read(RUFF, "ruff.toml"));
  commit(candidate, "candidate: config or pin only");
  const args = [
    "ratchet",
    "plan-upgrade",
    "--base",
    DEFAULT_BASE,
    "--before",
    before,
    "--reason",
    `Review ${project}`,
  ];
  for (const phase of ["static", "exec"] as const) {
    const sarifSteps = lines.sarifSteps.filter((step) => step.phase === phase);
    if (phase === "exec" && !sarifSteps.length) continue;
    const tools = phase === "static" ? lines : { cli: lines.cli };
    const file = join(root, `${phase}.json`);
    shell(candidate, `${ratchetCommands({ ...tools, sarifSteps }).init} --baseline ${quote(file)}`);
    args.push(`--${phase}`, file);
  }
  const result = runCli(args, { cwd: candidate, env });
  if (result.status !== 0) throw new Error(result.output);
  const approval = checkout(repo, "approval");
  put(approval, UPGRADE_PATH, result.stdout);
  commit(approval, "A: proposal only");
  return { candidate, approval, proposal: result.stdout };
}

function consume(repo: Consumer) {
  merge(repo, "approval");
  const cwd = checkout(repo, "consume");
  git(cwd, "cherry-pick", "--no-commit", "candidate");
  rmSync(join(cwd, UPGRADE_PATH));
  commit(cwd, "apply the candidate and remove the proposal");
  const output = shell(
    cwd,
    `${ratchetCommands(repo.lines).update} --apply-upgrade ${DEFAULT_BASE}`,
  );
  commit(cwd, "commit the reviewed baseline");
  return { cwd, output };
}

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(kind: Consumer["project"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aletha-reviewed-")));
  roots.push(root);
  return consumer(root, kind);
}

function green(repo: Consumer, cwd: string, phase: "static" | "exec" = "static") {
  const result = gate(repo, cwd, phase);
  expect(result.status, result.output).toBe(0);
  const row = phase === "static" ? "ratchet" : "ratchet-exec";
  expect(result.stdout).toBe(`✔ ${row}\n\ngate: GREEN\n`);
}

function red(repo: Consumer, cwd: string, reason: string, phase: "static" | "exec" = "static") {
  const result = gate(repo, cwd, phase);
  expect(result.status, result.output).toBe(1);
  expect(result.stdout).toContain(reason);
  expect(result.stdout).toContain(
    phase === "static" ? "gate: RED (ratchet)" : "gate: RED (ratchet-exec)",
  );
}

function baseline(cwd: string): unknown {
  return JSON.parse(read(cwd, BASELINE));
}

/** PR 1 is judged from S before fast-forwarding main. No source or baseline moves with it. */
function proposalOnly(repo: Consumer, path: string) {
  const { candidate, approval, proposal } = plan(repo);
  const diff = (cwd: string) => git(cwd, "diff", "--name-status", DEFAULT_BASE, "HEAD");
  expect(diff(candidate)).toBe(`M\t${path}`);
  expect(diff(approval)).toBe(`A\t${UPGRADE_PATH}`);
  expect(read(approval, UPGRADE_PATH)).toBe(proposal);
  expect(git(approval, "rev-parse", `HEAD:${UPGRADE_PATH}`)).toBe(
    git(approval, "hash-object", "--no-filters", UPGRADE_PATH),
  );
  expect(JSON.parse(proposal)).toMatchObject({
    from: git(approval, "rev-parse", DEFAULT_BASE),
    changes: [{ path, blob: git(candidate, "rev-parse", `HEAD:${path}`) }],
  });
  green(repo, approval);
  if (repo.project === "mixed") green(repo, approval, "exec");
  return { candidate, proposal };
}

function reviewed(repo: Consumer, path: string) {
  const { cwd, output } = consume(repo);
  expect(output).toContain(`reviewed upgrade at ${git(cwd, "rev-parse", DEFAULT_BASE)}:`);
  expect(git(cwd, "diff", "--name-only", DEFAULT_BASE, "HEAD").split("\n").sort()).toEqual(
    [path, UPGRADE_PATH, BASELINE].sort(),
  );
  expect(git(cwd, "status", "--porcelain")).toBe("");
  expect(existsSync(join(cwd, UPGRADE_PATH))).toBe(false);
  return { cwd, output };
}

const source = "src/app.js";
const original = {
  schema: 2,
  counts: { [source]: { "max-params": 1 } },
  values: { [source]: { "max-params": [5] } },
};
const target = {
  schema: 2,
  counts: { [source]: { "max-params": 2 } },
  values: { [source]: { "max-params": [5, 4] } },
};

it("reviewed ESLint threshold: local admission is red at the original judge, the exact approved rise passes", () => {
  const repo = project("eslint");
  const local = checkout(repo, "local");
  expect(baseline(local)).toEqual(original);
  green(repo, local);
  const previous = ".aletha/.cache/previous.json";
  copyFileSync(join(local, ".aletha/.cache/ratchet-eslint.json"), join(local, previous));
  tighten(local);
  red(repo, local, "src/app.js: max-params 2 > 1 allowed");
  shell(local, `${ratchetCommands(repo.lines).update} --admit-from ${previous}`);
  commit(local, "local --admit-from can write, not authorize");
  expect(baseline(local)).toEqual(target);
  red(repo, local, `src/app.js: max-params 2 > 1 allowed on ${DEFAULT_BASE}`);

  const { proposal } = proposalOnly(repo, RATCHET_ESLINT_CONFIG_PATH);
  expect(JSON.parse(proposal)).toHaveProperty("static", target);
  const { cwd, output } = reviewed(repo, RATCHET_ESLINT_CONFIG_PATH);
  expect(output).toContain("admitted src/app.js: max-params 1 → 2; added measurements: 4");
  expect(baseline(cwd)).toEqual(target);
  green(repo, cwd);
  expect(git(cwd, "status", "--porcelain")).toBe("");
});

const ruffConfig = ".aletha/ratchet/ruff.toml";
const probe = {
  "probe.py": {
    "ruff/complex-structure": 1,
    "ruff/too-many-arguments": 1,
    "ruff/too-many-nested-blocks": 1,
    "ruff/too-many-statements": 1,
  },
};
const nested = {
  "src/build/package.py": { "ruff/too-many-arguments": 1 },
  "src/dist/package.py": { "ruff/too-many-arguments": 1 },
  "src/out/package.py": { "ruff/too-many-arguments": 1 },
};

describe("reviewed SARIF upgrade", () => {
  it("replays Ruff 0.17.6 before and after anchoring exclusions on the same tracked tree", () => {
    const repo = project("coverage");
    expect(baseline(repo.judge)).toEqual({ schema: 2, counts: probe, values: {} });
    const { candidate } = proposalOnly(repo, ruffConfig);
    for (const path of ["src/build/package.py", "build/lib/package.py", "probe.py"]) {
      expect(git(candidate, "ls-files", "--error-unmatch", path)).toBe(path);
    }
    red(repo, candidate, "src/build/package.py: ruff/too-many-arguments 1 > 0 allowed");
    const { cwd } = reviewed(repo, ruffConfig);
    expect(baseline(cwd)).toEqual({ schema: 2, counts: { ...probe, ...nested }, values: {} });
    green(repo, cwd);
    const changed = checkout(repo, "wrong-config", "consume");
    put(changed, ruffConfig, read(repo.judge, ruffConfig));
    commit(changed, "omit the approved config");
    red(repo, changed, `${ruffConfig}: expected the approved blob`);
  });

  it("replays the protected pip pin alone: Ruff 0.5.7 to 0.6.0 adds notebook coverage", () => {
    const repo = project("pin");
    const rule = { "ruff/PLR0913": 1 };
    expect(baseline(repo.judge)).toEqual({ schema: 2, counts: { "package.py": rule }, values: {} });
    const { candidate } = proposalOnly(repo, "requirements.txt");
    expect(read(candidate, "requirements.txt")).toBe("ruff==0.6.0\n");
    expect(read(repo.judge, "requirements.txt")).toBe("ruff==0.5.7\n");
    red(repo, candidate, "probe.ipynb: ruff/PLR0913 1 > 0 allowed");
    const { cwd } = reviewed(repo, "requirements.txt");
    expect(baseline(cwd)).toEqual({
      schema: 2,
      counts: { "package.py": rule, "probe.ipynb": rule },
      values: {},
    });
    green(repo, cwd);
  });
});

it("reviewed upgrade across phases: exact independent reports, never a cached or cross-phase substitute", () => {
  const repo = project("mixed");
  const { proposal } = proposalOnly(repo, ruffConfig);
  const clippy = { "src/lib.rs": { "clippy/clippy::too_many_arguments": 2 } };
  expect(JSON.parse(proposal)).toMatchObject({
    static: { counts: { ...original.counts, ...probe, ...nested }, values: original.values },
    exec: { counts: clippy, values: {} },
  });
  const { cwd } = reviewed(repo, ruffConfig);
  expect(baseline(cwd)).toMatchObject({
    counts: { ...original.counts, ...probe, ...nested, ...clippy },
    values: original.values,
  });
  const marker = join(cwd, REPLAY, "exec-started");
  const logs = join(cwd, REPLAY, "exec");
  const execLog = join(logs, "clippy.sarif");
  const cached = join(cwd, ".aletha/.cache/ratchet-clippy/clippy.sarif");
  rmSync(marker); // The all-input writer had to run exec.
  rmSync(cached);
  green(repo, cwd);
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(cached)).toBe(false);
  green(repo, cwd, "exec");
  expect(existsSync(marker)).toBe(true);
  expect(existsSync(cached)).toBe(true);

  // Both substitutions are within the joint allowance. Only exact phase checks catch them.
  const old = join(cwd, REPLAY, "old.sarif");
  copyFileSync(old, join(cwd, REPLAY, "new.sarif"));
  red(repo, cwd, "static reports differ from approval at src/build/package.py");
  rmSync(join(cwd, REPLAY, "new.sarif"));
  red(repo, cwd, "new.sarif");
  expect(existsSync(join(cwd, ".aletha/.cache/ratchet-ruff/ruff.sarif"))).toBe(false);
  green(repo, cwd, "exec");
  copyFileSync(old, execLog);
  red(repo, cwd, "exec reports differ from approval", "exec");

  // A successful copy of an empty directory, then a failing copy. Seed good stale data for both.
  rmSync(execLog);
  copyFileSync(join(repo.judge, REPLAY, "exec/clippy.sarif"), cached);
  red(repo, cwd, "sarif invalid: .aletha/.cache/ratchet-clippy/*.sarif", "exec");
  expect(existsSync(cached)).toBe(false);
  rmSync(logs, { recursive: true });
  copyFileSync(join(repo.judge, REPLAY, "exec/clippy.sarif"), cached);
  red(repo, cwd, "cp:", "exec");
  expect(existsSync(cached)).toBe(false);
});

describe("base judge refuses", () => {
  it("a branch's gate or approval, an extra source edit, padded counts or measurements", () => {
    const repo = project("eslint");
    const { proposal } = proposalOnly(repo, RATCHET_ESLINT_CONFIG_PATH);
    const { cwd } = reviewed(repo, RATCHET_ESLINT_CONFIG_PATH);
    green(repo, cwd);
    function attack(name: string, path: string, text: string, reason: string) {
      const branch = checkout(repo, name, "consume");
      put(branch, path, text);
      commit(branch, name);
      red(repo, branch, reason);
    }
    attack(
      "bypass",
      GATE_CONFIG_PATH,
      JSON.stringify({ schema: 1, checks: [{ id: "ratchet", phase: "static", run: "true" }] }),
      `unexpected edit: "${GATE_CONFIG_PATH}"`,
    );
    attack(
      "self-authorize",
      UPGRADE_PATH,
      proposal.replace("Review eslint", "branch approval"),
      `max-params 2 > 1 allowed on ${DEFAULT_BASE}`,
    );
    attack(
      "source",
      source,
      `${read(cwd, source)}export const unrelated = 1;\n`,
      `unexpected edit: "${source}"`,
    );
    const text = read(cwd, BASELINE);
    attack(
      "count",
      BASELINE,
      text.replace('"max-params": 2', '"max-params": 3').replace("[5, 4]", "[5, 4, 4]"),
      "commit the exact reviewed",
    );
    attack("measurement", BASELINE, text.replace("[5, 4]", "[5, 5]"), "commit the exact reviewed");
  });

  it("ordinary growth and a spent approval even if its exact document is merged again", () => {
    const repo = project("eslint");
    const { proposal } = proposalOnly(repo, RATCHET_ESLINT_CONFIG_PATH);
    const { cwd } = reviewed(repo, RATCHET_ESLINT_CONFIG_PATH);
    green(repo, cwd);
    merge(repo, "consume");
    const growth = checkout(repo, "growth");
    put(growth, source, `${read(growth, source)}export function extra(a,b,c,d) {}\n`);
    commit(growth, "ordinary code growth");
    red(repo, growth, "src/app.js: max-params 3 > 2 allowed");

    // A separately judged rollback makes the old increase meaningful again.
    const rollback = checkout(repo, "rollback");
    git(rollback, "restore", "--source=approval", "--", RATCHET_ESLINT_CONFIG_PATH);
    shell(rollback, ratchetCommands(repo.lines).update);
    commit(rollback, "roll back the threshold and lower its counts");
    green(repo, rollback);
    merge(repo, "rollback");
    const replay = checkout(repo, "replay");
    put(replay, UPGRADE_PATH, proposal);
    commit(replay, "reintroduce the spent proposal alone");
    merge(repo, "replay");
    const again = checkout(repo, "again");
    rmSync(join(again, UPGRADE_PATH));
    git(again, "restore", "--source=consume", "--", RATCHET_ESLINT_CONFIG_PATH, BASELINE);
    commit(again, "try to spend it again");
    red(repo, again, "stale proposal: from must be the immediate first parent");
    const cancel = checkout(repo, "cancel");
    rmSync(join(cancel, UPGRADE_PATH));
    commit(cancel, "cancel without any other change");
    green(repo, cancel);
  });
});
