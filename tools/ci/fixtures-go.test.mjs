// Exercise the real workflow offline: no Go installation, module downloads or advisory service.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL,
  DRIVE_STEPS,
  LISTED,
  discover,
  fake,
  label,
  runFixtureStep,
  step,
  stepsFor,
  workflow,
} from "./fixtures-workflow.mjs";

const GO = "fixtures/reference/go-web";
const MOD = `${GO}/go.mod`;
const SUM = `${GO}/go.sum`;
const files = {
  [MOD]: "module example.com/app\n\ngo 1.26.0\n\ntool example.com/lint/cmd/lint\n",
  [SUM]: "example.com/lint v1.0.0 h1:archive\nexample.com/lint v1.0.0/go.mod h1:manifest\n",
  [`${GO}/cmd/web/main.go`]: "package main\n",
  [`${GO}/smoke.mjs`]: "",
};
const projects = { ...ALL, ...files };
const incomplete = "needs exactly one complete fixture project";
const linked = "reference fixtures cannot contain symlinks or submodules";

function refused({ code, out, fixtures }, message) {
  expect(code, out).toBe(1);
  expect(out).toContain(message);
  expect(fixtures).toBeNull();
}

describe("Go discovery", () => {
  it("lists all four stacks through the actual sparse checkout, without app sources", () => {
    const [checkout, list] = workflow.jobs.discover.steps;
    expect(checkout.with["sparse-checkout-cone-mode"]).toBe("false");
    expect(list.shell).toBe("python3 -I {0}");
    const { code, out, fixtures, repo } = discover(projects);
    expect(code, out).toBe(0);
    expect(fixtures).toEqual([{ fixture: "go-web", tool: "go" }, ...LISTED]);
    expect(existsSync(join(repo, MOD))).toBe(true);
    expect(existsSync(join(repo, SUM))).toBe(true);
    expect(existsSync(join(repo, GO, "cmd"))).toBe(false);
  });

  it.each([
    ["missing go.sum", { [SUM]: null }],
    ["missing go.mod", { [MOD]: null }],
    ["no project in a tracked folder", { [MOD]: null, [SUM]: null }],
    ["a directory for go.sum", { [SUM]: null, [`${SUM}/x`]: "" }],
    ["a partial JS project", { [`${GO}/package.json`]: "{}" }],
    ["a complete Python project", { [`${GO}/pyproject.toml`]: "", [`${GO}/uv.lock`]: "" }],
    ["a Cargo manifest", { [`${GO}/Cargo.toml`]: "" }],
    ["a stray go.sum beside Cargo", { "fixtures/reference/rust-web/go.sum": "" }],
    ["a go.mod directory beside JS", { "fixtures/reference/vite-react/go.mod/x": "" }],
  ])("rejects %s without falling back to another stack", (_, change) => {
    refused(discover({ ...projects, ...change }), incomplete);
  });

  it("refuses an implicit runner version and nested modules outside the audit", () => {
    refused(
      discover({ ...files, [MOD]: "module example.com/app\n" }),
      "must specify the Go version",
    );
    refused(discover({ ...files, [`${GO}/cmd/go.mod`]: files[MOD] }), "nested Go modules");
  });

  it.each([MOD, SUM])("rejects a symlink or gitlink in place of %s", (path) => {
    const rest = { ...projects, [path]: null };
    refused(discover(rest, { [path]: "../python-web/uv.lock" }), linked);
    refused(discover(rest, {}, [path]), linked);
  });

  it("rejects links the sparse checkout hides, including an entire fixture", () => {
    refused(discover(ALL, { [GO]: "rust-web" }), linked);
    refused(discover(projects, { [`${GO}/tool`]: "../vite-react" }), linked);
  });
});

const go = {
  fixture: "go-web",
  files: { ...files, "go.work": "use ./elsewhere", [`${GO}/vendor/modules.txt`]: "untrusted" },
  variables: [
    "GOMODCACHE",
    "GOCACHE",
    "GOWORK",
    "GOTOOLCHAIN",
    "GOENV",
    "GOAUTH",
    "GOFLAGS",
    "GOBIN",
  ],
};
const ambient = { GOWORK: "/other/go.work", GOTOOLCHAIN: "auto", GOENV: "/other/goenv" };
const clean = "No vulnerabilities found.";

const moduleInfo = {
  Path: "example.com/lint",
  Version: "v1.0.0",
  Sum: "h1:archive",
  GoModSum: "h1:manifest",
};
const downloaded = (info) => `echo '${JSON.stringify(info)}'`;

function smoke({
  download = downloaded(moduleInfo),
  output = "smoke ok: go-web",
  status = 0,
} = {}) {
  return runFixtureStep(
    go,
    step("fixtures", "Smoke").run,
    ({ bin, record }) => {
      fake(bin, "go", `${record}\n${download}`);
      fake(bin, "node", `${record}\nprintf '%s\\n' "$OUTPUT"\nexit ${status}`);
    },
    { ...ambient, TOOL: "go", CI: "1", OUTPUT: output },
  );
}

function audit({ install = 0, manifest = {}, report = clean, status = 0, missing = false } = {}) {
  return runFixtureStep(
    go,
    step("audit", "Go audit").run,
    ({ bin, runnerTemp, record }) => {
      // A scanner already on PATH must never substitute for the one installed by the job.
      fake(bin, "govulncheck", `echo '${clean}'`);
      fake(runnerTemp, "scanner", `${record}\nprintf '%s\\n' "$REPORT"\nexit ${status}`);
      fake(
        bin,
        "go",
        `${record}
case "$1" in
  install)
    [[ ${install} == 0 ]] || exit ${install}
    ${missing ? "exit 0" : 'mkdir -p "$GOBIN" && cp "$RUNNER_TEMP/scanner" "$GOBIN/govulncheck"'} ;;
  -C) printf '%s\\n' "$MANIFEST" ;;
  *) exit 99 ;;
esac`,
      );
    },
    { ...ambient, MANIFEST: JSON.stringify(manifest), REPORT: report },
  );
}

function expectIsolation({ calls, root }, prefix) {
  const work = dirname(calls[0][2]);
  expect(work.startsWith(join(root, "runner", prefix))).toBe(true);
  for (const [, , modules, build, workspace, toolchain, config, auth] of calls) {
    expect([modules, build]).toEqual([join(work, "modules"), join(work, "build")]);
    expect([workspace, toolchain, config, auth]).toEqual(["off", "local", "off", "off"]);
  }
  return work;
}

describe("Go jobs", () => {
  it.each([
    [
      "fixtures",
      ["actions/checkout", "actions/setup-go", "actions/setup-node", "Smoke", ...DRIVE_STEPS],
    ],
    ["audit", ["actions/checkout", "actions/setup-go", "Go audit"]],
  ])("routes %s to the pinned Go toolchain without credentials or a shared cache", (id, names) => {
    const steps = stepsFor(id, "go");
    expect(steps.map(label)).toEqual(names);
    expect(workflow.jobs[id]["timeout-minutes"]).toBe("10");
    expect(workflow.jobs[id].strategy.matrix.include).toBe(
      "${{ fromJSON(needs.discover.outputs.fixtures) }}",
    );
    expect(steps[1].uses).toBe("actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5");
    expect(steps[1].with).toEqual({
      "go-version-file": "fixtures/reference/${{ matrix.fixture }}/go.mod",
      cache: "false",
      token: "",
    });
    expect(steps[1].env).toEqual({ GOWORK: "off", GOTOOLCHAIN: "local", GOENV: "off" });
    expect(steps.at(-1).env.FIXTURE).toBe("${{ matrix.fixture }}");
    expect(steps.at(-1).shell).toBe("bash");
    expect(step("fixtures", "Smoke").env.TOOL).toBe("${{ matrix.tool }}");
    expect(workflow.permissions).toEqual({ contents: "read" });
    for (const s of [workflow.jobs.discover.steps[0], ...steps]) {
      if (label(s) === "actions/checkout") expect(s.with["persist-credentials"]).toBe("false");
      if (label(s) === "actions/setup-node") expect(s.with.token).toBe("");
      expect(JSON.stringify(s)).not.toMatch(
        /github\.token|secrets\.|github\.event\.pull_request\.(?!head\.sha)/,
      );
      expect(s.run ?? "").not.toContain("${{");
    }
  });

  it("downloads in the fixture before smoke, sharing fresh, isolated caches", () => {
    const result = smoke();
    const { code, out, calls, workspace } = result;
    expect(code, out).toBe(0);
    expect(calls.map(([cmd]) => cmd)).toEqual(["go mod download -json", "node smoke.mjs"]);
    expectIsolation(result, "go.");
    for (const call of calls) {
      expect(call[1]).toBe(join(workspace, GO));
      expect(call[8]).toBe("-mod=readonly");
    }
  });

  it.each([
    ["failed download", "exit 7", 7, ""],
    ["missing checksum silently filled in", "echo checksum >> go.sum", 1, "changed go.sum"],
    ["amended module", "echo '// new' >> go.mod", 1, "changed go.mod"],
    ["deleted checksums", "rm go.sum", 1, "changed go.sum"],
    ["linked module", "mv go.mod other && ln -s other go.mod", 1, "changed go.mod"],
  ])("stops before smoke on %s", (_, download, status, message) => {
    const { code, out, calls } = smoke({ download });
    expect(code, out).toBe(status);
    expect(out).toContain(message);
    expect(calls.map(([cmd]) => cmd)).toEqual(["go mod download -json"]);
  });

  it.each([
    [
      { ...moduleInfo, Sum: "h1:missing" },
      "missing go.sum entry: example.com/lint v1.0.0 h1:missing",
    ],
    [
      { ...moduleInfo, GoModSum: "h1:other" },
      "missing go.sum entry: example.com/lint v1.0.0/go.mod h1:other",
    ],
    [{ Error: "could not download" }, "could not download"],
  ])("rejects a bad download even when Go leaves both files intact: %j", (info, message) => {
    const { code, out, calls } = smoke({
      download: `${downloaded(moduleInfo)}\n${downloaded(info)}`,
    });
    expect(code, out).not.toBe(0);
    expect(out).toContain(message);
    expect(calls.map(([cmd]) => cmd)).toEqual(["go mod download -json"]);
  });

  it.each([
    ["smoke ok: go-web", 9, 9],
    ["smoke ok: go-web\ntrailing", 0, 1],
    ["smoke ok: go-web-2", 0, 1],
  ])("rejects smoke output %j with status %i", (output, status, expected) => {
    const { code, out, calls } = smoke({ output, status });
    expect(code, out).toBe(expected);
    expect(calls.at(-1)[0]).toBe("node smoke.mjs");
    if (!status) expect(out).toContain("did not end with 'smoke ok: go-web'");
  });

  it("installs outside the PR and audits imports of both the app and its Go tools", () => {
    const result = audit({ manifest: { Tool: [{ Path: "example.com/lint/cmd/lint" }] } });
    const { code, out, calls, workspace } = result;
    expect(code, out).toBe(0);
    expect(out).toContain(clean);
    const work = expectIsolation(result, "go-audit.");
    const dir = join(workspace, GO);
    expect(calls.map(([cmd]) => cmd)).toEqual([
      "go install golang.org/x/vuln/cmd/govulncheck@v1.11.0",
      `go -C ${dir} mod edit -json`,
      `govulncheck -C ${dir} -scan=package ./... tool`,
    ]);
    for (const call of calls) {
      expect(call[1]).toBe(work);
      expect(call[9]).toBe(join(work, "bin"));
    }
    expect(calls[2][8]).toBe("-mod=readonly");
  });

  it.each([{ Replace: [{ New: { Path: "../outside" } }] }, { Ignore: [{ Path: "./cmd" }] }])(
    "refuses module directives that could hide dependencies: %j",
    (manifest) => {
      const { code, out, calls } = audit({ manifest });
      expect(code).toBe(1);
      expect(out).toContain("without replace or ignore directives");
      expect(calls.at(-1)[0]).toContain("mod edit -json");
    },
  );

  it("reports a vulnerability separately from a missing audit", () => {
    const { code, out } = audit({ report: "Vulnerability #1: GO-2024-2687", status: 3 });
    expect(code).toBe(1);
    expect(out).toContain("GO-2024-2687");
    expect(out).toContain("govulncheck found vulnerable packages");
    expect(out).not.toContain("audit unavailable");
  });

  it.each([
    ["failed installation", { install: 3 }],
    ["missing scanner despite another on PATH", { missing: true }],
    ["unavailable database", { report: "database unreachable", status: 1 }],
    ["clean output but failed scanner", { status: 2 }],
    ["missing report", { report: "" }],
    ["unrecognised report", { report: "not a scan" }],
  ])("fails without claiming a finding on %s", (_, scenario) => {
    const { code, out } = audit(scenario);
    expect(code, out).toBe(1);
    expect(out).toContain("Go audit unavailable");
    expect(out).not.toContain("found vulnerable packages");
  });
});
