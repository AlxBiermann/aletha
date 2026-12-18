import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { GateRefusal, runGate } from "./index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const MAP = ".agents/skills/verify-demo/features/greet.md";
const COVERED = "src/greet/index.js";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-gate-builtin-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/**
 * The environment without inherited `GIT_*` variables or user git config, with a fixed identity,
 * and without what would make `evidence check` judge this ticket's branch, pass unread or read
 * another policy: the branch GitHub Actions names, the marker of a proof run, a gate's judge.
 */
const DROPPED = ["GITHUB_ACTIONS", "GITHUB_HEAD_REF", "ALETHA_EVIDENCE_RUN", "ALETHA_GATE_JUDGE"];
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && !DROPPED.includes(key),
    ),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
};

/** Every test here starts the CLI as a child process, some several times. */
const SPAWNS = { timeout: 60_000 };

const MAP_LINT = { id: "feature-map", use: "aletha/map-lint" };
const MAP_DRIFT = { id: "map-drift", use: "aletha/map-drift" };
const CHECKS = [MAP_LINT, MAP_DRIFT];

function git(dir: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * A copy of `fixtures/feature-map/repo` (one map covering `src/greet/**`) with `gate.json`
 * holding `checks`, committed on `main` with `refs/remotes/origin/main` at it, on `feature`.
 */
function demoRepo(name: string, checks: object[] = CHECKS): string {
  const dir = join(SCRATCH, name);
  cpSync(join(REPO_ROOT, "fixtures/feature-map/repo"), dir, { recursive: true });
  writeFileSync(join(dir, "gate.json"), JSON.stringify({ schema: 1, checks }));
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "switch", "-q", "-c", "feature");
  return dir;
}

/** Runs `aletha <args>` from sources in `dir`: exit code and stdout and stderr in order. */
function aletha(dir: string, ...args: string[]) {
  const result = runCli(args, { cwd: dir, env: { ...ENV, NO_COLOR: "1", FORCE_COLOR: "0" } });
  return { code: result.status, out: result.output };
}

/** A fake CLI entry script running `body`, written to the scratch folder. */
function fakeCli(name: string, body: string): string {
  const file = join(SCRATCH, `${name}.mjs`);
  writeFileSync(file, body);
  return file;
}

describe("built-in checks through aletha gate run", SPAWNS, () => {
  it("built-in map lint and map drift are green on a clean repo, run by the running CLI", () => {
    const dir = demoRepo("green");
    expect(aletha(dir, "gate", "run", "--config", "gate.json")).toEqual({
      code: 0,
      out: "✔ feature-map\n✔ map-drift\n\ngate: GREEN\n",
    });
  });

  it("a red built-in map lint shows what the standalone command prints, with its default fix", () => {
    const dir = demoRepo("lint-red", [MAP_LINT]);
    appendFileSync(join(dir, MAP), "\nTODO\n");
    const standalone = aletha(dir, "map", "lint");
    expect(standalone.code).toBe(1);
    expect(aletha(dir, "gate", "run", "--config", "gate.json")).toEqual({
      code: 1,
      out: [
        "✖ feature-map",
        "",
        "✖ feature-map",
        standalone.out.trim(),
        "fix: repair what each finding names in the map file: frontmatter (covers, last_verified, status), the four H2 sections in order, no placeholders; format: .agents/skills/verify-aletha/features/README.md",
        "",
        "gate: RED (feature-map)",
        "",
      ].join("\n"),
    });
  });

  it("a red built-in map drift shows what the standalone command prints; base defaults to origin/main", () => {
    const dir = demoRepo("drift-red", [{ ...MAP_DRIFT, fix: "own fix" }]);
    appendFileSync(join(dir, COVERED), "// changed\n");
    git(dir, "commit", "-qam", "covered only");
    const standalone = aletha(dir, "map", "drift", "--base", "refs/remotes/origin/main");
    expect(standalone.code).toBe(1);
    const gate = aletha(dir, "gate", "run", "--config", "gate.json");
    expect(gate).toEqual({
      code: 1,
      out: `✖ map-drift\n\n✖ map-drift\n${standalone.out.trim()}\nfix: own fix\n\ngate: RED (map-drift)\n`,
    });
    expect(gate.out).toContain(`${MAP}: covered files changed since refs/remotes/origin/main`);
  });

  it("built-in map drift takes the check's base, and --changed's --base over it", () => {
    const dir = demoRepo("drift-base", [{ ...MAP_DRIFT, base: "main" }]);
    appendFileSync(join(dir, COVERED), "// changed\n");
    git(dir, "commit", "-qam", "covered only");
    expect(aletha(dir, "gate", "run", "--config", "gate.json").out).toContain(
      `${MAP}: covered files changed since main`,
    );
    git(dir, "branch", "later");
    const changed = aletha(
      dir,
      "gate",
      "run",
      "--config",
      "gate.json",
      "--changed",
      "--base",
      "later",
    );
    expect(changed).toEqual({ code: 0, out: "✔ map-drift\n\ngate: GREEN\n" });
  });

  it("built-in map drift takes the policy base behind the check's base and --base", () => {
    const dir = demoRepo("drift-policy-base", [
      MAP_DRIFT,
      { ...MAP_DRIFT, id: "own-drift", base: "main" },
    ]);
    const policy = JSON.parse(
      readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8"),
    ) as Record<string, unknown>;
    mkdirSync(join(dir, ".aletha"), { recursive: true });
    writeFileSync(
      join(dir, ".aletha/policy.json"),
      JSON.stringify({ ...policy, base: "refs/heads/main" }),
    );
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    appendFileSync(join(dir, COVERED), "// changed\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "covered only");
    const gate = aletha(dir, "gate", "run", "--config", "gate.json");
    expect(gate.code).toBe(1);
    expect(gate.out).toContain(`${MAP}: covered files changed since refs/heads/main`);
    expect(gate.out).toContain(`${MAP}: covered files changed since main`);
    git(dir, "branch", "later");
    const changed = aletha(
      dir,
      "gate",
      "run",
      "--config",
      "gate.json",
      "--changed",
      "--base",
      "later",
    );
    expect(changed).toEqual({ code: 0, out: "✔ map-drift\n✔ own-drift\n\ngate: GREEN\n" });
  });

  it("built-in checks run under --changed although no changed file matters to them", () => {
    const dir = demoRepo("changed");
    writeFileSync(join(dir, "notes.txt"), "untracked\n");
    expect(aletha(dir, "gate", "run", "--config", "gate.json", "--changed")).toEqual({
      code: 0,
      out: "✔ feature-map\n✔ map-drift\n\ngate: GREEN\n",
    });
    appendFileSync(join(dir, MAP), "\nTBD\n");
    const red = aletha(dir, "gate", "run", "--config", "gate.json", "--changed");
    expect(red.code).toBe(1);
    expect(red.out).toMatch(/^✖ feature-map\n✔ map-drift\n/);
  });

  it("built-in map lint takes its dir", () => {
    const dir = demoRepo("lint-dir", [{ ...MAP_LINT, dir: "docs" }]);
    mkdirSync(join(dir, "docs"));
    const gate = aletha(dir, "gate", "run", "--config", "gate.json");
    expect(gate.code).toBe(1);
    expect(gate.out).toContain("map lint: no feature-map files in docs\n");
  });
});

describe("built-in checks through runGate", SPAWNS, () => {
  it("a built-in whose CLI exits 0 without its result line is red, naming the line", async () => {
    const dir = demoRepo("no-result-line");
    const cliEntry = fakeCli("silent-ok", "console.log('all fine, honestly');\n");
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry });
    expect(result.green).toBe(false);
    expect(result.report).toContain(
      "✖ feature-map\nall fine, honestly\naletha map lint exited 0 without its result line (^map lint ok: [1-9]\\d* file\\(s\\)$)\nfix: repair",
    );
    expect(result.report).toContain(
      "✖ map-drift\nall fine, honestly\naletha map drift exited 0 without its result line (^map drift ok: [1-9]\\d* map file\\(s\\), )\nfix: update",
    );
  });

  it("a built-in whose CLI throws is a red check, not an exception of the runner", async () => {
    const dir = demoRepo("crash", [MAP_LINT]);
    const cliEntry = fakeCli("crash", "throw new Error('boom in the CLI');\n");
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry });
    expect(result.green).toBe(false);
    expect(result.report).toContain("Error: boom in the CLI");
    expect(result.report).toMatch(/\n\ngate: RED \(feature-map\)$/);
  });

  it("a built-in still running at the budget's end is killed; later checks are not run", async () => {
    const dir = demoRepo("slow");
    // A real hang in a child process: the budget kill is a wall-clock deadline on another process.
    const cliEntry = fakeCli("hang", "setTimeout(() => {}, 30_000);\n");
    const started = performance.now();
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry, budgetSeconds: 1 });
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(result.green).toBe(false);
    expect(result.report).toContain(
      '✖ feature-map\ntimed out after the gate\'s budget of 1 s\nfix: raise "budgetSeconds" (or pass --budget <s>); a built-in check always runs in full\n',
    );
    expect(result.report).toContain("✖ map-drift\nnot run: the gate's budget of 1 s was spent\n");
  });

  it("a relative cliEntry of a built-in resolves against the caller's directory, not cwd", async () => {
    const dir = demoRepo("relative-entry", [MAP_LINT]);
    const cliEntry = relative(process.cwd(), BIN);
    expect(cliEntry.startsWith("/")).toBe(false);
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry });
    expect(result).toEqual({ report: "✔ feature-map\n\ngate: GREEN", green: true, red: [] });
  });

  it("refuses a built-in check when no CLI entry script is known", async () => {
    const dir = demoRepo("no-entry");
    const argv = process.argv;
    process.argv = [process.execPath];
    try {
      await expect(runGate("gate.json", { cwd: dir, env: ENV })).rejects.toThrow(
        new GateRefusal(
          "gate: check feature-map runs the aletha CLI, but no entry script is known; pass cliEntry",
        ),
      );
    } finally {
      process.argv = argv;
    }
  });
});

// The built-ins corrections, skills and codeowners, on copies of this repo's own files.
const SELF_HOST = [
  { id: "corrections", use: "aletha/corrections" },
  { id: "skills", use: "aletha/skills" },
  { id: "codeowners", use: "aletha/codeowners" },
];
const SELF_HOST_FILES = [
  ".agents/skills",
  ".aletha/corrections.jsonl",
  ".aletha/policy.json",
  ".github/CODEOWNERS",
];
const CORRECTIONS_FIX = "fix: line format: see the `correct` skill";
const SKILLS_FIX = "fix: correct the SKILL.md frontmatter";
const CODEOWNERS_FIX =
  "fix: aletha gate codeowners --policy .aletha/policy.json > .github/CODEOWNERS";
const SELF_HOST_GREEN = "✔ corrections\n✔ skills\n✔ codeowners\n\ngate: GREEN\n";

/**
 * A scratch git work tree with this repo's skills, queue, policy and CODEOWNERS, and `gate.json`:
 * `gate codeowners --check` lists the tree's files with git.
 */
function selfHostTree(name: string, checks: object[] = SELF_HOST): string {
  const dir = join(SCRATCH, name);
  for (const file of SELF_HOST_FILES) {
    cpSync(join(REPO_ROOT, file), join(dir, file), { recursive: true });
  }
  writeFileSync(join(dir, "gate.json"), JSON.stringify({ schema: 1, checks }));
  initScratchGit({ cwd: dir, env: ENV, quiet: true });
  return dir;
}

/** Breaks all three: a line that is no JSON, a skill whose name is not its folder, a hand edit. */
function breakTree(dir: string): void {
  appendFileSync(join(dir, ".aletha/corrections.jsonl"), "not json\n");
  mkdirSync(join(dir, ".agents/skills/bad-skill"));
  writeFileSync(
    join(dir, ".agents/skills/bad-skill/SKILL.md"),
    "---\nname: other-name\ndescription: Checks things. Use when probing.\n---\n\nBody.\n",
  );
  appendFileSync(join(dir, ".github/CODEOWNERS"), "/extra @someone\n");
}

/** The trimmed `out` without its one line matching `line`; throws when none does. */
function withoutLine(out: string, line: RegExp): string {
  const lines = out.trim().split("\n");
  const index = lines.findIndex((candidate) => line.test(candidate));
  if (index === -1) throw new Error(`no line ${line.source} in:\n${out}`);
  return lines.filter((_candidate, at) => at !== index).join("\n");
}

describe("built-ins corrections, skills and codeowners through aletha gate run", SPAWNS, () => {
  it("are green on this repo's files", () => {
    const dir = selfHostTree("self-green");
    expect(aletha(dir, "gate", "run", "--config", "gate.json")).toEqual({
      code: 0,
      out: SELF_HOST_GREEN,
    });
  });

  it("a red one shows its command's lines once: no count line, no second fix line", () => {
    const dir = selfHostTree("self-red");
    breakTree(dir);
    const corrections = aletha(dir, "correct", "check", "--file", ".aletha/corrections.jsonl");
    const skills = aletha(dir, "skills", "lint");
    const codeowners = aletha(dir, "gate", "codeowners", "--check", ".github/CODEOWNERS");
    expect([corrections.code, skills.code, codeowners.code]).toEqual([1, 1, 1]);
    const skillsLines = withoutLine(skills.out, /^skills lint: 1 finding\(s\) in \d+ skill\(s\)$/);
    const codeownersLines = withoutLine(codeowners.out, /^ {2}fix: aletha gate codeowners /);
    const gate = aletha(dir, "gate", "run", "--config", "gate.json");
    expect(gate).toEqual({
      code: 1,
      out: [
        "✖ corrections",
        "✖ skills",
        "✖ codeowners",
        "",
        "✖ corrections",
        corrections.out.trim(),
        CORRECTIONS_FIX,
        "",
        "✖ skills",
        skillsLines,
        SKILLS_FIX,
        "",
        "✖ codeowners",
        codeownersLines,
        CODEOWNERS_FIX,
        "",
        "gate: RED (corrections, skills, codeowners)",
        "",
      ].join("\n"),
    });
    expect(gate.out).toContain('found:    "/extra @someone"');
    expect(gate.out).toContain('`name` "other-name" must equal the folder name "bad-skill"');
    expect(gate.out).not.toMatch(/finding\(s\)|^ {2}fix:/m);
  });

  it("a row's own fix replaces the built-in's", () => {
    const dir = selfHostTree("self-own-fix", [{ ...SELF_HOST[2], fix: "regenerate it" }]);
    appendFileSync(join(dir, ".github/CODEOWNERS"), "/extra @someone\n");
    const gate = aletha(dir, "gate", "run", "--config", "gate.json");
    expect(gate.code).toBe(1);
    expect(gate.out).toMatch(/\nfix: regenerate it\n\ngate: RED \(codeowners\)\n$/);
  });

  it("--root: they judge the judged tree, never the caller's", () => {
    const judge = selfHostTree("judge-broken");
    breakTree(judge);
    const clean = selfHostTree("judged-clean");
    const run = ["gate", "run", "--config", "gate.json", "--root"];
    expect(aletha(judge, ...run, clean)).toEqual({ code: 0, out: SELF_HOST_GREEN });
    const cleanJudge = selfHostTree("judge-clean");
    const broken = selfHostTree("judged-broken");
    breakTree(broken);
    const red = aletha(cleanJudge, ...run, broken);
    expect(red.code).toBe(1);
    expect(red.out).toMatch(/^✖ corrections\n✖ skills\n✖ codeowners\n/);
    expect(red.out).toContain("\n.aletha/corrections.jsonl:");
  });

  it("--root: codeowners renders the judged tree's policy, not the judge's", () => {
    const judge = selfHostTree("policy-judge");
    const moved = selfHostTree("policy-moved");
    const policyFile = join(moved, ".aletha/policy.json");
    const policy = JSON.parse(readFileSync(policyFile, "utf8")) as Record<string, unknown>;
    writeFileSync(policyFile, JSON.stringify({ ...policy, codeOwner: "someone-else" }));
    const run = ["gate", "run", "--config", "gate.json", "--root", moved, "--only", "codeowners"];
    const stale = aletha(judge, ...run);
    expect(stale.code).toBe(1);
    expect(stale.out).toContain('expected: "* @someone-else"');
    const rendered = runCli(["gate", "codeowners"], { cwd: moved, env: ENV });
    expect(rendered.status).toBe(0);
    writeFileSync(join(moved, ".github/CODEOWNERS"), rendered.stdout);
    expect(aletha(judge, ...run)).toEqual({ code: 0, out: "✔ codeowners\n\ngate: GREEN\n" });
  });

  // #559: `skills lint` once read the skills of the git root around the judged tree.
  const SKILLS_ONLY = [{ id: "skills", use: "aletha/skills" }];
  const MISNAMED = "---\nname: other-name\ndescription: Checks things. Use when probing.\n---\n";

  it("aletha/skills lints the judged folder: its invalid skill is red inside a repository whose skills are valid", () => {
    const judge = selfHostTree("folder-judge", SKILLS_ONLY);
    const judged = join(selfHostTree("folder-outer-valid"), "judged");
    mkdirSync(join(judged, ".agents/skills/bad-skill"), { recursive: true });
    writeFileSync(join(judged, ".agents/skills/bad-skill/SKILL.md"), MISNAMED);
    expect(aletha(judge, "gate", "run", "--config", "gate.json", "--root", judged)).toEqual({
      code: 1,
      out: [
        "✖ skills",
        "",
        "✖ skills",
        '.agents/skills/bad-skill/SKILL.md: `name` "other-name" must equal the folder name "bad-skill"',
        SKILLS_FIX,
        "",
        "gate: RED (skills)",
        "",
      ].join("\n"),
    });
  });

  it("aletha/skills lints the judged folder: without .agents/skills it is green inside a repository whose skills are invalid", () => {
    const judge = selfHostTree("folder-judge-green", SKILLS_ONLY);
    const outer = selfHostTree("folder-outer-invalid");
    breakTree(outer);
    const judged = join(outer, "judged");
    mkdirSync(judged);
    const run = ["gate", "run", "--config", "gate.json", "--root"];
    expect(aletha(judge, ...run, outer).code).toBe(1);
    expect(aletha(judge, ...run, judged)).toEqual({ code: 0, out: "✔ skills\n\ngate: GREEN\n" });
  });
});

describe("built-in aletha/evidence through aletha gate run", SPAWNS, () => {
  const EVIDENCE_FIX =
    'fix: aletha evidence run <P-id> "<claim>" -- <command>, or aletha evidence rerun';
  const GREEN = { code: 0, out: "✔ evidence\n\ngate: GREEN\n" };
  const run = ["gate", "run", "--config", "gate.json"];

  /** This repo's policy with `branchPrefix` set to `prefix`. */
  function policyWith(prefix: string): string {
    const policy = JSON.parse(
      readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8"),
    ) as object;
    return JSON.stringify({ ...policy, branchPrefix: prefix });
  }

  /** The demo repo with a policy whose `branchPrefix` is `prefix`, on its branch `feature`. */
  function evidenceRepo(name: string, prefix = "agent/"): string {
    const dir = demoRepo(name, [{ id: "evidence", use: "aletha/evidence" }]);
    mkdirSync(join(dir, ".aletha"), { recursive: true });
    writeFileSync(join(dir, ".aletha/policy.json"), policyWith(prefix));
    return dir;
  }

  it("aletha/evidence is green off a ticket branch, red without a record and green with a current one", () => {
    const dir = evidenceRepo("evidence");
    expect(aletha(dir, ...run)).toEqual(GREEN);
    git(dir, "switch", "-q", "-c", "agent/7-probe");
    const standalone = aletha(dir, "evidence", "check");
    expect(standalone.code).toBe(1);
    expect(standalone.out).toMatch(/^\.aletha\/evidence\/7\/evidence\.json is missing; /);
    expect(aletha(dir, ...run)).toEqual({
      code: 1,
      out: `✖ evidence\n\n✖ evidence\n${standalone.out.trim()}\n${EVIDENCE_FIX}\n\ngate: RED (evidence)\n`,
    });
    expect(aletha(dir, "evidence", "run", "P1", "true succeeds", "--", "true").code).toBe(0);
    expect(aletha(dir, ...run)).toEqual(GREEN);
  });

  it("aletha/evidence is red on a failed run, with the run's line and the built-in's fix", () => {
    const dir = evidenceRepo("evidence-failed");
    git(dir, "switch", "-q", "-c", "agent/7-probe");
    expect(aletha(dir, "evidence", "run", "P1", "false succeeds", "--", "false").code).toBe(1);
    const gate = aletha(dir, ...run);
    expect(gate.code).toBe(1);
    expect(gate.out).toContain(
      '\n.aletha/evidence/7/evidence.json: P1: exit 1, expected 0; capture it again: aletha evidence run P1 "<claim>" -- <command>\n',
    );
    expect(gate.out).toMatch(/\nfix: aletha evidence run <P-id> .*\n\ngate: RED \(evidence\)\n$/);
  });

  it("aletha/evidence under --root takes the branch prefix from the judge's policy, not the judged tree's", () => {
    const judge = evidenceRepo("evidence-judge");
    const judged = evidenceRepo("evidence-judged", "zz/");
    git(judged, "switch", "-q", "-c", "agent/7-probe");
    // Alone, the judged tree's own policy says this is no ticket branch.
    expect(aletha(judged, "evidence", "check")).toEqual({
      code: 0,
      out: 'evidence ok: branch "agent/7-probe" is not zz/<N>-…\n',
    });
    // An inherited judge that names the judged tree changes nothing: the runner sets its own.
    const gate = runCli([...run, "--root", judged], {
      cwd: judge,
      env: { ...ENV, NO_COLOR: "1", FORCE_COLOR: "0", ALETHA_GATE_JUDGE: judged },
    });
    expect(gate.status).toBe(1);
    expect(gate.stdout).toContain("\n.aletha/evidence/7/evidence.json is missing; ");
    expect(gate.stdout).toMatch(/\ngate: RED \(evidence\)\n$/);
  });
});

describe("built-ins corrections, skills and codeowners through runGate", SPAWNS, () => {
  it("run as process.execPath plus the running entry, also under --root; no CLI of the tree or PATH", async () => {
    const judge = selfHostTree("entry-judge");
    const judged = selfHostTree("entry-judged");
    // Decoys that would turn every check green; the gate is red only if none of them runs.
    const decoy =
      "#!/bin/sh\necho DECOY; echo 'corrections ok: 0 line(s)'; echo 'skills ok: 0 skill(s)'; echo 'codeowners ok: .github/CODEOWNERS'\n";
    const decoyBin = join(SCRATCH, "decoy-bin");
    mkdirSync(decoyBin);
    for (const file of [
      join(decoyBin, "aletha"),
      join(decoyBin, "node"),
      join(judged, "node_modules/.bin/aletha"),
      join(judged, "tools/vendor/aletha.mjs"),
      join(judged, "packages/cli/src/bin.ts"),
    ]) {
      mkdirSync(resolve(file, ".."), { recursive: true });
      writeFileSync(file, decoy, { mode: 0o755 });
    }
    const cliEntry = fakeCli(
      "probe",
      "console.log(JSON.stringify({ node: process.execPath, entry: process.argv[1], args: process.argv.slice(2), cwd: process.cwd() }));\nprocess.exitCode = 1;\n",
    );
    const env = { ...ENV, PATH: `${decoyBin}:${ENV.PATH ?? ""}` };
    const result = await runGate("gate.json", { cwd: judge, root: judged, env, cliEntry });
    expect(result.green).toBe(false);
    expect(result.report).not.toContain("DECOY");
    const runs = result.report
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as unknown);
    const run = (args: string[]) => ({
      node: process.execPath,
      entry: cliEntry,
      args,
      cwd: judged,
    });
    expect(runs).toEqual([
      run(["correct", "check", "--file", ".aletha/corrections.jsonl"]),
      run(["skills", "lint", "--root", "."]),
      run(["gate", "codeowners", "--check", ".github/CODEOWNERS"]),
    ]);
  });

  it("one that exits 0 without its result line is red, naming the line", async () => {
    const dir = selfHostTree("self-no-result-line");
    const cliEntry = fakeCli("self-silent-ok", "console.log('all fine, honestly');\n");
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry });
    expect(result.green).toBe(false);
    expect(result.report).toContain(
      `✖ corrections\nall fine, honestly\naletha correct check exited 0 without its result line (^corrections ok: [0-9]+ line\\(s\\)$)\n${CORRECTIONS_FIX}\n`,
    );
    expect(result.report).toContain(
      `✖ skills\nall fine, honestly\naletha skills lint exited 0 without its result line (^skills ok: )\n${SKILLS_FIX}\n`,
    );
    expect(result.report).toContain(
      `✖ codeowners\nall fine, honestly\naletha gate codeowners exited 0 without its result line (^codeowners ok: \\.github\\/CODEOWNERS$)\n${CODEOWNERS_FIX}\n`,
    );
  });
});

describe("built-in aletha/delos-receipt through aletha gate run", SPAWNS, () => {
  const DELOS_FIX =
    "fix: follow the fix in the receipt line above; for a new receipt run delos run or MCP verify_run, then commit .delos/receipts/<N>.*";
  const run = ["gate", "run", "--config", "gate.json"];

  /** This repo's policy, without `.delos/keys/**` among its protected paths when `unprotected`. */
  function policyText(unprotected: boolean): string {
    const text = readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8");
    if (!unprotected) return text;
    const policy = JSON.parse(text) as { protectedPaths: string[] };
    const protectedPaths = policy.protectedPaths.filter((path) => !path.startsWith(".delos/"));
    return JSON.stringify({ ...policy, protectedPaths });
  }

  /**
   * The demo repo with one `aletha/delos-receipt` row (`minIsolation` from `options`) and this
   * repo's policy (`unprotected`: without `.delos/keys/**` protected) on
   * `refs/remotes/origin/main`, checked out on `main`.
   */
  function delosRepo(name: string, options: object = {}, unprotected = false): string {
    const dir = demoRepo(name, [{ id: "delos", use: "aletha/delos-receipt", ...options }]);
    git(dir, "switch", "-q", "main");
    mkdirSync(join(dir, ".aletha"), { recursive: true });
    writeFileSync(join(dir, ".aletha/policy.json"), policyText(unprotected));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "policy");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    return dir;
  }

  it("aletha/delos-receipt is green off a ticket branch and red on one without a receipt", () => {
    const dir = delosRepo("delos", { minIsolation: "container" });
    expect(aletha(dir, ...run)).toEqual({ code: 0, out: "✔ delos\n\ngate: GREEN\n" });
    git(dir, "switch", "-q", "-c", "agent/7-probe");
    const standalone = aletha(dir, "receipt", "check", "--min-isolation", "container");
    expect(standalone.code).toBe(1);
    expect(standalone.out).toMatch(
      /^receipt receipt-missing: \.delos\/receipts\/7\.json is missing; /,
    );
    expect(aletha(dir, ...run)).toEqual({
      code: 1,
      out: `✖ delos\n\n✖ delos\n${standalone.out.trim()}\n${DELOS_FIX}\n\ngate: RED (delos)\n`,
    });
  });

  it("aletha/delos-receipt shows receipt check's refusal of unprotected keys under the red row", () => {
    const dir = delosRepo("delos-unprotected", {}, true);
    git(dir, "switch", "-q", "-c", "agent/7-probe");
    const refusal =
      'receipt check: .delos/keys/** is not a protected path in .aletha/policy.json on refs/remotes/origin/main. Fix: add ".delos/keys/**" to protectedPaths and merge it';
    expect(aletha(dir, ...run)).toEqual({
      code: 1,
      out: `✖ delos\n\n✖ delos\n${refusal}\n${DELOS_FIX}\n\ngate: RED (delos)\n`,
    });
  });

  it("aletha/delos-receipt passes --min-isolation to receipt check, none without minIsolation", async () => {
    const cliEntry = fakeCli(
      "delos-args",
      "console.log(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 1;\n",
    );
    const argsOf = async (dir: string) => {
      const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry });
      expect(result.green).toBe(false);
      return result.report.split("\n").find((line) => line.startsWith("["));
    };
    expect(await argsOf(delosRepo("delos-gvisor", { minIsolation: "gvisor" }))).toBe(
      '["receipt","check","--min-isolation","gvisor"]',
    );
    expect(await argsOf(delosRepo("delos-default"))).toBe(
      '["receipt","check","--min-isolation","none"]',
    );
  });
});
