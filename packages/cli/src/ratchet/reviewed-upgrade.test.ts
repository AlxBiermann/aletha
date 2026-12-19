import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_BASE,
  UPGRADE_MAX_BYTES,
  UPGRADE_PATH,
  initialPolicy,
  parseBaseline,
  serializeBaseline,
} from "@aletha/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const CONFIG = "eslint.config.ratchet.mjs";
const PRESET = ".aletha/ratchet/ruff.toml";
const PIN = "uv.lock";
const POLICY = ".aletha/policy.json";
const BASELINE = ".aletha/baseline.json";
const FILES = [CONFIG, PRESET, PIN];
const REASON = "Review pins\n\u001b[31mreason\u202e";
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.org",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.org",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

function fixture(name: string) {
  return resolve(import.meta.dirname, "../../../../fixtures/ratchet", name);
}
const STATIC = ["--eslint-json", fixture("admit-after.json")];
const EXEC = ["--sarif", fixture("sarif-three.json")];
const OLD = ["--eslint-json", fixture("admit-before.json")];
const BEFORE = [...OLD, "--sarif", fixture("sarif-two.json"), fixture("sarif-golangci.json")];
const BASE = ["--base", DEFAULT_BASE];
const IF_CHANGED = "--admit-new-rules-if-changed";
const REVIEWED = "--reviewed-upgrade";
const PATHS = [CONFIG, PIN, ".aletha/ratchet"];

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" }).trim();
}
function commit(cwd: string, message: string) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", message);
}
function run(cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  return runCli(["ratchet", ...args], { cwd, env: { ...ENV, ...extra } });
}
function read(cwd: string, file: string) {
  return readFileSync(join(cwd, file), "utf8");
}
function snapshot(cwd: string, file: string, reports: string[]) {
  accept(cwd, ["update", "--init", "--baseline", file, ...reports]);
}
function withHistory(file: string, cleared: string[]) {
  const { counts, values } = parseBaseline(JSON.parse(readFileSync(file, "utf8")));
  return serializeBaseline(counts, new Set(cleared), values);
}

/** Build S and a separate pinned candidate. The expected target is an independent all-tools run. */
function prepare(root: string) {
  const cwd = join(root, "template");
  mkdirSync(join(cwd, ".aletha/ratchet"), { recursive: true });
  initScratchGit({ cwd, env: ENV, quiet: true, branch: "main" });
  const policy = initialPolicy({ repo: "example/repo" });
  policy.protectedPaths = [UPGRADE_PATH, ...FILES, ".aletha/gate.json"];
  writeFileSync(join(cwd, POLICY), JSON.stringify(policy));
  for (const path of [...FILES, ".aletha/gate.json", "source.js"])
    writeFileSync(join(cwd, path), "old\n");
  writeFileSync(join(cwd, ".gitignore"), "ignored\n");
  writeFileSync(join(cwd, ".gitattributes"), `${CONFIG} filter=probe diff=probe\n`);
  const before = join(root, "before.json");
  snapshot(cwd, before, BEFORE);
  writeFileSync(join(cwd, BASELINE), withHistory(before, ["retired", "no-var"]));
  commit(cwd, "S");
  git(cwd, "tag", "start");
  git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
  git(cwd, "switch", "-qc", "candidate");
  for (const path of FILES) writeFileSync(join(cwd, path), `new ${path}\n$Id$\n`);
  commit(cwd, "pinned candidate");
  const first = join(root, "static.json");
  const second = join(root, "exec.json");
  const all = join(root, "all.json");
  snapshot(cwd, first, STATIC);
  snapshot(cwd, second, EXEC);
  snapshot(cwd, all, [...STATIC, ...EXEC]);
  const args = ["plan-upgrade", ...BASE, "--before", before, "--reason", REASON];
  const proposal = accept(cwd, [...args, "--static", first, "--exec", second]);
  const target = withHistory(all, ["retired", "golangci-lint/funlen"]);
  git(cwd, "switch", "-q", "main");
  writeFileSync(join(cwd, UPGRADE_PATH), proposal);
  commit(cwd, "A: approval alone");
  git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
  git(cwd, "switch", "-qc", "consume");
  git(cwd, "restore", "--source=candidate", "--", ...FILES);
  rmSync(join(cwd, UPGRADE_PATH));
  commit(cwd, "reviewed configs and removal");
  return { cwd, target, proposal, args, all };
}

const root = mkdtempSync(join(tmpdir(), "aletha-upgrade-"));
const copies: string[] = [];
afterEach(() => {
  for (const cwd of copies.splice(0)) rmSync(cwd, { recursive: true, force: true });
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});
const template = prepare(root);

/** Start each case at the config-only commit, before installing the target. */
function scratch() {
  const cwd = mkdtempSync(join(root, "case-"));
  copies.push(cwd);
  cpSync(template.cwd, cwd, { recursive: true });
  return { ...template, cwd };
}

function check(mode = "static+exec", reports = STATIC, paths = PATHS) {
  return ["check", ...reports, ...BASE, IF_CHANGED, ...paths, REVIEWED, mode];
}
function accept(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
  const result = run(cwd, args, env);
  expect(result.status, result.output).toBe(0);
  return result.stdout;
}
function refuse(cwd: string, why: RegExp, args = check()) {
  const result = run(cwd, args);
  expect(result.status, result.output).toBe(1);
  expect(result.stderr).toMatch(why);
  expect(result.stdout).toBe("");
}
function consumer() {
  const repo = scratch();
  writeFileSync(join(repo.cwd, BASELINE), repo.target);
  commit(repo.cwd, "install exact target");
  return repo;
}
function consumeAgain(cwd: string) {
  git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
  git(cwd, "restore", "--source=consume", "--", ...FILES, BASELINE, POLICY);
  rmSync(join(cwd, UPGRADE_PATH));
  commit(cwd, "consume revised approval");
}
function approve(cwd: string, text: string | Buffer) {
  git(cwd, "switch", "-qc", "revised", "start");
  writeFileSync(join(cwd, UPGRADE_PATH), text);
  commit(cwd, "revised proposal");
  consumeAgain(cwd);
}

/** A trace of real Git invocations detects a second name lookup even when the ref stays put. */
function checkedOnce(cwd: string, args: string[]) {
  const trace = join(cwd, ".git/trace");
  const out = accept(cwd, args, {
    GIT_TRACE2_EVENT: trace,
    GIT_DIR: "/missing",
    GIT_INDEX_FILE: "/missing",
  });
  const commands = readFileSync(trace, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { event: string; argv?: string[] });
  expect(
    commands.filter(
      ({ event, argv }) => event === "start" && argv?.some((arg) => arg.includes(DEFAULT_BASE)),
    ),
  ).toHaveLength(1);
  return out;
}

describe("accepts the exact reviewed transition", () => {
  it("uses one base and the same measured target for both rows, with only the running row's reports", () => {
    const { cwd, target } = consumer();
    const sha = git(cwd, "rev-parse", DEFAULT_BASE);
    const index = readFileSync(join(cwd, ".git/index"));
    writeFileSync(join(cwd, "ignored"), "not an input");
    git(cwd, "config", "filter.probe.clean", "touch .git/ran; cat");
    git(cwd, "config", "core.fsmonitor", "./must-not-run");
    git(cwd, "config", "diff.probe.command", "touch .git/ran");
    git(cwd, "config", "diff.external", "touch .git/ran");
    for (const out of [checkedOnce(cwd, check()), accept(cwd, check("exec+static", EXEC, FILES))]) {
      expect(out).toContain(
        `reviewed upgrade at ${sha}: Review pins\\u{a}\\u{1b}[31mreason\\u{202e}`,
      );
      expect(out).toContain("admitted src/a.js: complexity 1 → 2; added measurements: 11");
      expect(out).toContain("admitted app/api.py: ruff/C901 0 → 1");
      expect(out).toContain("admitted src/c.js: no-var 0 → 1");
      expect(out).toContain("ratchet base ok:");
      expect(out).not.toContain("run `aletha ratchet update`");
    }
    expect(read(cwd, BASELINE)).toBe(target);
    expect(target).toContain('"cleared": [\n    "golangci-lint/funlen",\n    "retired"');
    expect(readFileSync(join(cwd, ".git/index"))).toEqual(index);
    expect(existsSync(join(cwd, ".git/ran"))).toBe(false);
    expect(existsSync(join(cwd, UPGRADE_PATH))).toBe(false);
  });

  it.each(["static", "exec"])("accepts a single %s snapshot only in its own mode", (phase) => {
    const { cwd, args, all } = consumer();
    git(cwd, "switch", "-q", "candidate");
    git(cwd, "update-ref", DEFAULT_BASE, "start");
    approve(cwd, accept(cwd, [...args, `--${phase}`, all]));
    expect(accept(cwd, check(phase, [...STATIC, ...EXEC]))).toContain("reviewed upgrade at");
    refuse(cwd, /configured phases/, check(`${phase}+${phase === "static" ? "exec" : "static"}`));
    refuse(
      cwd,
      /configured phases/,
      check(phase === "static" ? "exec" : "static", [...STATIC, ...EXEC]),
    );
  });
});

describe("refuses an untrusted transition", () => {
  it("never trusts the branch's record or an approval retained or tampered with on HEAD", () => {
    const { cwd, proposal } = consumer();
    writeFileSync(join(cwd, UPGRADE_PATH), proposal);
    commit(cwd, "retain");
    refuse(cwd, /complexity 2 > 1 allowed on/);
    writeFileSync(join(cwd, UPGRADE_PATH), "{}");
    commit(cwd, "tamper");
    refuse(cwd, /proposal edits admit no new rules/);
    git(cwd, "update-ref", DEFAULT_BASE, "start");
    refuse(cwd, /complexity 2 > 1 allowed on/);
  });

  it.each([UPGRADE_PATH, PIN, CONFIG, PRESET])(
    "does not borrow branch protection for %s",
    (path) => {
      const { cwd, proposal } = consumer();
      git(cwd, "switch", "-qc", "weak", "start");
      const policy = JSON.parse(read(cwd, POLICY)) as { protectedPaths: string[] };
      policy.protectedPaths = policy.protectedPaths.filter((entry) => entry !== path);
      writeFileSync(join(cwd, POLICY), JSON.stringify(policy));
      commit(cwd, "weaker S");
      const text = proposal.replace(git(cwd, "rev-parse", "start"), git(cwd, "rev-parse", "HEAD"));
      writeFileSync(join(cwd, UPGRADE_PATH), text);
      commit(cwd, "approval");
      consumeAgain(cwd);
      refuse(cwd, /must be owner-protected/);
    },
  );

  it("requires creation alone on the parent, not a simultaneous code change", () => {
    const { cwd, proposal } = consumer();
    git(cwd, "switch", "-qc", "mixed", "start");
    writeFileSync(join(cwd, UPGRADE_PATH), proposal);
    writeFileSync(join(cwd, "source.js"), "new");
    commit(cwd, "approve with code");
    consumeAgain(cwd);
    refuse(cwd, /approval must add only/);
  });

  it("rejects even a tree-identical intervening merge", () => {
    const { cwd } = consumer();
    git(cwd, "switch", "-q", "main");
    git(cwd, "commit", "--allow-empty", "-qm", "intervening commit");
    consumeAgain(cwd);
    refuse(cwd, /immediate first parent/);
  });

  it("requires A itself to be an ancestor even if another approval has the same tree", () => {
    const { cwd } = consumer();
    const other = git(cwd, "commit-tree", "main^{tree}", "-p", "start", "-m", "different approval");
    git(cwd, "update-ref", DEFAULT_BASE, other);
    refuse(cwd, /merge-base --is-ancestor/);
  });

  it("rejects missing history and never substitutes a tag for a missing ref", () => {
    const { cwd } = consumer();
    writeFileSync(join(cwd, ".git/shallow"), `${git(cwd, "rev-parse", "main")}\n`);
    refuse(cwd, /non-shallow/);
    rmSync(join(cwd, ".git/shallow"));
    git(cwd, "update-ref", `refs/tags/${DEFAULT_BASE}`, "main");
    git(cwd, "update-ref", "-d", DEFAULT_BASE);
    refuse(cwd, /show-ref/);
  });

  it.each([POLICY, UPGRADE_PATH, BASELINE])("fails closed on a missing Git blob: %s", (path) => {
    const { cwd } = consumer();
    const oid = git(cwd, "rev-parse", `main:${path}`);
    rmSync(join(cwd, ".git/objects", oid.slice(0, 2), oid.slice(2)));
    refuse(cwd, /failed|cannot|missing/);
  });

  it.each(["malformed", "oversized", "invalid UTF-8", "unknown field"] as const)(
    "rejects a %s proposal on the base",
    (kind) => {
      const { cwd, proposal } = consumer();
      const text = {
        malformed: "{",
        oversized: proposal.padEnd(UPGRADE_MAX_BYTES + 1),
        "invalid UTF-8": Buffer.concat([Buffer.from(proposal), Buffer.from([255])]),
        "unknown field": proposal.replace('"schema": 1', '"schema": 1, "command": "never"'),
      }[kind];
      approve(cwd, text);
      refuse(cwd, /invalid upgrade|exceeds 4194304 bytes/);
    },
  );

  it.each([POLICY, UPGRADE_PATH])("rejects a symlinked %s at the base", (path) => {
    const { cwd, proposal } = consumer();
    git(cwd, "switch", "-qc", "symlink", "start");
    if (path === POLICY) {
      renameSync(join(cwd, POLICY), join(cwd, "policy"));
      symlinkSync("../policy", join(cwd, POLICY));
      commit(cwd, "symlinked policy");
      writeFileSync(
        join(cwd, UPGRADE_PATH),
        proposal.replace(git(cwd, "rev-parse", "start"), git(cwd, "rev-parse", "HEAD")),
      );
    } else symlinkSync("../source.js", join(cwd, path));
    commit(cwd, "approval");
    consumeAgain(cwd);
    refuse(cwd, /not a regular file/);
  });

  it.each(["source.js", "extra\nfile", ".aletha/gate.json", POLICY])(
    "rejects extra edit %s",
    (file) => {
      const { cwd } = consumer();
      writeFileSync(join(cwd, file), "changed");
      commit(cwd, "extra edit");
      refuse(cwd, /unexpected edit/);
    },
  );

  it.each([
    "rename",
    "omitted",
    "substitute",
    "wrong blob",
    "mode",
    "symlink",
    "baseline mode",
    "baseline link",
  ])("rejects %s even with the approved reports", (kind) => {
    const { cwd } = consumer();
    const file = join(cwd, kind.startsWith("baseline") ? BASELINE : PIN);
    if (kind === "rename") renameSync(join(cwd, "source.js"), join(cwd, "renamed.js"));
    if (kind === "omitted") git(cwd, "restore", "--source=main", "--", PIN);
    if (kind === "substitute") renameSync(file, join(cwd, "yarn.lock"));
    if (kind === "wrong blob") writeFileSync(file, "same totals, different pins");
    if (kind.endsWith("mode")) chmodSync(file, 0o755);
    if (kind.endsWith("link")) {
      renameSync(file, join(cwd, "ignored"));
      symlinkSync(kind === "symlink" ? "ignored" : "../ignored", file);
    }
    commit(cwd, "different tree");
    refuse(cwd, /unexpected edit|approved blob|regular file|without symlinks/);
  });

  it.each(["staged", "unstaged", "untracked", "hidden", "proposal"])("rejects %s work", (kind) => {
    const { cwd, proposal } = consumer();
    if (kind === "hidden") git(cwd, "update-index", "--skip-worktree", "source.js");
    if (kind === "proposal") writeFileSync(join(cwd, UPGRADE_PATH), proposal);
    else writeFileSync(join(cwd, kind === "untracked" ? "new" : "source.js"), "dirty");
    if (kind === "staged") git(cwd, "add", "source.js");
    refuse(cwd, /clean/);
  });

  it("accepts Git's exact ident expansion but not an edit that cleaning would discard", () => {
    const { cwd } = consumer();
    writeFileSync(join(cwd, ".git/info/attributes"), `${CONFIG} ident\n`);
    rmSync(join(cwd, CONFIG));
    git(cwd, "restore", "--", CONFIG);
    const oid = git(cwd, "rev-parse", `HEAD:${CONFIG}`);
    const expanded = read(cwd, CONFIG);
    expect(expanded).toContain(`$Id: ${oid} $`);
    expect(accept(cwd, check())).toContain("reviewed upgrade at");
    writeFileSync(join(cwd, CONFIG), expanded.replace(oid, "f".repeat(oid.length)));
    expect(git(cwd, "status", "--porcelain")).toBe("");
    refuse(cwd, /expected clean content/);
  });

  it("requires every approved edit in the trusted row, never a glob or parent folder", () => {
    const { cwd } = consumer();
    for (const path of [".aletha", ".aletha/ratchet/*", ".aletha/gate.json", "other.toml"]) {
      refuse(
        cwd,
        /ruff.toml is not in this row/,
        check("static+exec", STATIC, [path, CONFIG, PIN]),
      );
    }
    refuse(cwd, /uv.lock is not in this row/, check("exec+static", EXEC, [CONFIG, PRESET]));
  });
});

describe("refuses a mismatch", () => {
  it.each(["extra count", "increased measurement", "dropped history", "downgrade", "whitespace"])(
    "refuses %s in the joint target in either phase",
    (kind) => {
      const { cwd, target } = consumer();
      const candidate = JSON.parse(target) as { counts: unknown };
      let changed = target;
      if (kind === "extra count") changed = target.replace('"ruff/C901": 1', '"ruff/C901": 2');
      if (kind === "increased measurement") changed = target.replace("[13, 11]", "[13, 12]");
      if (kind === "dropped history") changed = target.replace(',\n    "retired"', "");
      if (kind === "downgrade") changed = JSON.stringify({ schema: 1, counts: candidate.counts });
      if (kind === "whitespace") changed = `${target}\n`;
      writeFileSync(join(cwd, BASELINE), changed);
      commit(cwd, "different target");
      refuse(cwd, /exact reviewed/);
      refuse(cwd, /exact reviewed/, check("exec+static", EXEC));
    },
  );

  it("refuses the pre-write commit and a target installed only on disk", () => {
    const { cwd, target } = scratch();
    refuse(cwd, /commit the exact reviewed/);
    writeFileSync(join(cwd, BASELINE), target);
    refuse(cwd, /clean committed/);
  });

  it("checks every count in both directions and never reads the other row as its own", () => {
    const { cwd } = consumer();
    refuse(cwd, /configured phases/, check("static"));
    refuse(cwd, /exec reports differ/, check("exec+static", STATIC));
    refuse(cwd, /static reports differ/, check("static+exec", OLD));
    refuse(cwd, /static reports differ/, check("static+exec", [...STATIC, ...EXEC]));
    refuse(
      cwd,
      /exec reports differ/,
      check("exec+static", ["--sarif", fixture("sarif-two.json")]),
    );
    refuse(cwd, /exec reports differ/, check("exec+static", [...EXEC, fixture("sarif-two.json")]));
  });

  it.each([10, 12])("rejects an unapproved second measurement %i at the right count", (value) => {
    const { cwd } = consumer();
    const input = readFileSync(fixture("admit-after.json"), "utf8");
    writeFileSync(
      join(cwd, "ignored"),
      input.replace("complexity of 11", `complexity of ${String(value)}`),
    );
    refuse(
      cwd,
      /static reports differ.*complexity/,
      check("static+exec", ["--eslint-json", "ignored"]),
    );
  });

  it("preserves working-baseline errors for malformed reports, rule-less results and unreadable values", () => {
    const { cwd } = consumer();
    const eslint = (name: string) => check("static+exec", ["--eslint-json", fixture(name)]);
    refuse(cwd, /no rule id/, eslint("parse-error.json"));
    refuse(cwd, /cannot read the measured value/, eslint("measured-unreadable.json"));
    refuse(cwd, /eslint json invalid/, eslint("missing"));
    refuse(cwd, /sarif invalid/, check("exec+static", ["--sarif", fixture("admit-after.json")]));
    refuse(cwd, /twice/, check("exec+static", [...EXEC, fixture("sarif-three.json")]));
    const report = readFileSync(fixture("sarif-three.json"), "utf8");
    const sarif = check("exec+static", ["--sarif", "ignored"]);
    writeFileSync(join(cwd, "ignored"), report.replace('"ruleId": "C901",', ""));
    refuse(cwd, /no rule id/, sarif);
    writeFileSync(
      join(cwd, "ignored"),
      report.replace('"executionSuccessful": true', '"executionSuccessful": false'),
    );
    refuse(cwd, /sarif invalid/, sarif);
  });

  it("requires the exact base, default baseline, conditional paths, one mode and fresh inputs", () => {
    const { cwd } = consumer();
    const bare = ["check", ...STATIC, REVIEWED, "static"];
    refuse(cwd, /requires --base/, [...bare, ...BASE]);
    refuse(cwd, /needs --base/, [...bare, IF_CHANGED, CONFIG]);
    refuse(cwd, /requires --base/, [...bare, "--base", "main", IF_CHANGED, CONFIG]);
    refuse(cwd, /default .aletha/, [...check(), "--baseline", "other"]);
    refuse(cwd, /no input/, check("static", []));
    refuse(cwd, /expected static/, check("static+static"));
    refuse(cwd, /only once/, [...check(), REVIEWED, "exec"]);
    for (const clash of [
      ["--files", "source.js"],
      ["--admit-from", "old"],
      ["--admit-new-rules"],
    ]) {
      refuse(cwd, /exclude each other/, [...check(), ...clash]);
    }
  });
});

function newRuleReport(cwd: string) {
  const messages = [{ ruleId: "prefer-const", message: "Use const" }];
  writeFileSync(join(cwd, "ignored"), JSON.stringify([{ filePath: "source.js", messages }]));
  return ["--eslint-json", "ignored"];
}

describe("keeps ordinary ratcheting", () => {
  it("requires opt-in and does not broaden --admit-from", () => {
    const { cwd } = consumer();
    refuse(cwd, /complexity 2 > 1 allowed on/, ["check", ...STATIC, ...BASE, IF_CHANGED, ...PATHS]);
    const previous = ["--admit-from", fixture("admit-before.json")];
    refuse(cwd, /exclude each other/, ["check", ...EXEC, ...BASE, ...previous]);
    git(cwd, "switch", "-q", "candidate");
    git(cwd, "update-ref", DEFAULT_BASE, "start");
    accept(cwd, ["update", ...STATIC, ...previous]);
    expect(accept(cwd, ["check", ...STATIC, ...BASE, ...previous])).toContain(
      "admitted by the config change: src/a.js: complexity 1 → 2",
    );
  });

  it("allows bootstrap and new rules on an ordinary config change, not a known rise on a lockfile change", () => {
    const { cwd, target } = scratch();
    git(cwd, "switch", "-qc", "ordinary", "start");
    git(cwd, "rm", "-q", BASELINE);
    commit(cwd, "before bootstrap");
    git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
    git(cwd, "restore", "--source=start", "--", BASELINE);
    expect(checkedOnce(cwd, check("static", BEFORE))).toContain("no baseline at");
    commit(cwd, "bootstrap");
    git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
    writeFileSync(join(cwd, PIN), "ordinary change");
    const reports = newRuleReport(cwd);
    accept(cwd, ["update", "--admit-new-rules", ...reports]);
    expect(accept(cwd, check("static", reports))).toContain("new rule prefer-const admitted");
    writeFileSync(join(cwd, BASELINE), target);
    refuse(cwd, /complexity 2 > 1 allowed on/);
  });

  it("allows a proposal alone but blocks combining a local, staged or committed proposal with new-rule admission", () => {
    const { cwd, proposal } = scratch();
    git(cwd, "switch", "-qc", "proposal", "start");
    git(cwd, "update-ref", DEFAULT_BASE, "start");
    writeFileSync(join(cwd, UPGRADE_PATH), proposal);
    const only = check("static", BEFORE, [".aletha"]);
    expect(accept(cwd, only)).toContain("proposal edits admit no new rules");
    const reports = newRuleReport(cwd);
    accept(cwd, ["update", ...reports, "--admit-new-rules"]);
    writeFileSync(join(cwd, CONFIG), "new");
    const args = check("static", reports);
    refuse(cwd, /proposal edits admit no new rules/, args);
    git(cwd, "add", UPGRADE_PATH);
    refuse(cwd, /proposal edits admit no new rules/, args);
    commit(cwd, "branch-only proposal");
    refuse(cwd, /proposal edits admit no new rules/, args);
  });

  it("does not mistake a smudged checkout for a config change or execute its external filter", () => {
    const { cwd } = scratch();
    git(cwd, "switch", "-qc", "filtered", "start");
    git(cwd, "update-ref", DEFAULT_BASE, "start");
    git(cwd, "config", "filter.probe.smudge", "touch .git/ran; echo smudged; cat");
    rmSync(join(cwd, CONFIG));
    git(cwd, "restore", "--", CONFIG);
    expect(read(cwd, CONFIG)).toBe("smudged\nold\n");
    const reports = newRuleReport(cwd);
    accept(cwd, ["update", ...reports, "--admit-new-rules"]);
    refuse(cwd, /prefer-const 1 > 0 allowed on/, [
      "check",
      ...reports,
      ...BASE,
      IF_CHANGED,
      CONFIG,
    ]);
    rmSync(join(cwd, ".git/ran"));
    refuse(cwd, /external checkout filter/, check("static", reports));
    expect(existsSync(join(cwd, ".git/ran"))).toBe(false);
  });

  it("blocks ordinary admission even when the local proposal is ignored", () => {
    const { cwd, proposal } = scratch();
    git(cwd, "switch", "-q", "candidate");
    git(cwd, "update-ref", DEFAULT_BASE, "start");
    writeFileSync(join(cwd, ".git/info/exclude"), `${UPGRADE_PATH}\n`);
    writeFileSync(join(cwd, UPGRADE_PATH), proposal);
    const reports = newRuleReport(cwd);
    accept(cwd, ["update", ...reports, "--admit-new-rules"]);
    refuse(cwd, /proposal edits admit no new rules/, check("static", reports));
  });

  it("allows cancellation alone but never falls back to new-rule admission for a mixed deletion", () => {
    const { cwd } = scratch();
    git(cwd, "switch", "-qc", "cancel", "main");
    git(cwd, "rm", "-q", UPGRADE_PATH);
    commit(cwd, "cancel");
    expect(accept(cwd, check("static", BEFORE))).toContain("proposal edits admit no new rules");
    const reports = newRuleReport(cwd);
    accept(cwd, ["update", ...reports, "--admit-new-rules"]);
    writeFileSync(join(cwd, CONFIG), "unrelated");
    refuse(cwd, /proposal edits admit no new rules/, check("static", reports));
    commit(cwd, "mixed deletion");
    refuse(cwd, /expected the approved blob/, check("static", reports));
  });

  it("does not replay the proposal after the consumption lands", () => {
    const { cwd, target } = consumer();
    git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
    expect(accept(cwd, check())).not.toContain("reviewed upgrade at");
    writeFileSync(join(cwd, BASELINE), target.replace('"ruff/C901": 1', '"ruff/C901": 2'));
    writeFileSync(join(cwd, PIN), "another upgrade");
    commit(cwd, "grow again");
    refuse(cwd, /ruff\/C901 2 > 1 allowed on/);
    git(cwd, "restore", "--source=main", "--", UPGRADE_PATH);
    commit(cwd, "copy old approval");
    refuse(cwd, /proposal edits admit no new rules/);
  });
});
