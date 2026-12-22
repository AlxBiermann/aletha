import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderGateWorkflow } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
const WITH_INSTALL = renderGateWorkflow({ cli: CLI, install: INSTALL });
const WITHOUT_INSTALL = renderGateWorkflow({ cli: CLI });

/** Runs `aletha gate workflow <args>` from sources; stdout and stderr apart. */
function workflowCommand(...args: string[]) {
  const result = runCli(["gate", "workflow", ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("aletha gate workflow", () => {
  it("prints exactly the rendering on stdout", () => {
    expect(workflowCommand("--cli", CLI, "--install", INSTALL)).toEqual({
      code: 0,
      stdout: WITH_INSTALL,
      stderr: "",
    });
    expect(workflowCommand("--cli", CLI).stdout).toBe(WITHOUT_INSTALL);
  });

  it("refuses an input the renderer refuses, on stderr with nothing on stdout", () => {
    expect(workflowCommand("--cli", "node x.mjs ${{ github.token }}", "--install", " ")).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "gate workflow: cli: must not contain ${{ (Actions would evaluate it inside the script)\n" +
        "gate workflow: install: must not be blank\n",
    });
    expect(workflowCommand("--cli", "")).toEqual({
      code: 1,
      stdout: "",
      stderr: "gate workflow: cli: must not be blank\n",
    });
    expect(workflowCommand("--cli", CLI, "--install", "pnpm install --frozen-lockfile")).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "gate workflow: install: must switch lifecycle scripts off (--ignore-scripts, or --mode=skip-build for Yarn 2+): the judging job runs it in the pull request's tree\n",
    });
  });

  it("has no default for --cli and knows no other option", () => {
    const missing = workflowCommand("--install", INSTALL);
    expect(missing.code).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("required option '--cli <command line>' not specified");
    const unknown = workflowCommand("--cli", CLI, "--runner", "macos-latest");
    expect(unknown.code).toBe(1);
    expect(unknown.stdout).toBe("");
    expect(unknown.stderr).toContain("unknown option '--runner'");
  });

  it("--root takes the build tools and names of a directory: a Go root gets its toolchain", () => {
    expect(workflowCommand("--cli", CLI, "--root", "fixtures/gate-workflow/go")).toEqual({
      code: 0,
      stdout: renderGateWorkflow({ cli: CLI, buildTools: ["go"], rootEntries: ["go.mod"] }),
      stderr: "",
    });
    // Maven (beside npm) and Gradle get the JDK, from `.java-version` when the root has one;
    // Cargo gets its toolchain, and a locked fetch only with `Cargo.lock`; uv gets uv and a locked
    // sync; pip gets Python from `.python-version` and installs `requirements.txt`; Composer gets
    // PHP, from `.php-version`, and its install with `composer.lock`.
    const tooled: [string, string, string[]][] = [
      ["init/detect/mixed", "maven", ["pom.xml"]],
      ["gate-workflow/gradle", "gradle", [".java-version", "build.gradle.kts"]],
      ["init/detect/cargo", "cargo", ["Cargo.toml"]],
      ["gate-workflow/cargo", "cargo", ["Cargo.lock", "Cargo.toml", "rust-toolchain.toml"]],
      ["gate-workflow/uv", "uv", [".python-version", "pyproject.toml", "uv.lock"]],
      ["gate-workflow/pip", "pip", [".python-version", "requirements.txt"]],
      ["gate-workflow/composer", "composer", [".php-version", "composer.json", "composer.lock"]],
    ];
    for (const [root, tool, rootEntries] of tooled) {
      expect(workflowCommand("--cli", CLI, "--root", `fixtures/${root}`)).toEqual({
        code: 0,
        stdout: renderGateWorkflow({ cli: CLI, buildTools: [tool], rootEntries }),
        stderr: "",
      });
    }
    // No build tool: the file of no build tools.
    for (const root of ["harnesses", "no-manifest"]) {
      const result = workflowCommand("--cli", CLI, "--root", `fixtures/init/detect/${root}`);
      expect(result).toEqual({ code: 0, stdout: WITHOUT_INSTALL, stderr: "" });
    }
  });

  it("--root with package.json lists rival Python lockfiles as the detection does: neither gets a toolchain, Go still does", () => {
    const root = mkdtempSync(join(tmpdir(), "aletha-gate-workflow-"));
    try {
      for (const name of ["package.json", "pyproject.toml", "uv.lock", "poetry.lock", "go.mod"]) {
        writeFileSync(join(root, name), "");
      }
      // The stale lockfile's install would fail the judge before the gate, as `init` leaves both
      // gate rows out.
      expect(workflowCommand("--cli", CLI, "--root", root)).toEqual({
        code: 0,
        stdout: renderGateWorkflow({ cli: CLI, buildTools: ["go"], rootEntries: ["go.mod"] }),
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("--root refuses what is not a directory and the build tools the detection refuses", () => {
    for (const root of ["fixtures/gate-workflow/missing", "fixtures/gate-workflow/go/go.mod"]) {
      expect(workflowCommand("--cli", CLI, "--root", root)).toEqual({
        code: 1,
        stdout: "",
        stderr: `gate workflow: --root: ${root} is not a directory\n`,
      });
    }
    expect(
      workflowCommand("--cli", CLI, "--root", "fixtures/init/detect/two-python-locks"),
    ).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "gate workflow: uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one\n",
    });
  });
});
