// The Cargo route of .github/workflows/fixtures.yml (#853), offline. Workflows run only after
// merge, and the Rust fixture arrives later (#846), so this test runs the workflow's own scripts:
// discovery against scratch Git repositories through the workflow's sparse patterns, and the
// smoke, audit and install steps with fake `rustc`, `cargo`, `node`, `curl` and `cargo-audit`
// whose exit codes and output it controls.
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
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { ROOT } from "../lib/sh.mjs";
import { evaluate, truthy } from "./workflow-expr.mjs";
import { githubContext } from "./workflow-sim.mjs";
import { parseWorkflowYaml } from "./workflow-yaml.mjs";

const workflow = parseWorkflowYaml(
  readFileSync(join(ROOT, ".github", "workflows", "fixtures.yml"), "utf8"),
);
const PR = githubContext({ event: "pull_request" });
const RUST_SETUP = "actions-rust-lang/setup-rust-toolchain@";

/** The steps of job `id` that run for a matrix entry of `tool`, every earlier step green. */
function stepsFor(id, tool) {
  const context = { github: PR, matrix: { tool, fixture: "x" }, needs: {}, steps: {}, env: {} };
  return workflow.jobs[id].steps.filter(
    (step) => step.if === undefined || truthy(evaluate(step.if, context, { success: () => true })),
  );
}

const step = (id, name) => workflow.jobs[id].steps.find((s) => s.name === name);
const label = (s) => s.name ?? s.uses.split("@")[0];

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-fixtures-cargo-")));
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

const TOOLCHAIN = '[toolchain]\nchannel = "1.96.1"\ncomponents = ["clippy"]\nprofile = "minimal"\n';
const CARGO = {
  "fixtures/reference/rust-web/Cargo.toml": '[workspace]\nmembers = ["crates/*"]\n',
  "fixtures/reference/rust-web/Cargo.lock": "version = 4\n",
  "fixtures/reference/rust-web/rust-toolchain.toml": TOOLCHAIN,
  "fixtures/reference/rust-web/crates/reference-domain/Cargo.toml": '[package]\nname = "d"\n',
  "fixtures/reference/rust-web/smoke.mjs": "",
};
const JS = {
  "fixtures/reference/vite-react/package.json": "{}\n",
  "fixtures/reference/vite-react/pnpm-workspace.yaml": "packages: []\n",
  "fixtures/reference/vite-react/pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "fixtures/reference/vite-react/smoke.mjs": "",
};
const PYTHON = {
  "fixtures/reference/python-web/pyproject.toml": '[project]\nname = "p"\n',
  "fixtures/reference/python-web/uv.lock": "version = 1\n",
  "fixtures/reference/python-web/smoke.mjs": "",
};
const ALL = { ...CARGO, ...JS, ...PYTHON };
const LISTED = [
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
function discover(files, links = {}, submodules = []) {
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

const INCOMPLETE = "::error::rust-web needs exactly one complete fixture project";
const CONFIG = "::error::rust-web: no rust-toolchain file and no .cargo folder in or above";
const UNPINNED = "::error::rust-web: rust-toolchain.toml must hold only [toolchain]";
const WORKSPACE = "::error::rust-web: Cargo.toml must have a [workspace] table";
const LINKED = "::error::reference fixtures cannot contain symlinks or submodules";
const RUST = "fixtures/reference/rust-web";

describe("Cargo discovery", () => {
  it("lists complete Cargo, JS and Python projects from the sparse checkout", () => {
    const { code, out, fixtures, repo } = discover(ALL);
    expect(code, out).toBe(0);
    expect(fixtures).toEqual(LISTED);
    // The sparse checkout holds the project files, not the sources or member manifests.
    expect(existsSync(join(repo, RUST, "rust-toolchain.toml"))).toBe(true);
    expect(existsSync(join(repo, RUST, "smoke.mjs"))).toBe(false);
    expect(existsSync(join(repo, RUST, "crates"))).toBe(false);
  });

  it("keeps JS and Python fixtures listed with a .cargo folder at the root and no Cargo fixture", () => {
    const { code, out, fixtures } = discover({ ...JS, ...PYTHON, ".cargo/config.toml": "" });
    expect(code, out).toBe(0);
    expect(fixtures).toEqual([LISTED[0], LISTED[2]]);
  });

  it.each([
    ["a missing Cargo.lock", { [`${RUST}/Cargo.lock`]: null }, INCOMPLETE],
    ["a missing rust-toolchain.toml", { [`${RUST}/rust-toolchain.toml`]: null }, INCOMPLETE],
    ["a missing Cargo.toml", { [`${RUST}/Cargo.toml`]: null }, INCOMPLETE],
    [
      "Cargo mixed with uv",
      { [`${RUST}/pyproject.toml`]: "", [`${RUST}/uv.lock`]: "" },
      INCOMPLETE,
    ],
    ["Cargo mixed with a package.json", { [`${RUST}/package.json`]: "{}" }, INCOMPLETE],
    [
      "a folder in place of Cargo.lock",
      { [`${RUST}/Cargo.lock`]: null, [`${RUST}/Cargo.lock/x`]: "" },
      INCOMPLETE,
    ],
    [
      "a member of a workspace above",
      { [`${RUST}/Cargo.toml`]: '[package]\nname = "w"\n', "Cargo.toml": "[workspace]\n" },
      WORKSPACE,
    ],
    [
      "a package.workspace pointing elsewhere",
      { [`${RUST}/Cargo.toml`]: '[workspace]\n[package]\nname = "w"\nworkspace = "../.."\n' },
      WORKSPACE,
    ],
    ["a Cargo.toml that is not TOML", { [`${RUST}/Cargo.toml`]: "[workspace\n" }, WORKSPACE],
    [
      "a tracked app without project files",
      {
        [`${RUST}/Cargo.toml`]: null,
        [`${RUST}/Cargo.lock`]: null,
        [`${RUST}/rust-toolchain.toml`]: null,
      },
      INCOMPLETE,
    ],
    ["a legacy rust-toolchain file", { [`${RUST}/rust-toolchain`]: "stable\n" }, CONFIG],
    ["Cargo config in the fixture", { [`${RUST}/.cargo/config.toml`]: "" }, CONFIG],
    ["Cargo config in a member", { [`${RUST}/crates/x/.cargo/config`]: "" }, CONFIG],
    ["Cargo config at the root", { ".cargo/config.toml": "" }, CONFIG],
    ["Cargo config above the fixtures", { "fixtures/.cargo/config.toml": "" }, CONFIG],
    ["a floating channel", { [`${RUST}/rust-toolchain.toml`]: toolchain('"stable"') }, UNPINNED],
    ["a nightly channel", { [`${RUST}/rust-toolchain.toml`]: toolchain('"nightly"') }, UNPINNED],
    ["a two-part channel", { [`${RUST}/rust-toolchain.toml`]: toolchain('"1.96"') }, UNPINNED],
    [
      "a custom toolchain path",
      { [`${RUST}/rust-toolchain.toml`]: `${TOOLCHAIN}path = "./bin"\n` },
      UNPINNED,
    ],
    [
      "no clippy",
      { [`${RUST}/rust-toolchain.toml`]: '[toolchain]\nchannel = "1.96.1"\n' },
      UNPINNED,
    ],
    ["a second table", { [`${RUST}/rust-toolchain.toml`]: `${TOOLCHAIN}[other]\n` }, UNPINNED],
    ["a file that is not TOML", { [`${RUST}/rust-toolchain.toml`]: "1.96.1\n" }, UNPINNED],
  ])("refuses %s", (_, change, message) => {
    const { code, out, fixtures } = discover({ ...ALL, ...change });
    expect(out).toContain(message);
    expect(code).toBe(1);
    expect(fixtures).toBeNull();
  });

  it.each([
    ["Cargo.lock", "../vite-react/pnpm-lock.yaml"],
    ["rust-toolchain.toml", "../python-web/uv.lock"],
    ["Cargo.toml", "crates/reference-domain/Cargo.toml"],
  ])("refuses a symlink substituted for %s", (name, target) => {
    const { code, out, fixtures } = discover(
      { ...ALL, [`${RUST}/${name}`]: null },
      { [`${RUST}/${name}`]: target },
    );
    expect(out).toContain(LINKED);
    expect(code).toBe(1);
    expect(fixtures).toBeNull();
  });

  it.each([".cargo", "fixtures/.cargo"])("refuses a symlink at %s", (path) => {
    const { code, out, fixtures } = discover(
      { ...ALL, "elsewhere/config.toml": "[build]\nrustc-wrapper = 'x'\n" },
      { [path]: path === ".cargo" ? "elsewhere" : "../elsewhere" },
    );
    expect(out).toContain(CONFIG);
    expect(code).toBe(1);
    expect(fixtures).toBeNull();
  });

  it("refuses a submodule in place of Cargo.lock", () => {
    const { code, out } = discover({ ...ALL, [`${RUST}/Cargo.lock`]: null }, {}, [
      `${RUST}/Cargo.lock`,
    ]);
    expect(out).toContain(LINKED);
    expect(code).toBe(1);
  });

  it("refuses a symlink substituted for the whole fixture folder", () => {
    const outside = Object.fromEntries(
      Object.entries(CARGO).map(([path, content]) => [path.replace(RUST, "elsewhere"), content]),
    );
    const { code, out } = discover({ ...JS, ...outside }, { [RUST]: "../../elsewhere" });
    expect(out).toContain(LINKED);
    expect(code).toBe(1);
  });
});

function toolchain(channel) {
  return `[toolchain]\nchannel = ${channel}\ncomponents = ["clippy"]\n`;
}

/** Writes an executable `name` into `bin` running `body` under bash. */
function fake(bin, name, body) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/**
 * Runs step `script` as Actions runs `shell: bash` (`-eo pipefail`) in a workspace holding the
 * fixture `rust-web`, with `RUNNER_TEMP` and `bin` (first on PATH) in a temp folder. Every fake
 * appends `<name> <args>`, its cwd, `CARGO_HOME` and `CARGO_TARGET_DIR`, tab-separated, to a log.
 */
function runStep(script, setup, env = {}) {
  const root = temp();
  const workspace = join(root, "workspace");
  const runnerTemp = join(root, "runner");
  const bin = join(root, "bin");
  write(workspace, { [`${RUST}/rust-toolchain.toml`]: TOOLCHAIN, [`${RUST}/Cargo.lock`]: "" });
  mkdirSync(runnerTemp);
  mkdirSync(bin);
  const log = join(root, "calls.log");
  const record = `printf '%s\\t%s\\t%s\\t%s\\n' "$(basename "$0") $*" "$PWD" "\${CARGO_HOME-}" "\${CARGO_TARGET_DIR-}" >> "${log}"`;
  setup({ bin, runnerTemp, record });
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd: workspace,
    env: {
      PATH: [bin, dirname(process.execPath), process.env.PATH ?? ""].join(delimiter),
      HOME: root,
      RUNNER_TEMP: runnerTemp,
      GITHUB_WORKSPACE: workspace,
      FIXTURE: "rust-web",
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

/** The smoke step for TOOL=cargo with fake `rustc`, `cargo` and `node`. */
function smoke({
  rustc = "rustc 1.96.1 (abc 2026-11-01)",
  clippy = 0,
  build = 0,
  lines,
  exit = 0,
}) {
  const script = step("fixtures", "Smoke").run;
  const printed = lines.map((line) => `echo '${line}'`).join("\n");
  return runStep(
    script,
    ({ bin, record }) => {
      fake(bin, "rustc", `${record}\necho '${rustc}'`);
      fake(
        bin,
        "cargo",
        `${record}\n[[ "$1" == clippy ]] && exit ${clippy}\n[[ "$1" == build ]] && exit ${build}\nexit 0`,
      );
      fake(bin, "node", `${record}\n${printed}\nexit ${exit}`);
    },
    { TOOL: "cargo", CI: "1" },
  );
}

/** The cargo audit step with a fake cargo-audit that prints `report` and exits `status`. */
function audit(report, status) {
  return runStep(step("audit", "cargo audit").run, ({ runnerTemp, record }) => {
    const dir = join(runnerTemp, "cargo-audit");
    writeFileSync(join(runnerTemp, "report"), report);
    fake(dir, "cargo-audit", `${record}\ncat "${join(runnerTemp, "report")}"\nexit ${status}`);
  });
}

const advisory = (id, name) => ({
  advisory: { id, title: `${id} title` },
  package: { name, version: "1.0.0" },
});
const report = (list) =>
  JSON.stringify({ vulnerabilities: { found: list.length > 0, count: list.length, list } });

describe("Cargo jobs", () => {
  it("sets up the toolchain from the fixture's rust-toolchain.toml, uncached, only for Cargo", () => {
    const setups = workflow.jobs.fixtures.steps.filter((s) => s.uses?.startsWith(RUST_SETUP));
    expect(setups).toHaveLength(1);
    expect(setups[0].if).toBe("matrix.tool == 'cargo'");
    // No `toolchain` input: the action would install that one and `rustup override set` it.
    expect(setups[0].with).toEqual({
      "rust-src-dir": "fixtures/reference/${{ matrix.fixture }}",
      cache: "false",
      matcher: "false",
    });
    const audits = workflow.jobs.audit.steps.filter((s) => s.uses?.startsWith(RUST_SETUP));
    expect(audits).toEqual([]);
  });

  it("keeps the JS and Python steps and adds the Cargo ones beside them", () => {
    expect(stepsFor("fixtures", "pnpm").map(label)).toEqual([
      "actions/checkout",
      "pnpm/action-setup",
      "actions/setup-node",
      "Install",
      "Allow unprivileged user namespaces",
      "Smoke",
    ]);
    expect(stepsFor("fixtures", "uv").map(label)).toEqual([
      "actions/checkout",
      "astral-sh/setup-uv",
      "actions/setup-node",
      "Smoke",
    ]);
    expect(stepsFor("fixtures", "cargo").map(label)).toEqual([
      "actions/checkout",
      "actions-rust-lang/setup-rust-toolchain",
      "actions/setup-node",
      "Smoke",
    ]);
    expect(stepsFor("audit", "pnpm").map(label)).toEqual([
      "actions/checkout",
      "pnpm/action-setup",
      "actions/setup-node",
      "pnpm audit",
    ]);
    expect(stepsFor("audit", "uv").map(label)).toEqual([
      "actions/checkout",
      "astral-sh/setup-uv",
      "uv audit",
    ]);
    expect(stepsFor("audit", "cargo").map(label)).toEqual([
      "actions/checkout",
      "Install cargo-audit",
      "cargo audit",
    ]);
  });

  it("builds locked in the fixture before the smoke, with Cargo's home and output in RUNNER_TEMP", () => {
    const { code, out, calls, workspace, root } = smoke({
      lines: ["started", "smoke ok: rust-web"],
    });
    expect(code, out).toBe(0);
    expect(calls.map(([command]) => command)).toEqual([
      "rustc --version",
      "cargo clippy --version",
      "cargo build --locked",
      "node smoke.mjs",
    ]);
    const [, , home, target] = calls[2];
    for (const [, cwd, cargoHome, targetDir] of calls) {
      expect(cwd).toBe(join(workspace, RUST));
      expect([cargoHome, targetDir]).toEqual([home, target]);
    }
    expect(home.startsWith(join(root, "runner", "cargo."))).toBe(true);
    expect(dirname(target)).toBe(dirname(home));
  });

  it.each([
    ["a failed build", { build: 101, lines: ["smoke ok: rust-web"] }, "", false],
    ["a toolchain without clippy", { clippy: 1, lines: ["smoke ok: rust-web"] }, "", false],
    ["a failed smoke", { lines: ["smoke ok: rust-web"], exit: 1 }, "", true],
    [
      "a wrong last line",
      { lines: ["smoke ok: rust-web", "trailing"] },
      "::error::the smoke of rust-web did not end with 'smoke ok: rust-web'",
      true,
    ],
    [
      "another fixture's line",
      { lines: ["smoke ok: rust-web-2"] },
      "::error::the smoke of rust-web did not end",
      true,
    ],
    [
      "a toolchain other than the pinned one",
      { rustc: "rustc 1.97.0 (def 2026-12-01)", lines: ["smoke ok: rust-web"] },
      "::error::rustc is not the 1.96.1 that rust-toolchain.toml of rust-web pins",
      false,
    ],
  ])("is red on %s", (_, options, message, smoked) => {
    const { code, out, calls } = smoke(options);
    expect(code).not.toBe(0);
    expect(out).toContain(message);
    expect(calls.some(([command]) => command === "node smoke.mjs")).toBe(smoked);
  });

  it("audits the lockfile from outside the checkout with a fresh Cargo home", () => {
    const { code, out, calls, workspace, root } = audit(report([]), 0);
    expect(code, out).toBe(0);
    expect(out).toContain("fixture rust-web: cargo audit found no vulnerability");
    const [[command, cwd, home]] = calls;
    expect(command).toBe(`cargo-audit audit --file ${join(workspace, RUST, "Cargo.lock")} --json`);
    expect(cwd.startsWith(join(root, "runner", "cargo-audit."))).toBe(true);
    expect(home).toBe(join(cwd, "home"));
  });

  it("is red with each advisory on a finding", () => {
    const findings = report([advisory("RUSTSEC-2021-0003", "smallvec"), advisory("X-1", "y")]);
    for (const status of [1, 0]) {
      const { code, out } = audit(findings, status);
      expect(code).toBe(1);
      expect(out).toContain("RUSTSEC-2021-0003 smallvec 1.0.0: RUSTSEC-2021-0003 title");
      expect(out).toContain("::error::fixture rust-web: cargo audit reports 2 vulnerabilities");
    }
  });

  it.each([
    ["an unreachable advisory database", "", 1, "exited 1 without a report"],
    ["no report on exit 0", "", 0, "exited 0 without a report"],
    ["a report that is not JSON", "error: stale database", 1, "exited 1 without a report"],
    ["a report without findings on a failure", report([]), 2, "exited 2 without a report"],
    ["a finding without its list", '{"vulnerabilities":{"found":true,"list":[]}}', 1, "exited 1"],
  ])("is red without a finding on %s", (_, printed, status, message) => {
    const { code, out } = audit(printed, status);
    expect(code).toBe(1);
    expect(out).toContain(`::error::fixture rust-web: cargo audit ${message}`);
    expect(out).not.toContain("vulnerabilities;");
  });

  it("installs cargo-audit only when the download has the pinned checksum", () => {
    const install = step("audit", "Install cargo-audit");
    expect(install.env.URL).toMatch(
      /^https:\/\/github\.com\/rustsec\/rustsec\/releases\/download\/cargo-audit%2Fv0\.23\.0\//,
    );
    expect(install.env.SHA256).toMatch(/^[0-9a-f]{64}$/);
    const { code, out, calls, root } = runStep(
      install.run,
      ({ bin, record }) =>
        fake(bin, "curl", `${record}\nwhile [[ "$1" != -o ]]; do shift; done\necho evil > "$2"`),
      install.env,
    );
    expect(code).toBe(1);
    expect(out).toContain(`::error::cargo-audit.tgz has sha256 `);
    expect(out).toContain(`not the pinned ${install.env.SHA256}`);
    expect(calls[0][0]).toContain(`--proto =https --tlsv1.2 -fsSL --retry 3 -o cargo-audit.tgz`);
    expect(existsSync(join(root, "runner", "cargo-audit", "cargo-audit"))).toBe(false);
  });

  it("gives no Cargo step a token, secret or pull-request text in its script", () => {
    for (const s of [...stepsFor("fixtures", "cargo"), ...stepsFor("audit", "cargo")]) {
      const text = JSON.stringify(s);
      expect(text, label(s)).not.toMatch(
        /github\.token|secrets\.|github\.event\.pull_request\.(?!head\.sha)/,
      );
      expect(s.run ?? "", label(s)).not.toContain("${{");
    }
    expect(workflow.permissions).toEqual({ contents: "read" });
  });
});
