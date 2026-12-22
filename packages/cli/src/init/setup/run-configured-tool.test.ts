import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPhase, parseGateConfig, parsePolicy, protectedFiles } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { runInit } from "./run.ts";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-init-tool-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const read = (dir: string, path: string): string => readFileSync(join(dir, path), "utf8");

/** A fresh folder with `files` (path to text). */
function root(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(SCRATCH, "root-"));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return dir;
}

const CARGO = { "Cargo.toml": '[package]\nname = "app"\n' };
const COMPOSER = { "composer.json": '{ "name": "acme/app" }\n' };

describe("aletha init on a root that configures a tool", () => {
  function configuredRow(dir: string, ids: string[]) {
    const result = runInit({
      root: dir,
      cli: "npx --yes aletha@0.0.0",
      repo: "o/r",
      harness: "codex",
    });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.slice(0, ids.length).map((check) => check.id)).toEqual(ids);
    const row = gate.checks[1];
    if (row === undefined || !("run" in row)) throw new Error("no configured tool row");
    expect(checkPhase(row)).toBe("exec");
    return row;
  }

  it("writes the mypy row on a python root with a mypy config", () => {
    const dir = root({
      "pyproject.toml": '[project]\nname = "app"\n',
      "uv.lock": "version = 1\n",
      ".mypy.ini": "[mypy]\nstrict = True\n",
    });
    const row = configuredRow(dir, ["pytest", "mypy", "ratchet"]);
    expect(row).toMatchObject({ id: "mypy", run: "uv run --no-sync mypy --no-incremental ." });
    expect(row.fix).toContain("install mypy with `uv add --dev mypy` (pinned in `uv.lock`)");
    // the config mypy reads is one the policy init wrote protects
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    expect(protectedFiles([".mypy.ini"], policy.protectedPaths)).toHaveLength(1);
  });

  it("writes the import-linter row on a python root with contracts", () => {
    const contracts = "[importlinter]\nroot_package = app\n";
    const dir = root({
      "pyproject.toml": '[project]\nname = "app"\n',
      "poetry.lock": "",
      ".importlinter": contracts,
    });
    const row = configuredRow(dir, ["pytest", "import-linter", "ratchet"]);
    const run = "poetry run lint-imports --config .importlinter --no-cache";
    expect(row).toMatchObject({ id: "import-linter", run });
    expect(row.fix).toContain("install import-linter with `poetry add --group dev import-linter`");
    // init leaves the contracts as they were, in a file the policy it wrote protects
    expect(read(dir, ".importlinter")).toBe(contracts);
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    expect(protectedFiles([".importlinter"], policy.protectedPaths)).toHaveLength(1);
  });

  it("writes the depguard row on a go root with a golangci-lint config", () => {
    const rules =
      'version: "2"\nlinters:\n  settings:\n    depguard:\n      rules:\n        domain:\n          files: ["**/domain/**"]\n          deny:\n            - pkg: example.com/app/infra\n';
    const dir = root({ "go.mod": "module example.com/app\n\ngo 1.26.0\n", ".golangci.yml": rules });
    const row = configuredRow(dir, ["go-test", "depguard", "ratchet"]);
    expect(row.run).toContain(
      "go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --enable-only depguard --issues-exit-code 1 $packages",
    );
    expect(row.fix).toContain(
      "install golangci-lint with `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>`",
    );
    // init leaves the rules as they were, in a file the policy it wrote protects
    expect(read(dir, ".golangci.yml")).toBe(rules);
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const configs = [".golangci.yml", ".golangci.yaml", ".golangci.toml", ".golangci.json"];
    expect(protectedFiles(configs, policy.protectedPaths)).toHaveLength(4);
  });

  it("writes the cargo-deny row on a cargo root with a deny.toml", () => {
    const policyText = '[licenses]\nallow = ["MIT", "Apache-2.0"]\n';
    const dir = root({ ...CARGO, "Cargo.lock": "version = 4\n", "deny.toml": policyText });
    const row = configuredRow(dir, ["cargo-test", "cargo-deny", "ratchet-exec"]);
    expect(row.run).toBe("cargo deny --locked --config deny.toml check");
    expect(row.fix).toContain(
      "install cargo-deny with `cargo install --locked cargo-deny@<version>`",
    );
    // init leaves the config as it was; it, the manifest, lockfile and Cargo's config are protected
    expect(read(dir, "deny.toml")).toBe(policyText);
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const files = ["deny.toml", "Cargo.toml", "Cargo.lock", ".cargo/config.toml"];
    expect(protectedFiles(files, policy.protectedPaths)).toHaveLength(4);
  });

  it("writes the deptrac row on a composer root with layers", () => {
    const layers =
      'deptrac:\n  paths: ["./src"]\n  layers:\n    - name: Domain\n      collectors: [{ type: directory, value: src/Domain/.* }]\n  ruleset:\n    Domain: []\n';
    const dir = root({ ...COMPOSER, "composer.lock": "{}\n", "deptrac.yaml": layers });
    const row = configuredRow(dir, ["phpunit", "deptrac"]);
    expect(row.run).toBe(
      "vendor/bin/deptrac analyse --config-file=deptrac.yaml --no-cache --no-progress",
    );
    expect(row.fix).toContain(
      "install deptrac with `composer require --dev deptrac/deptrac` (pinned in `composer.lock`)",
    );
    // init leaves the layers as they were; they, a baseline beside them and Composer's files are protected
    expect(read(dir, "deptrac.yaml")).toBe(layers);
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const files = ["deptrac.yaml", "deptrac.baseline.yaml", "composer.json", "composer.lock"];
    expect(protectedFiles(files, policy.protectedPaths)).toHaveLength(4);
  });
});
