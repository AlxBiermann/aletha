import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BASE, UPGRADE_PATH } from "@aletha/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ratchetUpgradeFixture } from "../testing/index.ts";

const {
  BASELINE,
  CONFIG,
  ENV,
  EXEC,
  OLD,
  STATIC,
  accept,
  approve,
  check,
  checkedOnce,
  commit,
  consumeAgain,
  fixture,
  git,
  read,
  run,
  scratch,
} = ratchetUpgradeFixture({ afterAll, afterEach, expect });

const APPLY = ["update", "--apply-upgrade", DEFAULT_BASE];
const REPORTS = [...STATIC, ...EXEC];
const WRITE = [...APPLY, ...REPORTS];

/** A refusal must neither rewrite the baseline (even identically) nor add another allowance. */
function refused(cwd: string, why: RegExp, args = WRITE) {
  const path = join(cwd, BASELINE);
  const before = readFileSync(path);
  const stat = lstatSync(path, { bigint: true });
  const result = run(cwd, args);
  expect(result.status, result.output).toBe(1);
  expect(result.stderr).toMatch(why);
  expect(result.stdout).toBe("");
  expect(readFileSync(path)).toEqual(before);
  expect(lstatSync(path, { bigint: true }).ctimeNs).toBe(stat.ctimeNs);
}

describe("writes the reviewed baseline", () => {
  it("replaces A atomically, retaining history, checks both rows and leaves a committed rerun untouched", () => {
    const { cwd, target } = scratch();
    const approval = git(cwd, "rev-parse", DEFAULT_BASE);
    const head = git(cwd, "rev-parse", "HEAD");
    const index = readFileSync(join(cwd, ".git/index"));
    const original = read(cwd, BASELINE);
    linkSync(join(cwd, BASELINE), join(cwd, "ignored"));
    const out = checkedOnce(cwd, WRITE);
    expect(out).toContain(
      `reviewed upgrade at ${approval}: Review pins\\u{a}\\u{1b}[31mreason\\u{202e}`,
    );
    expect(out).toContain("admitted src/a.js: complexity 1 → 2; added measurements: 11");
    expect(out).toContain("admitted src/a.test.js: max-lines 0 → 1; added measurements: 812");
    expect(out).toContain("admitted app/api.py: ruff/C901 0 → 1");
    expect(out).toContain("lowered: cmd/server/main.go: golangci-lint/funlen 1 → 0");
    expect(out).toContain(`wrote ${BASELINE}`);
    expect(read(cwd, BASELINE)).toBe(target);
    expect(target).toContain('"complexity": [13, 11]');
    expect(target).toContain('"cleared": [\n    "golangci-lint/funlen",\n    "retired"');
    expect(read(cwd, "ignored")).toBe(original);
    expect(readFileSync(join(cwd, ".git/index"))).toEqual(index);
    expect(git(cwd, "rev-parse", "HEAD")).toBe(head);
    expect(git(cwd, "status", "--porcelain")).toBe(`M ${BASELINE}`);
    expect(existsSync(join(cwd, UPGRADE_PATH))).toBe(false);
    refused(cwd, /clean committed/);
    commit(cwd, "write reviewed baseline");
    for (const args of [check(), check("exec+static", EXEC)]) {
      expect(accept(cwd, args)).toContain("ratchet base ok:");
    }
    const path = join(cwd, BASELINE);
    const before = lstatSync(path, { bigint: true });
    expect(accept(cwd, [...APPLY, ...EXEC, ...STATIC])).toContain(`${BASELINE} unchanged`);
    expect(lstatSync(path, { bigint: true }).ctimeNs).toBe(before.ctimeNs);
    expect(git(cwd, "status", "--porcelain")).toBe("");
    refused(cwd, /reports differ/, [...APPLY, ...OLD, ...EXEC]);
    git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
    refused(cwd, /expected an approved upgrade/);
  });

  it.each(["static", "exec"])(
    "accepts only %s when it is the entire approval, including a lower measurement",
    (phase) => {
      const { cwd, args } = scratch();
      const input = join(cwd, "ignored");
      const report = readFileSync(fixture("admit-after.json"), "utf8");
      writeFileSync(input, report.replace("(684)", "(650)"));
      const snapshot = join(cwd, ".git/snapshot");
      git(cwd, "switch", "-q", "candidate");
      git(cwd, "update-ref", DEFAULT_BASE, "start");
      const reports = ["--eslint-json", input];
      accept(cwd, ["update", "--init", "--baseline", snapshot, ...reports]);
      approve(cwd, accept(cwd, [...args, `--${phase}`, snapshot]));
      expect(accept(cwd, [...APPLY, ...reports])).toContain(
        "lowered: src/big.js: max-lines value 684 → 650",
      );
      commit(cwd, "single phase target");
      expect(accept(cwd, check(phase, reports))).toContain("ratchet base ok:");
    },
  );

  it("can apply a SARIF-only approval with a known rule increase", () => {
    const { cwd, args } = scratch();
    const snapshot = join(cwd, ".git/snapshot");
    git(cwd, "switch", "-q", "candidate");
    git(cwd, "update-ref", DEFAULT_BASE, "start");
    accept(cwd, ["update", "--init", "--baseline", snapshot, ...EXEC]);
    approve(cwd, accept(cwd, [...args, "--exec", snapshot]));
    expect(accept(cwd, [...APPLY, ...EXEC])).toContain("lowered: src/a.js: complexity 1 → 0");
    commit(cwd, "only SARIF");
    expect(accept(cwd, check("exec", EXEC))).toContain("ratchet base ok:");
  });
});

describe("refuses incomplete or different reports", () => {
  it.each([
    { name: "no ESLint", reports: EXEC },
    { name: "no SARIF", reports: STATIC },
    { name: "lower counts", reports: [...STATIC, "--sarif", fixture("sarif-two.json")] },
    { name: "extra counts", reports: [...REPORTS, fixture("sarif-two.json")] },
  ])("rejects $name", ({ reports }) => {
    const { cwd } = scratch();
    refused(cwd, /reports differ from approval/, [...APPLY, ...reports]);
  });

  it.each([10, 12])("rejects a second measurement of %i even at equal counts", (n) => {
    const { cwd } = scratch();
    const input = readFileSync(fixture("admit-after.json"), "utf8");
    writeFileSync(
      join(cwd, "ignored"),
      input.replace("complexity of 11", `complexity of ${String(n)}`),
    );
    refused(cwd, /reports differ.*complexity/, [...APPLY, "--eslint-json", "ignored", ...EXEC]);
  });

  it("rejects duplicate SARIF paths, symlink aliases and hard links", () => {
    const { cwd } = scratch();
    const log = join(cwd, ".git/report");
    writeFileSync(log, readFileSync(fixture("sarif-three.json")));
    const args = [...APPLY, ...STATIC, "--sarif", log];
    refused(cwd, /twice/, [...args, ".git/report"]);
    symlinkSync(log, join(cwd, "ignored"));
    refused(cwd, /twice/, [...args, "ignored"]);
    rmSync(join(cwd, "ignored"));
    linkSync(log, join(cwd, "ignored"));
    refused(cwd, /twice/, [...args, "ignored"]);
  });

  it("rejects malformed, failed, out-of-tree and rule-less SARIF", () => {
    const { cwd } = scratch();
    const report = readFileSync(fixture("sarif-three.json"), "utf8");
    const args = [...APPLY, ...STATIC, "--sarif", "ignored"];
    for (const [input, why] of [
      ["{", /sarif invalid/],
      [
        report.replace('"executionSuccessful": true', '"executionSuccessful": false'),
        /sarif invalid/,
      ],
      [report.replace("app/main.py", "../outside.py"), /outside the working directory/],
      [report.replace('"ruleId": "C901",', ""), /no rule id/],
    ] as const) {
      writeFileSync(join(cwd, "ignored"), input);
      refused(cwd, why, args);
    }
  });

  it("rejects malformed ESLint, out-of-tree paths, no rule id or unreadable values", () => {
    const { cwd } = scratch();
    const args = (name: string) => [...APPLY, "--eslint-json", name, ...EXEC];
    refused(cwd, /eslint json invalid/, args(fixture("sarif-two.json")));
    refused(cwd, /no rule id/, args(fixture("parse-error.json")));
    refused(cwd, /cannot read the measured value/, args(fixture("measured-unreadable.json")));
    const report = readFileSync(fixture("admit-after.json"), "utf8");
    writeFileSync(join(cwd, "ignored"), report.replace("src/a.js", "../outside.js"));
    refused(cwd, /outside the working directory/, args("ignored"));
  });
});

describe("refuses an unsafe write", () => {
  it("directs a writer in a subdirectory to the root, not to the check option", () => {
    const { cwd } = scratch();
    const before = read(cwd, BASELINE);
    const result = run(join(cwd, ".aletha"), WRITE);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("at the repository root");
    expect(result.stderr).not.toContain("--reviewed-upgrade");
    expect(read(cwd, BASELINE)).toBe(before);
  });

  it("never trusts an absent, retained, branch-only or stale approval", () => {
    const { cwd, proposal } = scratch();
    git(cwd, "update-ref", DEFAULT_BASE, "start");
    refused(cwd, /expected an approved upgrade/);
    writeFileSync(join(cwd, UPGRADE_PATH), proposal);
    commit(cwd, "branch-only");
    refused(cwd, /expected an approved upgrade/);
    git(cwd, "update-ref", DEFAULT_BASE, "main");
    refused(cwd, /expected an approved upgrade/);
    git(cwd, "switch", "-q", "main");
    git(cwd, "commit", "--allow-empty", "-qm", "intervening commit");
    consumeAgain(cwd);
    refused(cwd, /immediate first parent/);
  });

  it.each(["source.js", CONFIG])("rejects dirty and committed changes to %s", (file) => {
    const { cwd } = scratch();
    writeFileSync(join(cwd, file), "different");
    refused(cwd, /clean committed/);
    commit(cwd, "different");
    refused(cwd, /unexpected edit|expected the approved blob/);
  });

  it("never repairs a modified baseline, even extra whitespace around the right target", () => {
    const { cwd, target } = scratch();
    writeFileSync(join(cwd, BASELINE), `${target}\n`);
    refused(cwd, /clean committed/);
    commit(cwd, "noncanonical");
    refused(cwd, /differs from both/);
  });

  it.each([BASELINE, ".aletha"])("never follows a symlink at %s", (path) => {
    const { cwd } = scratch();
    renameSync(join(cwd, path), join(cwd, "ignored"));
    symlinkSync(join(cwd, "ignored"), join(cwd, path));
    refused(cwd, /without symlinks/);
    expect(lstatSync(join(cwd, path)).isSymbolicLink()).toBe(true);
  });

  it("rejects non-regular report and baseline paths instead of initializing", () => {
    const { cwd } = scratch();
    const args = [...APPLY, "--eslint-json", "ignored", ...EXEC];
    symlinkSync(fixture("admit-after.json"), join(cwd, "ignored"));
    refused(cwd, /regular report/, args);
    rmSync(join(cwd, "ignored"));
    mkdirSync(join(cwd, "ignored"));
    refused(cwd, /regular report/, args);
    const path = join(cwd, BASELINE);
    rmSync(path);
    const missing = run(cwd, WRITE);
    expect(missing.status).toBe(1);
    expect(existsSync(path)).toBe(false);
    mkdirSync(path);
    expect(run(cwd, WRITE).stderr).toMatch(/without symlinks/);
    expect(readdirSync(path)).toEqual([]);
  });

  it("rejects other refs, modes, missing input and silent file overrides in either order", () => {
    const { cwd } = scratch();
    refused(cwd, /no input/, APPLY);
    refused(cwd, /expected refs\/remotes/, ["update", "--apply-upgrade", "main", ...REPORTS]);
    refused(cwd, /only once/, [...WRITE, "--apply-upgrade", DEFAULT_BASE]);
    for (const conflict of [
      ["--init"],
      ["--measure"],
      ["--admit-from", "old"],
      ["--admit-new-rules"],
    ]) {
      refused(cwd, /cannot be used|conflict/, [...WRITE, ...conflict]);
    }
    refused(cwd, /default .aletha/, [...WRITE, "--baseline", "other"]);
    refused(cwd, /only once/, [...WRITE, "--baseline", "other", "--baseline", BASELINE]);
    refused(cwd, /only once/, ["update", ...OLD, ...REPORTS, "--apply-upgrade", DEFAULT_BASE]);
    expect(existsSync(join(cwd, "other"))).toBe(false);
  });

  it.each(["file", "symlink", "hard link", "directory"])(
    "leaves a pre-existing scratch %s and its target untouched",
    (kind) => {
      const { cwd } = scratch();
      const temp = `${BASELINE}.${String(process.pid)}.tmp`;
      const path = join(cwd, temp);
      writeFileSync(join(cwd, ".git/info/exclude"), `${temp}\n`);
      const other = join(cwd, "ignored");
      writeFileSync(other, "unrelated");
      if (kind === "file") writeFileSync(path, "mine");
      if (kind === "symlink") symlinkSync(other, path);
      if (kind === "hard link") linkSync(other, path);
      if (kind === "directory") mkdirSync(path);
      const stat = lstatSync(path, { bigint: true });
      refused(cwd, /EEXIST/, WRITE);
      expect(readFileSync(other, "utf8")).toBe("unrelated");
      expect(lstatSync(path, { bigint: true }).ino).toBe(stat.ino);
      if (kind === "file") expect(readFileSync(path, "utf8")).toBe("mine");
    },
  );

  it("removes only its own scratch file when Node denies replacement", () => {
    const { cwd } = scratch();
    const dir = join(cwd, ".aletha");
    chmodSync(join(cwd, BASELINE), 0o600);
    const original = read(cwd, BASELINE);
    const files = readdirSync(dir);
    const bin = resolve(import.meta.dirname, "../bin.ts");
    // exec keeps the shell PID. Grant only the exact scratch path, not a prefix wildcard.
    const result = spawnSync(
      "sh",
      [
        "-c",
        'temp="$1.$$.tmp"; shift; exec "$0" --permission --allow-child-process --allow-fs-read="*" --allow-fs-write="$temp" "$@"',
        process.execPath,
        realpathSync(join(cwd, BASELINE)),
        bin,
        "ratchet",
        ...WRITE,
      ],
      { cwd, env: ENV, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toMatch(/ratchet update --apply-upgrade: .*--allow-fs-write/);
    expect(read(cwd, BASELINE)).toBe(original);
    expect(readdirSync(dir)).toEqual(files);
  });
});
