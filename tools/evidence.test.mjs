import { execFileSync, spawnSync } from "node:child_process";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { EVIDENCE_RUN_ENV, NO_APP_CONFIG, proofEnv, shellJoin } from "./evidence.mjs";
import { parseWorkflowYaml } from "./ci/workflow-yaml.mjs";
import { changeKey } from "./lib/change-key.mjs";
import { bundlePath, transcriptPath } from "./lib/evidence-bundle.mjs";
import { POLICY_FILE, loadPolicy } from "./lib/policy.mjs";

const REPO = join(import.meta.dirname, "..");

/** The pattern a step of gate.yml holds in `line='…'`: the result line the step asserts (#61). */
function stepResultLine(job, name) {
  const workflow = parseWorkflowYaml(
    readFileSync(join(REPO, ".github/workflows/gate.yml"), "utf8"),
  );
  const step = workflow.jobs[job].steps.find((s) => s.name === name);
  return new RegExp(/^\s*line='(.+)'$/m.exec(step.run)[1]);
}

const lastLine = (text) => text.trimEnd().split("\n").at(-1);

describe("shellJoin", () => {
  it("keeps a single argument as a shell script", () => {
    const script = "grep -q AGENTS.md README.md && echo ok";
    expect(shellJoin([script])).toBe(script);
  });

  it("quotes arguments that need it", () => {
    expect(shellJoin(["grep", "-q", "a b", "it's"])).toBe(`grep -q 'a b' 'it'\\''s'`);
  });
});

describe("proof environment", () => {
  const TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

  it("turns colour off, sets CI and marks the evidence run", () => {
    const env = proofEnv({ PATH: "/usr/bin", NO_COLOR: "", FORCE_COLOR: "3", CI: "true" });
    expect(env).toMatchObject({
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      CI: "1",
      [EVIDENCE_RUN_ENV]: "1",
    });
  });

  it("keeps the rest of the parent environment, PATH included", () => {
    const env = proofEnv({ PATH: "/opt/bin:/usr/bin", HOME: "/home/a" });
    expect(env.PATH).toBe("/opt/bin:/usr/bin");
    expect(env.HOME).toBe("/home/a");
  });

  it("removes the four token variables even when the parent sets them", () => {
    const parent = { PATH: "/usr/bin", ...Object.fromEntries(TOKENS.map((t) => [t, "secret"])) };
    const env = proofEnv(parent);
    for (const name of TOKENS) expect(Object.hasOwn(env, name)).toBe(false);
    expect(parent.GH_TOKEN).toBe("secret");
  });

  it("replaces ALETHA_APP_CONFIG with a path that cannot exist, so a proof cannot mint", () => {
    const parent = { PATH: "/usr/bin", ALETHA_APP_CONFIG: "/home/a/.config/aletha/app.json" };
    const env = proofEnv(parent);
    expect(env.ALETHA_APP_CONFIG).toBe(NO_APP_CONFIG);
    expect(env.PATH).toBe("/usr/bin");
    expect(proofEnv({ PATH: "/usr/bin" }).ALETHA_APP_CONFIG).toBe(NO_APP_CONFIG);
  });

  it("keeps app-token.mjs from the default config under HOME and from the parent's", () => {
    const home = mkdtempSync(join(tmpdir(), "aletha-proof-home-"));
    try {
      const config = join(home, ".config", "aletha", "agent-app.json");
      mkdirSync(join(config, ".."), { recursive: true });
      writeFileSync(config, JSON.stringify({ appId: 1, privateKeyFile: join(home, "k.pem") }));
      const parent = { PATH: process.env.PATH, HOME: home, ALETHA_APP_CONFIG: config };
      const script = fileURLToPath(new URL("./identity/app-token.mjs", import.meta.url));
      const result = spawnSync(process.execPath, [script, "check"], {
        encoding: "utf8",
        env: proofEnv(parent),
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(`no App config at ${NO_APP_CONFIG}`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("proofEnv: the shared cases (#414)", () => {
  const SHARED = JSON.parse(
    readFileSync(join(REPO, "fixtures/evidence/proof-env-cases.json"), "utf8"),
  );

  it("is the neutral environment for an empty parent", () => {
    expect(proofEnv({})).toEqual(SHARED.neutral);
    expect(SHARED.neutral.ALETHA_APP_CONFIG).toBe(NO_APP_CONFIG);
  });

  it.each(SHARED.cases.map((c) => [c.name, c.parent, c.proof]))(
    "proofEnv: %s=%j in the parent is %j in the proof",
    (name, parent, proof) => {
      const others = Object.entries(SHARED.neutral).filter(([key]) => key !== name);
      expect(proofEnv({ [name]: parent })).toEqual({
        ...Object.fromEntries(others),
        ...(proof === null ? {} : { [name]: proof }),
      });
    },
  );
});

// A proof with a volatile line: a counter outside the repo, like vitest's `Duration` or a temp path.
// PROBE_OUT and PROBE_EXIT change its verdict and exit code without touching the repo.
const VOLATILE = `n=$(cat "$COUNTER"); echo $((n + 1)) > "$COUNTER"; echo "Duration $n ms"; echo "\${PROBE_OUT:-ok}"; exit "\${PROBE_EXIT:-0}"`;

/** The line every fail-closed hand-over ends with (#402). */
const RESTORE = "restore it: git checkout origin/main -- tools/vendor/aletha.mjs";

/** Builds the scratch fixture in `dir`: `repo/` with the committed bundle, and `counter`. */
function buildScratch(dir) {
  const repo = join(dir, "repo");
  const source = join(import.meta.dirname, "..");
  const skip = /[\\/]fixtures$|\.test\.mjs$/;
  cpSync(join(source, "tools"), join(repo, "tools"), {
    recursive: true,
    filter: (path) => !skip.test(path),
  });
  cpSync(join(source, POLICY_FILE), join(repo, POLICY_FILE));
  const scratch = scratchAt(dir);
  writeFileSync(join(dir, "counter"), "0");
  scratch.git("init", "-q", "-b", "main");
  scratch.git("config", "user.name", "probe");
  scratch.git("config", "user.email", "probe@example.invalid");
  scratch.git("add", "-A");
  scratch.git("commit", "-qm", "main");
  scratch.git("update-ref", "refs/remotes/origin/main", "HEAD");
  scratch.git("checkout", "-qb", `${loadPolicy(repo).branchPrefix}7-probe`);
  const asserted = ["run", "P1", "asserts", "--expect-output", "^ok$", "--", VOLATILE];
  for (const args of [asserted, ["run", "P2", "exit only", "--", VOLATILE]]) {
    const run = scratch.evidence(args);
    if (run.status !== 0) throw new Error(`evidence ${args.join(" ")}: ${run.stdout}${run.stderr}`);
  }
  scratch.git("add", "-A");
  scratch.git("commit", "-qm", "chore(evidence): #7");
}

/** The scratch fixture at `dir`, as its tests use it. */
function scratchAt(dir) {
  const repo = join(dir, "repo");
  const counter = join(dir, "counter");
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    COUNTER: counter,
  };
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env });
  const evidence = (args, extra = {}) =>
    spawnSync(process.execPath, [join(repo, "tools", "evidence.mjs"), ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  const file = (path) => readFileSync(join(repo, path), "utf8");
  const files = () => ({
    bundle: file(bundlePath(7)),
    P1: file(transcriptPath(7, "P1")),
    P2: file(transcriptPath(7, "P2")),
  });
  return {
    repo,
    git,
    evidence,
    files,
    counter: () => readFileSync(counter, "utf8"),
    runs: () => JSON.parse(file(bundlePath(7))).runs,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

let scratchTemplate = null;
afterAll(() => {
  if (scratchTemplate !== null) rmSync(scratchTemplate, { recursive: true, force: true });
});

/**
 * A scratch git repo with this repo's `tools/` (the vendored CLI `run`, `rerun` and `summary` hand
 * over to included) and policy on a ticket branch of #7, holding a committed bundle: P1 asserts its
 * output (`^ok$`), P2 only its exit code. Git reads no global config; the environment is minimal,
 * so CI's GITHUB_HEAD_REF never names the branch. Built once per file, cloned per test.
 */
function scratchBundle() {
  if (scratchTemplate === null) {
    const base = mkdtempSync(join(tmpdir(), "aletha-rerun-template-"));
    buildScratch(base);
    scratchTemplate = base;
  }
  const dir = mkdtempSync(join(tmpdir(), "aletha-rerun-"));
  cpSync(scratchTemplate, dir, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    preserveTimestamps: true,
  });
  const scratch = scratchAt(dir);
  // The copy's files have new inodes: one refresh, or every later git call hashes the tree again.
  scratch.git("update-index", "-q", "--refresh");
  return scratch;
}

describe("rerun keeps unchanged runs", () => {
  it("P2: a second rerun with only a volatile line changed leaves the bundle byte-identical", () => {
    const scratch = scratchBundle();
    try {
      const captured = scratch.files();
      expect(captured.P1).toBe("Duration 0 ms\nok\n");
      for (const round of [1, 2]) {
        const rerun = scratch.evidence(["rerun"]);
        expect(rerun.stderr).toBe("");
        expect(rerun.status).toBe(0);
        expect(rerun.stdout).toContain("✔ P1 exit 0, output matches /^ok$/ → ");
        expect(rerun.stdout).toContain("P1.txt (transcript kept)");
        expect(rerun.stdout).toContain("P2.txt (transcript kept)");
        // Both proofs ran and printed a new Duration line; nothing on disk changed.
        expect(scratch.counter()).toBe(`${2 + 2 * round}\n`);
        expect(scratch.files()).toEqual(captured);
        expect(scratch.git("status", "--porcelain")).toBe("");
      }
    } finally {
      scratch.cleanup();
    }
  });
});

describe("capture and rerun refuse a suite-running proof", () => {
  it("refuses `pnpm gate` before it runs and writes nothing; a static gate is captured; rerun --check and rerun refuse a bundle edited to a whole-gate run before any proof runs", () => {
    const scratch = scratchBundle();
    const bin = mkdtempSync(join(tmpdir(), "aletha-fake-pnpm-"));
    try {
      const ran = join(bin, "ran");
      const fake = `#!/bin/sh\necho "pnpm $*" >> '${ran}'\necho ok\n`;
      writeFileSync(join(bin, "pnpm"), fake, { mode: 0o755 });
      const env = { PATH: `${bin}:${process.env.PATH}` };
      const before = scratch.files();
      const refused = scratch.evidence(["run", "P3", "whole gate", "--", "pnpm gate"], env);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(
        "evidence run: refused, nothing captured: `pnpm gate` runs the test suite on this checkout",
      );
      expect(refused.stderr).toContain("capture instead: `pnpm gate --phase static`");
      expect(existsSync(ran)).toBe(false);
      expect(scratch.files()).toEqual(before);
      expect(scratch.git("status", "--porcelain")).toBe("");
      const static_ = ["run", "P3", "static", "--", "pnpm gate --phase static"];
      expect(scratch.evidence(static_, env).status).toBe(0);
      expect(readFileSync(ran, "utf8")).toBe("pnpm gate --phase static\n");
      const bundle = JSON.parse(scratch.files().bundle);
      bundle.runs[2].command = "pnpm gate";
      writeFileSync(join(scratch.repo, bundlePath(7)), `${JSON.stringify(bundle, null, 2)}\n`);
      const edited = scratch.files();
      const counted = scratch.counter();
      for (const args of [["rerun", "--check"], ["rerun"]]) {
        const rerun = scratch.evidence(args, env);
        expect(rerun.status).toBe(1);
        expect(rerun.stdout).toBe("");
        expect(rerun.stderr).toContain(
          "evidence rerun: refused, nothing re-run:\n.aletha/evidence/7/evidence.json: P3: runs the test suite on this tree (`pnpm gate`)",
        );
        expect(rerun.stderr).toContain(
          're-capture it with node tools/evidence.mjs run P3 "<claim>" -- <command>, the command: `pnpm gate --phase static` (every static check) or specific tests by path',
        );
        // No proof ran: neither the fake pnpm nor P1 and P2, which count their runs.
        expect(readFileSync(ran, "utf8")).toBe("pnpm gate --phase static\n");
        expect(scratch.counter()).toBe(counted);
        expect(scratch.files()).toEqual(edited);
      }
    } finally {
      scratch.cleanup();
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("rerun rewrites changed runs", () => {
  it("P3: rewrites every transcript and both hashes when a file the branch changes changed", () => {
    const scratch = scratchBundle();
    try {
      const before = scratch.runs();
      writeFileSync(join(scratch.repo, "tools", "new.mjs"), "export {};\n");
      const rerun = scratch.evidence(["rerun"]);
      expect(rerun.status).toBe(0);
      expect(rerun.stdout).toContain("P1.txt (transcript rewritten: the branch's change differs)");
      expect(rerun.stdout).toContain("P2.txt (transcript rewritten: the branch's change differs)");
      expect(scratch.files().P1).toBe("Duration 2 ms\nok\n");
      expect(scratch.files().P2).toBe("Duration 3 ms\nok\n");
      const after = scratch.runs();
      expect(after[0].sourceHash).not.toBe(before[0].sourceHash);
      expect(after[0].changeHash).not.toBe(before[0].changeHash);
      expect(after[0].changeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(after[1].sourceHash).toBe(after[0].sourceHash);
      expect(after[1].changeHash).toBe(after[0].changeHash);
    } finally {
      scratch.cleanup();
    }
  });

  it("P3: keeps every run after merging a main commit that changes no file of the branch", () => {
    const scratch = scratchBundle();
    try {
      const before = scratch.files();
      const branch = scratch.git("branch", "--show-current").trim();
      scratch.git("switch", "-q", "main");
      writeFileSync(join(scratch.repo, "unrelated.txt"), "x\n");
      scratch.git("add", "unrelated.txt");
      scratch.git("commit", "-qm", "main moves");
      scratch.git("update-ref", "refs/remotes/origin/main", "HEAD");
      scratch.git("switch", "-q", branch);
      scratch.git("merge", "-q", "--no-edit", "main");
      const rerun = scratch.evidence(["rerun"]);
      expect(rerun.status).toBe(0);
      expect(rerun.stdout).toContain("P1.txt (transcript kept)");
      expect(rerun.stdout).toContain("P2.txt (transcript kept)");
      expect(scratch.files()).toEqual(before);
      expect(scratch.git("status", "--porcelain")).toBe("");
    } finally {
      scratch.cleanup();
    }
  });

  it("P3: rewrites a run recorded without changeHash once", () => {
    const scratch = scratchBundle();
    try {
      const stripped = JSON.parse(scratch.files().bundle);
      for (const r of stripped.runs) delete r.changeHash;
      writeFileSync(join(scratch.repo, bundlePath(7)), `${JSON.stringify(stripped, null, 2)}\n`);
      const first = scratch.evidence(["rerun"]);
      expect(first.status).toBe(0);
      expect(first.stdout).toContain("P1.txt (transcript rewritten: no changeHash)");
      expect(scratch.runs().every((r) => /^[0-9a-f]{64}$/.test(r.changeHash))).toBe(true);
      const second = scratch.evidence(["rerun"]);
      expect(second.stdout).toContain("P1.txt (transcript kept)");
      expect(second.stdout).toContain("P2.txt (transcript kept)");
    } finally {
      scratch.cleanup();
    }
  });

  it("P3: rewrites a run whose exit code changed", () => {
    const scratch = scratchBundle();
    try {
      const rerun = scratch.evidence(["rerun"], { PROBE_EXIT: "3" });
      expect(rerun.status).toBe(1);
      expect(rerun.stdout).toContain("✖ P1 exit 3, expected 0 → ");
      expect(rerun.stdout).toContain("P1.txt (transcript rewritten: exit code 0 → 3)");
      expect(rerun.stdout).toContain("P2.txt (transcript rewritten: exit code 0 → 3)");
      expect(scratch.runs().map((r) => r.exitCode)).toEqual([3, 3]);
      expect(scratch.files().P1).toBe("Duration 2 ms\nok\n");
    } finally {
      scratch.cleanup();
    }
  });

  it("P3: rewrites a run whose --expect-output verdict changed; a run without one is kept", () => {
    const scratch = scratchBundle();
    try {
      const before = scratch.files();
      const rerun = scratch.evidence(["rerun"], { PROBE_OUT: "changed" });
      expect(rerun.status).toBe(1);
      expect(rerun.stdout).toContain(
        "P1.txt (transcript rewritten: output no longer matches /^ok$/)",
      );
      expect(scratch.files().P1).toBe("Duration 2 ms\nchanged\n");
      // Same source, same exit code, no regex: the earlier transcript stays (the accepted limit).
      expect(rerun.stdout).toContain("P2.txt (transcript kept)");
      expect(scratch.files().P2).toBe(before.P2);
    } finally {
      scratch.cleanup();
    }
  });

  it("P3: --refresh rewrites every transcript; --check --refresh is refused", () => {
    const scratch = scratchBundle();
    try {
      const before = scratch.files();
      const refused = scratch.evidence(["rerun", "--check", "--refresh"]);
      expect(refused.stderr).toContain("--refresh rewrites transcripts and --check writes nothing");
      expect(refused.status).toBe(1);
      expect(scratch.files()).toEqual(before);
      const rerun = scratch.evidence(["rerun", "--refresh"]);
      expect(rerun.status).toBe(0);
      expect(rerun.stdout).toContain("P1.txt (transcript rewritten: --refresh)");
      expect(scratch.files().P1).toBe("Duration 2 ms\nok\n");
      expect(scratch.files().P2).toBe("Duration 3 ms\nok\n");
      expect(scratch.runs().map((r) => r.sourceHash)).toEqual(
        JSON.parse(before.bundle).runs.map((r) => r.sourceHash),
      );
    } finally {
      scratch.cleanup();
    }
  });

  it("branch change key: run and review.mjs hash record the change key whatever origin/main holds; rerun rewrites a run holding another key", () => {
    const scratch = scratchBundle();
    try {
      const branch = scratch.git("branch", "--show-current").trim();
      writeFileSync(join(scratch.repo, "notes.mjs"), "export const notes = 1;\n");
      scratch.git("add", "notes.mjs");
      scratch.git("commit", "-qm", "branch adds notes.mjs");
      const key = changeKey(scratch.repo);
      // origin/main without tools/lib/change-key.mjs (a judge before #263) changes nothing (#269).
      scratch.git("switch", "-q", "-c", "old-judge", "main");
      scratch.git("rm", "-q", "tools/lib/change-key.mjs");
      scratch.git("commit", "-qm", "judge before #263");
      scratch.git("update-ref", "refs/remotes/origin/main", "HEAD");
      scratch.git("switch", "-q", branch);
      const hash = () =>
        spawnSync(process.execPath, [join(scratch.repo, "tools", "review.mjs"), "hash"], {
          cwd: scratch.repo,
          encoding: "utf8",
          env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
        }).stdout.trim();
      expect(hash()).toBe(key);
      const asserted = ["run", "P1", "asserts", "--expect-output", "^ok$", "--", VOLATILE];
      expect(scratch.evidence(asserted).status).toBe(0);
      expect(scratch.runs()[0].changeHash).toBe(key);
      scratch.git("update-ref", "refs/remotes/origin/main", "main");
      expect(hash()).toBe(key);
      const file = join(scratch.repo, bundlePath(7));
      const record = JSON.parse(readFileSync(file, "utf8"));
      record.runs[0].changeHash = "c".repeat(64);
      writeFileSync(file, JSON.stringify(record));
      const rerun = scratch.evidence(["rerun"]);
      expect(rerun.status).toBe(0);
      expect(rerun.stdout).toContain("P1.txt (transcript rewritten: the branch's change differs)");
      expect(scratch.runs().map((r) => r.changeHash)).toEqual([key, key]);
      expect(scratch.evidence(["rerun"]).stdout).toContain("P1.txt (transcript kept)");
    } finally {
      scratch.cleanup();
    }
  });
});

describe("rerun --check result line", () => {
  it("ends with the result line the CI step asserts, on a ticket branch and off one; a failing re-run ends with a count the step's pattern refuses", () => {
    const pattern = stepResultLine("gate-exec", "Re-run evidence");
    const scratch = scratchBundle();
    try {
      const green = scratch.evidence(["rerun", "--check"]);
      expect(green.status).toBe(0);
      expect(lastLine(green.stdout)).toBe("evidence: 2 proofs pass, 0 fail");
      expect(lastLine(green.stdout)).toMatch(pattern);
      const red = scratch.evidence(["rerun", "--check"], { PROBE_EXIT: "1" });
      expect(red.status).toBe(1);
      expect(red.stdout).toContain(
        "evidence: 2 run(s) no longer match their expected exit code or output\nevidence: 0 proofs pass, 2 fail\n",
      );
      expect(lastLine(red.stdout)).not.toMatch(pattern);
      const branch = scratch.git("branch", "--show-current").trim();
      scratch.git("switch", "-q", "main");
      const off = scratch.evidence(["rerun", "--check"]);
      expect(off.status).toBe(0);
      expect(off.stdout).toBe(
        `evidence: not on a ticket branch (${loadPolicy(scratch.repo).branchPrefix}<N>-…), nothing to re-run\n`,
      );
      expect(lastLine(off.stdout)).toMatch(pattern);
      scratch.git("switch", "-q", branch);
      expect(scratch.git("status", "--porcelain")).toBe("");
    } finally {
      scratch.cleanup();
    }
  });

  it("passes a stale record whose runs all pass, as on main: staleness is the evidence gate check's, and the count stays the last line (#402)", () => {
    const pattern = stepResultLine("gate-exec", "Re-run evidence");
    const scratch = scratchBundle();
    try {
      writeFileSync(join(scratch.repo, "notes.txt"), "the branch moves on\n");
      const current = changeKey(scratch.repo);
      expect(scratch.runs().map((r) => r.changeHash === current)).toEqual([false, false]);
      const check = scratch.evidence(["rerun", "--check"]);
      expect(check.status).toBe(0);
      expect(check.stdout).not.toContain("stale");
      expect(check.stderr).toBe("");
      expect(lastLine(check.stdout)).toBe("evidence: 2 proofs pass, 0 fail");
      expect(lastLine(check.stdout)).toMatch(pattern);
    } finally {
      scratch.cleanup();
    }
  });
});

describe("run refuses a repeated --expect-output", () => {
  it("refuses a repeated --expect-output or --expect-exit with a usage error and writes nothing; one joined pattern is captured", () => {
    const scratch = scratchBundle();
    try {
      const before = scratch.files();
      const twice = ["--expect-output", "^a$", "--expect-output", "^b$"];
      const refused = scratch.evidence(["run", "P3", "x", ...twice, "--", "printf 'a\\nb\\n'"]);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(
        "evidence run: --expect-output given twice; join the patterns into one regex with [\\s\\S]* (A[\\s\\S]*B matches A, then B)",
      );
      expect(refused.stderr).toContain("each flag at most once");
      const exits = ["--expect-exit", "1", "--expect-exit", "0"];
      const refusedExit = scratch.evidence(["run", "P3", "x", ...exits, "--", "true"]);
      expect(refusedExit.status).toBe(1);
      expect(refusedExit.stderr).toContain("evidence run: --expect-exit given twice");
      expect(scratch.files()).toEqual(before);
      expect(scratch.git("status", "--porcelain")).toBe("");
      const joined = ["--expect-output", "^a$[\\s\\S]*^b$"];
      const captured = scratch.evidence(["run", "P3", "x", ...joined, "--", "printf 'a\\nb\\n'"]);
      expect(captured.status).toBe(0);
      expect(scratch.runs()[2].expectOutput).toBe("^a$[\\s\\S]*^b$");
    } finally {
      scratch.cleanup();
    }
  });
});

describe("run warns of a vacuous --expect-output", () => {
  it("prints the warning after the vendored CLI's result line; the run is captured", () => {
    const scratch = scratchBundle();
    try {
      const table = ["--expect-output", "name", "--", 'printf "name,b,c\\n1,2,3\\n"'];
      const captured = scratch.evidence(["run", "P3", "table", ...table]);
      expect(captured.status).toBe(0);
      expect(captured.stdout).toBe(
        "✔ P3 exit 0, output matches /name/ → .aletha/evidence/7/P3.txt\nwarning: P3: /name/ also matches the table header at line 1 (name,b,c), which the command prints whatever it measured; anchor the pattern on the measured value, for example lead_time_hours=25\\.3\n",
      );
      expect(scratch.runs().map((r) => r.id)).toEqual(["P1", "P2", "P3"]);
    } finally {
      scratch.cleanup();
    }
  });
});

describe("the hand-over to the vendored CLI fails closed (#402)", () => {
  const NO_RUN = ".aletha/evidence/7/evidence.json holds no run P3";
  it.each([
    ["is missing", null, `tools/vendor/aletha.mjs is missing, so nothing ran; ${RESTORE}`],
    ["exits 0 without writing", "process.exit(0);\n", `exited 0 but ${NO_RUN}; ${RESTORE}`],
    ["crashes", 'throw new Error("boom");\n', `exited 1 but printed no verdict; ${RESTORE}`],
    [
      "exits 2",
      'console.log("✔ P3");\nprocess.exit(2);\n',
      `exited 2 but gave no verdict; ${RESTORE}`,
    ],
  ])("run: a bundle that %s is exit 1 naming the restore, nothing written", (_name, body, end) => {
    const scratch = scratchBundle();
    try {
      const bundle = join(scratch.repo, "tools/vendor/aletha.mjs");
      if (body === null) rmSync(bundle);
      else writeFileSync(bundle, body);
      const before = scratch.files();
      const result = scratch.evidence(["run", "P3", "x", "--", "true"]);
      expect(result.status).toBe(1);
      expect(lastLine(result.stderr)).toMatch(/^evidence run: tools\/vendor\/aletha\.mjs /);
      expect(lastLine(result.stderr).endsWith(end)).toBe(true);
      expect(scratch.files()).toEqual(before);
      expect(existsSync(join(scratch.repo, transcriptPath(7, "P3")))).toBe(false);
    } finally {
      scratch.cleanup();
    }
  });

  it("rerun and summary: a bundle that exits 0 without re-running or printing is exit 1", () => {
    const scratch = scratchBundle();
    try {
      writeFileSync(join(scratch.repo, "tools/vendor/aletha.mjs"), "process.exit(0);\n");
      const rerun = scratch.evidence(["rerun"]);
      expect(rerun.status).toBe(1);
      expect(rerun.stderr).toBe(
        `evidence rerun: tools/vendor/aletha.mjs exited 0 but the runs P1, P2 are not keyed to the branch's change now; ${RESTORE}\n`,
      );
      const summary = scratch.evidence(["summary"]);
      expect(summary.status).toBe(1);
      expect(summary.stderr).toBe(
        `evidence summary: tools/vendor/aletha.mjs exited 0 but its summary has no row for P1, P2; ${RESTORE}\n`,
      );
    } finally {
      scratch.cleanup();
    }
  });

  it("run: a bundle that exits 0 while an earlier run of the same proof stands is exit 1", () => {
    const scratch = scratchBundle();
    try {
      writeFileSync(join(scratch.repo, "tools/vendor/aletha.mjs"), 'console.log("✔ P1");\n');
      const again = ["run", "P1", "asserts", "--expect-output", "^ok$", "--", VOLATILE];
      const result = scratch.evidence(again);
      expect(result.status).toBe(1);
      expect(lastLine(result.stderr)).toBe(
        `evidence run: tools/vendor/aletha.mjs exited 0 but it did not write .aletha/evidence/7/P1.txt; ${RESTORE}`,
      );
    } finally {
      scratch.cleanup();
    }
  });

  it("rerun: a bundle that removes the record or a run is exit 1", () => {
    const scratch = scratchBundle();
    try {
      const bundle = join(scratch.repo, "tools/vendor/aletha.mjs");
      const record = join(scratch.repo, bundlePath(7));
      const dropP2 = `import { readFileSync, rmSync, writeFileSync } from "node:fs";
const file = ${JSON.stringify(record)};
const record = JSON.parse(readFileSync(file, "utf8"));
record.runs = record.runs.filter((r) => r.id !== "P2");
writeFileSync(file, JSON.stringify(record, null, 2) + "\\n");
rmSync(${JSON.stringify(join(scratch.repo, transcriptPath(7, "P2")))});
console.log("✔ P1");
`;
      writeFileSync(bundle, dropP2);
      const lost = scratch.evidence(["rerun"]);
      expect(lost.status).toBe(1);
      expect(lastLine(lost.stderr)).toBe(
        `evidence rerun: tools/vendor/aletha.mjs exited 0 but .aletha/evidence/7/evidence.json lost P2; ${RESTORE}`,
      );
      scratch.git("checkout", "--", ".aletha");
      writeFileSync(
        bundle,
        `import { rmSync } from "node:fs";\nrmSync(${JSON.stringify(record)});\n`,
      );
      const gone = scratch.evidence(["rerun"]);
      expect(gone.status).toBe(1);
      expect(lastLine(gone.stderr)).toBe(
        `evidence rerun: tools/vendor/aletha.mjs exited 0 but .aletha/evidence/7/evidence.json is gone; ${RESTORE}`,
      );
    } finally {
      scratch.cleanup();
    }
  });

  it("rerun: a record the bundle leaves invalid names the restore; a held lock is no fault of the bundle", () => {
    const scratch = scratchBundle();
    try {
      const bundle = join(scratch.repo, "tools/vendor/aletha.mjs");
      const record = join(scratch.repo, bundlePath(7));
      writeFileSync(
        bundle,
        `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(record)}, "{");\nconsole.log("✔ P1");\n`,
      );
      const invalid = scratch.evidence(["rerun"]);
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain(
        "evidence rerun: tools/vendor/aletha.mjs exited 0 but its record cannot be read: the evidence bundle is invalid:",
      );
      expect(lastLine(invalid.stderr).endsWith(RESTORE)).toBe(true);
      scratch.git("checkout", "--", ".aletha");
      const lock = join(scratch.repo, ".aletha/.cache/evidence/7/lock");
      const hold = `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync(${JSON.stringify(join(lock, ".."))}, { recursive: true });\nwriteFileSync(${JSON.stringify(lock)}, "${process.pid}\\n");\nconsole.log("✔ P1");\n`;
      writeFileSync(bundle, hold);
      const held = scratch.evidence(["rerun"]);
      expect(held.status).toBe(1);
      expect(lastLine(held.stderr)).toMatch(
        /^evidence rerun: tools\/vendor\/aletha\.mjs finished and may have written \.aletha\/evidence\/7\/evidence\.json, but reading it back could not take its lock: \.aletha\/\.cache\/evidence\/7\/lock is held by pid \d+ for more than 10 s\. Run again when that process has ended; .*rm \.aletha\/\.cache\/evidence\/7\/lock$/,
      );
      expect(held.stderr).not.toContain(RESTORE);
    } finally {
      scratch.cleanup();
    }
  }, 30_000);

  it("rerun: exit 1 passes when the product names a run whose rewrite it dropped, and only then", () => {
    const scratch = scratchBundle();
    try {
      // The product's own `run`, and a `rerun` that prints its dropped-rewrite line (#542) or not.
      const vendor = join(scratch.repo, "tools/vendor");
      renameSync(join(vendor, "aletha.mjs"), join(vendor, "aletha-product.mjs"));
      const DROPPED = "P1: rewrite dropped; a run of P1 was captured while rerun ran, and it stays";
      const fake = `if (process.argv[3] === "rerun") {
  console.log(process.env.PROBE_DROP ? ${JSON.stringify(DROPPED)} : "✖ P1");
  process.exit(1);
}
await import("./aletha-product.mjs");
`;
      writeFileSync(join(vendor, "aletha.mjs"), fake);
      const asserted = ["run", "P1", "asserts", "--expect-output", "^ok$", "--", VOLATILE];
      expect(scratch.evidence(asserted).status).toBe(0);
      expect(scratch.evidence(["run", "P2", "exit only", "--", VOLATILE]).status).toBe(0);
      const dropped = scratch.evidence(["rerun"], { PROBE_DROP: "1" });
      expect(dropped.status).toBe(1);
      expect(dropped.stdout).toBe(`${DROPPED}\n`);
      expect(dropped.stderr).toBe("");
      const unexplained = scratch.evidence(["rerun"]);
      expect(unexplained.status).toBe(1);
      expect(lastLine(unexplained.stderr)).toBe(
        `evidence rerun: tools/vendor/aletha.mjs exited 1 but every run in the record passes; ${RESTORE}`,
      );
    } finally {
      scratch.cleanup();
    }
  });

  it("rerun: a same-proof run that lands while the proofs run is not judged, in either direction; a transcript the bundle rewrote itself is", () => {
    const scratch = scratchBundle();
    try {
      // The product's own `run`; its `rerun` reports P1 and P2 kept while another `run` of P1
      // lands (#542: a new transcript and a new record entry), written here, by event. With
      // PROBE_ENTRY unset only the transcript changes, as a bundle that rewrote it itself would.
      const vendor = join(scratch.repo, "tools/vendor");
      renameSync(join(vendor, "aletha.mjs"), join(vendor, "aletha-product.mjs"));
      const p1 = join(scratch.repo, transcriptPath(7, "P1"));
      const record = join(scratch.repo, bundlePath(7));
      const fake = `import { readFileSync, rmSync, writeFileSync } from "node:fs";
if (process.argv[3] === "rerun") {
  const fails = process.env.PROBE_LANDS === "failing";
  writeFileSync(${JSON.stringify(p1)}, fails ? "nope\\n" : "Duration 9 ms\\nok\\n");
  if (process.env.PROBE_ENTRY) {
    const bundle = JSON.parse(readFileSync(${JSON.stringify(record)}, "utf8"));
    if (process.env.PROBE_ENTRY === "delete") {
      bundle.runs.shift();
      rmSync(${JSON.stringify(p1)});
    } else bundle.runs[0].sourceHash = "f".repeat(64);
    writeFileSync(${JSON.stringify(record)}, JSON.stringify(bundle, null, 2) + "\\n");
  }
  const mark = fails ? "✔" : "✖";
  console.log(mark + " P1 exit 0, output matches /^ok$/ → .aletha/evidence/7/P1.txt (transcript kept)");
  console.log("✔ P2 exit 0 → .aletha/evidence/7/P2.txt (transcript kept)");
  process.exit(fails ? 0 : 1);
}
await import("./aletha-product.mjs");
`;
      writeFileSync(join(vendor, "aletha.mjs"), fake);
      const asserted = ["run", "P1", "asserts", "--expect-output", "^ok$", "--", VOLATILE];
      const capture = () => {
        expect(scratch.evidence(asserted).status).toBe(0);
        expect(scratch.evidence(["run", "P2", "exit only", "--", VOLATILE]).status).toBe(0);
      };
      capture();
      const bundleOnly = scratch.evidence(["rerun"], { PROBE_LANDS: "failing" });
      expect(bundleOnly.status).toBe(1);
      expect(lastLine(bundleOnly.stderr)).toBe(
        `evidence rerun: tools/vendor/aletha.mjs exited 0 but a run in the record fails; ${RESTORE}`,
      );
      capture();
      const failingLands = scratch.evidence(["rerun"], {
        PROBE_LANDS: "failing",
        PROBE_ENTRY: "1",
      });
      expect([failingLands.status, failingLands.stderr]).toEqual([0, ""]);
      capture();
      const passingLands = scratch.evidence(["rerun"], {
        PROBE_LANDS: "passing",
        PROBE_ENTRY: "1",
      });
      expect([passingLands.status, passingLands.stderr]).toEqual([1, ""]);
      capture();
      const lostKept = scratch.evidence(["rerun"], {
        PROBE_LANDS: "failing",
        PROBE_ENTRY: "delete",
      });
      expect(lastLine(lostKept.stderr)).toBe(
        `evidence rerun: tools/vendor/aletha.mjs exited 0 but .aletha/evidence/7/evidence.json lost P1; ${RESTORE}`,
      );
    } finally {
      scratch.cleanup();
    }
  });

  it("rerun: a proof that changes the tree is refused as that, naming the new file, not blamed on the bundle", () => {
    const scratch = scratchBundle();
    try {
      const moves = ["run", "P3", "moves the tree", "--", 'touch "moved-$$.txt"'];
      expect(scratch.evidence(moves).status).toBe(0);
      const rerun = scratch.evidence(["rerun"]);
      expect(rerun.status).toBe(1);
      expect(lastLine(rerun.stderr)).toMatch(
        /^evidence rerun: the working tree changed while the proofs ran \(git status: \?\? moved-\d+\.txt\), so the runs are not keyed to the branch's change now; /,
      );
      expect(rerun.stderr).not.toContain(RESTORE);
      writeFileSync(join(scratch.repo, "gone.txt"), "x\n");
      const removes = ["run", "P4", "removes a file", "--", "rm -f gone.txt"];
      expect(scratch.evidence(removes).status).toBe(0);
      writeFileSync(join(scratch.repo, "gone.txt"), "x\n");
      const again = scratch.evidence(["rerun"]);
      expect(again.status).toBe(1);
      expect(lastLine(again.stderr)).toContain("gone: ?? gone.txt");
    } finally {
      scratch.cleanup();
    }
  });

  it("passes a refusal after other lines on stdout and stderr through unchanged, as a lock refusal of rerun", () => {
    const scratch = scratchBundle();
    try {
      const late =
        'console.log("✔ P1");\nconsole.error("Debugger listening");\nconsole.error("evidence rerun: lock held");\nprocess.exit(1);\n';
      writeFileSync(join(scratch.repo, "tools/vendor/aletha.mjs"), late);
      const rerun = scratch.evidence(["rerun"]);
      expect(rerun.status).toBe(1);
      expect(rerun.stdout).toBe("✔ P1\n");
      expect(rerun.stderr).toBe("Debugger listening\nevidence rerun: lock held\n");
    } finally {
      scratch.cleanup();
    }
  });

  it("passes the vendored CLI's own refusal through unchanged", () => {
    const scratch = scratchBundle();
    try {
      scratch.git("update-ref", "-d", "refs/remotes/origin/main");
      const before = scratch.files();
      const run = scratch.evidence(["run", "P3", "x", "--", "true"]);
      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toMatch(
        /^evidence run: changeHash is keyed to the branch's change against its merge base with refs\/remotes\/origin\/main, which cannot be found: .*; fetch it: git fetch origin main\n$/s,
      );
      expect(scratch.files()).toEqual(before);
    } finally {
      scratch.cleanup();
    }
  });
});
