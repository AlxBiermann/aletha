import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { gatePlanFixture, initScratchGit, runCli } from "../testing/index.ts";

const { LINES, REPO_ROOT, quote } = gatePlanFixture;
const SARIF = join(REPO_ROOT, "fixtures/sarif");
const RUFF = join(SARIF, "ruff");
const RECORDING = "file:///private/tmp/aletha-ruff-upgrade-1060/";
const POLICY = ".aletha/policy.json";
export const BASELINE = ".aletha/baseline.json";
export const REPLAY = ".aletha/.cache/recordings";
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

export interface Consumer {
  root: string;
  project: Project;
  judge: string;
  gate: InitialGateConfig;
  policy: Policy;
  lines: RatchetCommandLines & { sarifSteps: SarifStep[] };
}

export function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
}

export function commit(cwd: string, message: string) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", message);
}

export function read(cwd: string, path: string) {
  return readFileSync(join(cwd, path), "utf8");
}

export function put(cwd: string, path: string, content: string) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

export function shell(cwd: string, command: string) {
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
export function consumer(root: string, project: Project): Consumer {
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

export function checkout(repo: Consumer, name: string, from: string = DEFAULT_BASE) {
  const cwd = join(repo.root, name);
  git(repo.judge, "worktree", "add", "-qb", name, cwd, from);
  recordings(cwd, repo.project);
  return cwd;
}

export function merge({ judge }: Consumer, branch: string) {
  git(judge, "merge", "--ff-only", "-q", branch);
  git(judge, "update-ref", DEFAULT_BASE, "HEAD");
}

export function gate(repo: Consumer, cwd: string, phase: Phase = "static") {
  const only = repo.project === "mixed" ? "ratchet,ratchet-exec" : "ratchet";
  return runCli(["gate", "run", "--root", cwd, "--only", only, "--phase", phase], {
    cwd: repo.judge,
    env,
  });
}

export function tighten(cwd: string) {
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
export function plan(repo: Consumer) {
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

export function consume(repo: Consumer) {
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
