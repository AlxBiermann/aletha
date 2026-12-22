// Exercise the actual sparse checkout, matrix conditions and shell commands of fixtures.yml.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { ROOT } from "../lib/sh.mjs";
import { evaluate, truthy } from "./workflow-expr.mjs";
import { githubContext } from "./workflow-sim.mjs";
import { parseWorkflowYaml } from "./workflow-yaml.mjs";

export const workflow = parseWorkflowYaml(
  readFileSync(join(ROOT, ".github", "workflows", "fixtures.yml"), "utf8"),
);
const PR = githubContext({ event: "pull_request" });

/** The steps of job `id` that run for a matrix entry of `tool`, every earlier step green. */
export function stepsFor(id, tool) {
  const context = { github: PR, matrix: { tool, fixture: "x" }, needs: {}, steps: {}, env: {} };
  return workflow.jobs[id].steps.filter(
    (step) => step.if === undefined || truthy(evaluate(step.if, context, { success: () => true })),
  );
}

/** The labels of the steps that drive a fixture's generated skill, the last ones of the job. */
export const DRIVE_STEPS = ["pnpm/action-setup", "Generated verify skill"];
export const step = (id, name) => workflow.jobs[id].steps.find((s) => s.name === name);
export const label = (s) => s.name ?? s.uses.split("@")[0];

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-fixtures-")));
  temps.push(dir);
  return dir;
}

function write(root, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

function git(cwd, args, input) {
  const result = spawnSync("git", args, { cwd, env: GIT_ENV, input, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

export const TOOLCHAIN =
  '[toolchain]\nchannel = "1.96.1"\ncomponents = ["clippy"]\nprofile = "minimal"\n';
export const CARGO = {
  "fixtures/reference/rust-web/Cargo.toml": '[workspace]\nmembers = ["crates/*"]\n',
  "fixtures/reference/rust-web/Cargo.lock": "version = 4\n",
  "fixtures/reference/rust-web/rust-toolchain.toml": TOOLCHAIN,
  "fixtures/reference/rust-web/crates/reference-domain/Cargo.toml": '[package]\nname = "d"\n',
  "fixtures/reference/rust-web/smoke.mjs": "",
};
export const JS = {
  "fixtures/reference/vite-react/package.json": "{}\n",
  "fixtures/reference/vite-react/pnpm-workspace.yaml": "packages: []\n",
  "fixtures/reference/vite-react/pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "fixtures/reference/vite-react/smoke.mjs": "",
};
export const PYTHON = {
  "fixtures/reference/python-web/pyproject.toml": '[project]\nname = "p"\n',
  "fixtures/reference/python-web/uv.lock": "version = 1\n",
  "fixtures/reference/python-web/smoke.mjs": "",
};
/** The Android app, with the wrapper's own jar: discovery compares its checksum. */
export const GRADLE = {
  "fixtures/reference/mobile/build.gradle": 'plugins {\n    id "a" version "1"\n}\n',
  "fixtures/reference/mobile/settings.gradle":
    'dependencyResolutionManagement {\n}\nrootProject.name = "a"\n',
  "fixtures/reference/mobile/gradlew": "#!/bin/sh\n",
  "fixtures/reference/mobile/gradle/verification-metadata.xml":
    '<v xmlns="https://schema.gradle.org/dependency-verification"><configuration><verify-metadata>true</verify-metadata></configuration></v>\n',
  "fixtures/reference/mobile/gradle/wrapper/gradle-wrapper.jar": readFileSync(
    join(ROOT, "fixtures/reference/mobile/gradle/wrapper/gradle-wrapper.jar"),
  ),
  "fixtures/reference/mobile/gradle/wrapper/gradle-wrapper.properties": `distributionSha256Sum=${"0a".repeat(32)}\n`,
  "fixtures/reference/mobile/.java-version": "21\n",
  "fixtures/reference/mobile/src/main/AndroidManifest.xml": "<manifest/>\n",
  "fixtures/reference/mobile/smoke.mjs": "",
};
export const ALL = { ...CARGO, ...JS, ...PYTHON };
export const LISTED = [
  { fixture: "python-web", tool: "uv" },
  { fixture: "rust-web", tool: "cargo" },
  { fixture: "vite-react", tool: "pnpm" },
];

/**
 * Commits `files` (a `null` content leaves the path out), `links` (path → target) and
 * `submodules` (gitlink paths) to a scratch repository, narrows it with the workflow's sparse
 * patterns as checkout does, and runs the workflow's discovery script there with the runner's
 * isolated Python.
 */
export function discover(files, links = {}, submodules = []) {
  const repo = temp();
  initScratchGit({ cwd: repo, env: GIT_ENV, quiet: true, branch: "main" });
  write(repo, Object.fromEntries(Object.entries(files).filter(([, content]) => content !== null)));
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    symlinkSync(target, join(repo, path));
  }
  git(repo, ["add", "-A"]);
  for (const path of submodules) {
    git(repo, ["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},${path}`]);
  }
  git(repo, ["commit", "-q", "-m", "fixtures"]);
  const [checkout, list] = workflow.jobs.discover.steps;
  git(repo, ["sparse-checkout", "set", "--no-cone", "--stdin"], checkout.with["sparse-checkout"]);
  const scratch = temp();
  const output = join(scratch, "output");
  writeFileSync(join(scratch, "list.py"), list.run);
  const result = spawnSync("python3", ["-I", join(scratch, "list.py")], {
    cwd: repo,
    env: { ...GIT_ENV, GITHUB_OUTPUT: output },
    encoding: "utf8",
  });
  const written = existsSync(output) ? readFileSync(output, "utf8") : "";
  const fixtures = written.startsWith("fixtures=") ? JSON.parse(written.slice(9)) : null;
  return { code: result.status, out: `${result.stdout}${result.stderr}`, fixtures, repo };
}

/** Writes an executable `name` into `bin` running `body` under bash. */
export function fake(bin, name, body) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/** Run a bash step as Actions does. Fakes log their command, cwd and selected environment. */
export function runFixtureStep({ fixture, files, variables }, script, setup, env = {}) {
  const root = temp();
  const workspace = join(root, "workspace");
  const runnerTemp = join(root, "runner");
  const bin = join(root, "bin");
  mkdirSync(workspace);
  write(workspace, files);
  mkdirSync(runnerTemp);
  mkdirSync(bin);
  const log = join(root, "calls.log");
  const fields = variables.map((name) => `"\${${name}-}"`).join(" ");
  const format = ["%s", "%s", ...variables.map(() => "%s")].join("\\t");
  const record = `printf '${format}\\n' "$(basename "$0") $*" "$PWD" ${fields} >> "${log}"`;
  setup({ bin, runnerTemp, record });
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd: workspace,
    env: {
      PATH: [bin, process.env.PATH ?? ""].join(delimiter),
      HOME: root,
      RUNNER_TEMP: runnerTemp,
      GITHUB_WORKSPACE: workspace,
      FIXTURE: fixture,
      ...env,
    },
    encoding: "utf8",
  });
  const calls = existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t"))
    : [];
  return { code: result.status, out: `${result.stdout}${result.stderr}`, calls, workspace, root };
}
