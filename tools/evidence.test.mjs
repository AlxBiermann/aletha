import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EVIDENCE_RUN_ENV,
  NO_APP_CONFIG,
  SUMMARY_LINES,
  proofEnv,
  renderSummary,
  rewriteReason,
  shellJoin,
  upsertRun,
} from "./evidence.mjs";
import { parseWorkflowYaml } from "./ci/workflow-yaml.mjs";
import { branchKeys } from "./lib/change-key.mjs";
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

describe("upsertRun", () => {
  it("replaces a run with the same id and adds new ids", () => {
    const runs = [{ id: "P1", exitCode: 1 }, { id: "P2" }];
    const replaced = upsertRun(runs, { id: "P1", exitCode: 0 });
    expect(replaced.map((r) => r.id)).toEqual(["P1", "P2"]);
    expect(replaced[0].exitCode).toBe(0);
    expect(upsertRun(runs, { id: "P3" }).map((r) => r.id)).toEqual(["P1", "P2", "P3"]);
  });

  it("orders runs by the number in their id", () => {
    const runs = upsertRun(upsertRun([{ id: "P10" }], { id: "P2" }), { id: "P1" });
    expect(runs.map((r) => r.id)).toEqual(["P1", "P2", "P10"]);
  });
});

describe("renderSummary", () => {
  const run = {
    id: "P1",
    claim: "README | names AGENTS.md",
    command: "grep -q AGENTS.md README.md",
    expectExit: 0,
    exitCode: 0,
    transcript: transcriptPath(7, "P1"),
  };

  it("renders a table row and a transcript per run", () => {
    const text = renderSummary([run, { ...run, id: "P2", exitCode: 1 }], () => "ok\n");
    expect(text).toContain("| id | claim | command | result |");
    const row = "| P1 | README \\| names AGENTS.md | `grep -q AGENTS.md README.md` | ✔ exit 0 |";
    expect(text).toContain(row);
    expect(text).toContain("✖ exit 1, expected 0");
    expect(text).toContain("<code>P2</code> transcript");
  });

  it("shows the output regex in the result column", () => {
    const asserted = { ...run, expectOutput: "^(ok|fine)$" };
    expect(renderSummary([asserted], () => "ok\n")).toContain(
      "| ✔ exit 0, output matches `/^(ok\\|fine)$/` |",
    );
    expect(renderSummary([asserted], () => "no\n")).toContain(
      "| ✖ exit 0, output does not match `/^(ok\\|fine)$/` |",
    );
  });

  it("truncates long transcripts and points to the file", () => {
    const long = Array.from({ length: SUMMARY_LINES + 5 }, (_, i) => `line ${i}`).join("\n");
    const text = renderSummary([run], () => long);
    expect(text).toContain(`line ${SUMMARY_LINES - 1}\n`);
    expect(text).not.toContain(`line ${SUMMARY_LINES}\n`);
    expect(text).toContain("… 5 more lines in `.aletha/evidence/7/P1.txt`");
  });

  it("marks a missing transcript", () => {
    expect(renderSummary([run], () => null)).toContain("(transcript missing)");
  });
});

// A proof with a volatile line: a counter outside the repo, like vitest's `Duration` or a temp path.
// PROBE_OUT and PROBE_EXIT change its verdict and exit code without touching the repo.
const VOLATILE = `n=$(cat "$COUNTER"); echo $((n + 1)) > "$COUNTER"; echo "Duration $n ms"; echo "\${PROBE_OUT:-ok}"; exit "\${PROBE_EXIT:-0}"`;

/**
 * A scratch git repo with this repo's `tools/` and policy on a ticket branch of #7, holding a
 * committed bundle: P1 asserts its output (`^ok$`), P2 only its exit code. Git reads no global
 * config; the environment is minimal, so CI's GITHUB_HEAD_REF never names the branch.
 */
function scratchBundle() {
  const dir = mkdtempSync(join(tmpdir(), "aletha-rerun-"));
  const repo = join(dir, "repo");
  const source = join(import.meta.dirname, "..");
  const skip = /[\\/](vendor|fixtures)$|\.test\.mjs$/;
  cpSync(join(source, "tools"), join(repo, "tools"), {
    recursive: true,
    filter: (path) => !skip.test(path),
  });
  cpSync(join(source, POLICY_FILE), join(repo, POLICY_FILE));
  const counter = join(dir, "counter");
  writeFileSync(counter, "0");
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    COUNTER: counter,
  };
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "probe");
  git("config", "user.email", "probe@example.invalid");
  git("add", "-A");
  git("commit", "-qm", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-qb", `${loadPolicy(repo).branchPrefix}7-probe`);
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
  const asserted = ["run", "P1", "asserts", "--expect-output", "^ok$", "--", VOLATILE];
  expect(evidence(asserted).status).toBe(0);
  expect(evidence(["run", "P2", "exit only", "--", VOLATILE]).status).toBe(0);
  git("add", "-A");
  git("commit", "-qm", "chore(evidence): #7");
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

  it("P3: rewriteReason names the first change, or null to keep", () => {
    const stored = { exitCode: 0, changeHash: "a".repeat(64), expectOutput: "^ok$" };
    const same = { stored, storedTranscript: "x\nok\n", exitCode: 0, output: "y\nok\n" };
    const keys = { change: stored.changeHash, content: "c".repeat(64), record: stored.changeHash };
    const keep = { ...same, keys, refresh: false };
    expect(rewriteReason(keep)).toBeNull();
    expect(rewriteReason({ ...keep, refresh: true })).toBe("--refresh");
    const moved = { change: "b".repeat(64), content: "c".repeat(64), record: "b".repeat(64) };
    expect(rewriteReason({ ...keep, keys: moved })).toBe("the branch's change differs");
    const old = { ...stored, changeHash: undefined, sourceHash: "a".repeat(64) };
    expect(rewriteReason({ ...keep, stored: old })).toBe("no changeHash");
    expect(rewriteReason({ ...keep, exitCode: 1 })).toBe("exit code 0 → 1");
    expect(rewriteReason({ ...keep, output: "no\n" })).toBe("output no longer matches /^ok$/");
    expect(rewriteReason({ ...keep, storedTranscript: "no\n" })).toBe("output matches /^ok$/ now");
    const bare = { ...keep, stored: { ...stored, expectOutput: undefined }, output: "other\n" };
    expect(rewriteReason(bare)).toBeNull();
  });

  it("branch change key: rewriteReason keeps a content-key run while the judge reads it, rewrites it once the judge knows the change key", () => {
    const content = "c".repeat(64);
    const stored = { exitCode: 0, changeHash: content };
    const run = { stored, storedTranscript: "ok\n", exitCode: 0, output: "ok\n", refresh: false };
    const keys = { change: "a".repeat(64), content, record: content };
    expect(rewriteReason({ ...run, keys })).toBeNull();
    expect(rewriteReason({ ...run, keys: { ...keys, record: keys.change } })).toBe(
      "recorded with the other key",
    );
  });

  it("branch change key: run and review.mjs hash record the content key until origin/main has tools/lib/change-key.mjs; rerun then rewrites to the change key", () => {
    const scratch = scratchBundle();
    try {
      const branch = scratch.git("branch", "--show-current").trim();
      writeFileSync(join(scratch.repo, "notes.mjs"), "export const notes = 1;\n");
      scratch.git("add", "notes.mjs");
      scratch.git("commit", "-qm", "branch adds notes.mjs");
      const keys = branchKeys(scratch.repo);
      expect(keys.change).not.toBe(keys.content);
      // origin/main without the module: the judge CI uses reads only the content key.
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
      expect(hash()).toBe(keys.content);
      const asserted = ["run", "P1", "asserts", "--expect-output", "^ok$", "--", VOLATILE];
      expect(scratch.evidence(asserted).status).toBe(0);
      expect(scratch.runs()[0].changeHash).toBe(keys.content);
      expect(scratch.evidence(["rerun"]).stdout).toContain("P1.txt (transcript kept)");
      // origin/main with the module: the change key from now on.
      scratch.git("update-ref", "refs/remotes/origin/main", "main");
      expect(hash()).toBe(keys.change);
      const rerun = scratch.evidence(["rerun"]);
      expect(rerun.status).toBe(0);
      expect(rerun.stdout).toContain("P1.txt (transcript rewritten: recorded with the other key)");
      expect(scratch.runs().map((r) => r.changeHash)).toEqual([keys.change, keys.change]);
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
        `evidence: not an ${loadPolicy(scratch.repo).branchPrefix}<N>-… branch, nothing to re-run\n`,
      );
      expect(lastLine(off.stdout)).toMatch(pattern);
      scratch.git("switch", "-q", branch);
      expect(scratch.git("status", "--porcelain")).toBe("");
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
