// How `ship` runs and reads this checkout's gate (#386): through the launcher, by its verdict line.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runBundle } from "../../lib/bundle.mjs";
import { ROOT, run } from "../../lib/sh.mjs";
import { GATE_LAUNCHER, gateVerdict, launchGate, usageWarnings } from "./ship-evidence.mjs";
import { LOCAL_CHECKS } from "./ship-merge.mjs";

/**
 * The rows of `.aletha/gate.json` the catch-up leaves to CI: a merge of `main` that keeps the
 * branch's hunks cannot make them red here in a way only this checkout would see. A new row must
 * be added here or to `LOCAL_CHECKS`.
 */
const LEFT_TO_CI = [
  "format",
  "lint",
  "typecheck",
  "test",
  "boundaries",
  "dead-code",
  "repo-files",
  "secrets",
  "actions-pinned",
  "codeowners",
  "skills",
  "agents-md",
  "corrections",
  "feature-map",
  "map-drift",
  "ratchet",
];

const result = (code, stdout) => ({ code, stdout, stderr: "", out: stdout });

describe("ship's usage warnings name why usage record recorded nothing", () => {
  const node = (code, options) => run(process.execPath, ["-e", code], options);

  it("usage: the stderr lines of a run, also on exit 0, and none for a quiet one", () => {
    const none = "usage record: no session of /w since 2026-12-06T00:00:00.000Z";
    expect(usageWarnings({ code: 0, stdout: "", stderr: `${none}\n`, out: "" })).toEqual([none]);
    expect(usageWarnings({ code: 1, stdout: "", stderr: "a\nb\n", out: "a\nb\n" })).toEqual([
      "a",
      "b",
    ]);
    expect(usageWarnings(node("process.stdout.write('ok')"))).toEqual([]);
  });

  it("usage: a non-zero exit with empty stderr names its exit code or the runner's note", () => {
    expect(usageWarnings(node("process.exit(3)"))).toEqual(["exited 3"]);
    const slow = node("setTimeout(() => {}, 5000)", { timeout: 100 });
    expect(slow.code).toBe(124);
    expect(usageWarnings(slow)).toEqual([`${process.execPath}: timed out after 100 ms`]);
  });

  it("usage: a missing bundle is one warning naming it and promote", () => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-usage-"));
    try {
      const missing = runBundle(["usage", "record", "--allow-none"], dir, dir);
      expect(usageWarnings(missing)).toEqual([
        `${join(dir, "tools", "vendor", "aletha.mjs")} not found; run \`pnpm promote\` in ${dir}`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ship reads the product gate's verdict from its last line", () => {
  it("is green only on exit 0 with gate: GREEN as the last gate: line", () => {
    const green = gateVerdict(result(0, "✔ lint\n\ngate: GREEN\n"));
    expect(green).toEqual({ green: true, failed: [], line: "gate: GREEN" });
  });

  it("takes both ids of two red rows, and the last line of a nested report", () => {
    const red = "✖ lint\nbad\n\n✖ review\nnone\n\ngate: RED (lint, review)\n";
    expect(gateVerdict(result(1, red)).failed).toEqual(["lint", "review"]);
    const nested =
      "✖ lint\ngate: RED (lint)\n✖ review\ngate: RED (review)\n\ngate: RED (lint, review)\n";
    expect(gateVerdict(result(1, nested))).toEqual({
      green: false,
      failed: ["lint", "review"],
      line: "gate: RED (lint, review)",
    });
  });

  it("reads a run without a verdict as red, never green", () => {
    for (const [code, stdout] of [
      [0, "✔ lint\n"],
      [0, ""],
      [1, ""],
      [1, "gate: GREEN\n"],
      [0, "gate: RED (lint)\n"],
      [2, "✔ lint\n\ngate: GREEN\n"],
      [0, "gate: GREEN\nTypeError: boom\n"],
      [0, "gate: GREENISH\n"],
    ]) {
      expect(gateVerdict(result(code, stdout)).green).toBe(false);
    }
    expect(gateVerdict(result(0, "✔ lint\n"))).toEqual({
      green: false,
      failed: ["gate"],
      line: null,
    });
    expect(gateVerdict(result(0, "gate: RED (lint)\n")).failed).toEqual(["lint"]);
    // Output after a nested report's verdict: no verdict of the run, so no ids to trust.
    const crashed = "✖ evidence\ngate: RED (evidence)\n    at main (bundle.mjs:1:1)\n";
    expect(gateVerdict(result(1, crashed))).toEqual({ green: false, failed: ["gate"], line: null });
  });

  it("does not read a verdict from the launcher's own message on stderr", () => {
    const stderr = "gate: tools/vendor/aletha.mjs is missing; restore it\n";
    const verdict = gateVerdict({ code: 1, stdout: "", stderr, out: stderr });
    expect(verdict).toEqual({ green: false, failed: ["gate"], line: null });
  });
});

describe("ship runs the product gate through the launcher", () => {
  it("calls node tools/gate/launch.mjs with the flags it is given and keeps the output", () => {
    const calls = [];
    const exec = (cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: 1, stdout: "✖ review\n\ngate: RED (review)\n", stderr: "", out: "report" };
    };
    expect(launchGate(["--only", LOCAL_CHECKS.join(",")], exec)).toEqual({
      green: false,
      failed: ["review"],
      line: "gate: RED (review)",
      out: "report",
    });
    expect(launchGate([], exec).green).toBe(false);
    expect(calls).toEqual([
      ["node", "tools/gate/launch.mjs", "--only", "evidence,proof-rules,review"],
      ["node", "tools/gate/launch.mjs"],
    ]);
    expect(GATE_LAUNCHER).toBe("tools/gate/launch.mjs");
  });
});

describe("local checks are tied to the gate's rows", () => {
  const rows = JSON.parse(readFileSync(join(ROOT, ".aletha", "gate.json"), "utf8")).checks;

  it("every row is a local check or left to CI, none both", () => {
    expect(LOCAL_CHECKS.filter((id) => LEFT_TO_CI.includes(id))).toEqual([]);
    const classified = [...LOCAL_CHECKS, ...LEFT_TO_CI].sort();
    expect(classified).toEqual(rows.map((row) => row.id).sort());
  });

  // A row without `phase` is a built-in (`use`): the product runs every built-in in the static
  // phase (`BUILTINS` in packages/core/src/gate-config.ts, docs/architecture/gate-runner.md).
  it("each local check is a static row of the config", () => {
    for (const id of LOCAL_CHECKS) {
      const row = rows.find((candidate) => candidate.id === id);
      expect(row?.phase ?? (row?.use === undefined ? undefined : "static")).toBe("static");
    }
  });
});
