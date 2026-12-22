// The Cargo route of .github/workflows/fixtures.yml (#853), offline. Workflows run only after
// merge, and the Rust fixture arrives later (#846), so this test runs the workflow's own scripts:
// discovery against scratch Git repositories through the workflow's sparse patterns, and the
// smoke, audit and install steps with fake `rustc`, `cargo`, `node`, `curl` and `cargo-audit`
// whose exit codes and output it controls.
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL,
  CARGO,
  DRIVE_STEPS,
  JS,
  LISTED,
  PYTHON,
  TOOLCHAIN,
  discover,
  fake,
  label,
  runFixtureStep,
  step,
  stepsFor,
  workflow,
} from "./fixtures-workflow.mjs";

const RUST_SETUP = "actions-rust-lang/setup-rust-toolchain@";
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

function runStep(script, setup, env) {
  return runFixtureStep(
    {
      fixture: "rust-web",
      files: { [`${RUST}/rust-toolchain.toml`]: TOOLCHAIN, [`${RUST}/Cargo.lock`]: "" },
      variables: ["CARGO_HOME", "CARGO_TARGET_DIR"],
    },
    script,
    setup,
    env,
  );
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
      DRIVE_STEPS[1],
    ]);
    expect(stepsFor("fixtures", "uv").map(label)).toEqual([
      "actions/checkout",
      "astral-sh/setup-uv",
      "actions/setup-node",
      "Smoke",
      ...DRIVE_STEPS,
    ]);
    expect(stepsFor("fixtures", "cargo").map(label)).toEqual([
      "actions/checkout",
      "actions-rust-lang/setup-rust-toolchain",
      "actions/setup-node",
      "Smoke",
      ...DRIVE_STEPS,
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
