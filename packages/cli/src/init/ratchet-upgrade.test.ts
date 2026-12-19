import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_BASE,
  GATE_CONFIG_PATH,
  RATCHET_ESLINT_CONFIG_PATH,
  UPGRADE_PATH,
  ratchetCommands,
} from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  BASELINE,
  REPLAY,
  checkout,
  commit,
  consume,
  consumer,
  gate,
  git,
  merge,
  plan,
  put,
  read,
  shell,
  tighten,
} from "./ratchet-upgrade-fixture.ts";
import type { Consumer } from "./ratchet-upgrade-fixture.ts";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(kind: Consumer["project"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aletha-reviewed-")));
  roots.push(root);
  return consumer(root, kind);
}

function green(repo: Consumer, cwd: string, phase: "static" | "exec" = "static") {
  const result = gate(repo, cwd, phase);
  expect(result.status, result.output).toBe(0);
  const row = phase === "static" ? "ratchet" : "ratchet-exec";
  expect(result.stdout).toBe(`✔ ${row}\n\ngate: GREEN\n`);
}

function red(repo: Consumer, cwd: string, reason: string, phase: "static" | "exec" = "static") {
  const result = gate(repo, cwd, phase);
  expect(result.status, result.output).toBe(1);
  expect(result.stdout).toContain(reason);
  expect(result.stdout).toContain(
    phase === "static" ? "gate: RED (ratchet)" : "gate: RED (ratchet-exec)",
  );
}

function baseline(cwd: string): unknown {
  return JSON.parse(read(cwd, BASELINE));
}

/** PR 1 is judged from S before fast-forwarding main. No source or baseline moves with it. */
function proposalOnly(repo: Consumer, path: string) {
  const { candidate, approval, proposal } = plan(repo);
  const diff = (cwd: string) => git(cwd, "diff", "--name-status", DEFAULT_BASE, "HEAD");
  expect(diff(candidate)).toBe(`M\t${path}`);
  expect(diff(approval)).toBe(`A\t${UPGRADE_PATH}`);
  expect(read(approval, UPGRADE_PATH)).toBe(proposal);
  expect(git(approval, "rev-parse", `HEAD:${UPGRADE_PATH}`)).toBe(
    git(approval, "hash-object", "--no-filters", UPGRADE_PATH),
  );
  expect(JSON.parse(proposal)).toMatchObject({
    from: git(approval, "rev-parse", DEFAULT_BASE),
    changes: [{ path, blob: git(candidate, "rev-parse", `HEAD:${path}`) }],
  });
  green(repo, approval);
  if (repo.project === "mixed") green(repo, approval, "exec");
  return { candidate, proposal };
}

function reviewed(repo: Consumer, path: string) {
  const { cwd, output } = consume(repo);
  expect(output).toContain(`reviewed upgrade at ${git(cwd, "rev-parse", DEFAULT_BASE)}:`);
  expect(git(cwd, "diff", "--name-only", DEFAULT_BASE, "HEAD").split("\n").sort()).toEqual(
    [path, UPGRADE_PATH, BASELINE].sort(),
  );
  expect(git(cwd, "status", "--porcelain")).toBe("");
  expect(existsSync(join(cwd, UPGRADE_PATH))).toBe(false);
  return { cwd, output };
}

const source = "src/app.js";
const original = {
  schema: 2,
  counts: { [source]: { "max-params": 1 } },
  values: { [source]: { "max-params": [5] } },
};
const target = {
  schema: 2,
  counts: { [source]: { "max-params": 2 } },
  values: { [source]: { "max-params": [5, 4] } },
};

it("reviewed ESLint threshold: local admission is red at the original judge, the exact approved rise passes", () => {
  const repo = project("eslint");
  const local = checkout(repo, "local");
  expect(baseline(local)).toEqual(original);
  green(repo, local);
  const previous = ".aletha/.cache/previous.json";
  copyFileSync(join(local, ".aletha/.cache/ratchet-eslint.json"), join(local, previous));
  tighten(local);
  red(repo, local, "src/app.js: max-params 2 > 1 allowed");
  shell(local, `${ratchetCommands(repo.lines).update} --admit-from ${previous}`);
  commit(local, "local --admit-from can write, not authorize");
  expect(baseline(local)).toEqual(target);
  red(repo, local, `src/app.js: max-params 2 > 1 allowed on ${DEFAULT_BASE}`);

  const { proposal } = proposalOnly(repo, RATCHET_ESLINT_CONFIG_PATH);
  expect(JSON.parse(proposal)).toHaveProperty("static", target);
  const { cwd, output } = reviewed(repo, RATCHET_ESLINT_CONFIG_PATH);
  expect(output).toContain("admitted src/app.js: max-params 1 → 2; added measurements: 4");
  expect(baseline(cwd)).toEqual(target);
  green(repo, cwd);
  expect(git(cwd, "status", "--porcelain")).toBe("");
});

const ruffConfig = ".aletha/ratchet/ruff.toml";
const probe = {
  "probe.py": {
    "ruff/complex-structure": 1,
    "ruff/too-many-arguments": 1,
    "ruff/too-many-nested-blocks": 1,
    "ruff/too-many-statements": 1,
  },
};
const nested = {
  "src/build/package.py": { "ruff/too-many-arguments": 1 },
  "src/dist/package.py": { "ruff/too-many-arguments": 1 },
  "src/out/package.py": { "ruff/too-many-arguments": 1 },
};

describe("reviewed SARIF upgrade", () => {
  it("replays Ruff 0.17.6 before and after anchoring exclusions on the same tracked tree", () => {
    const repo = project("coverage");
    expect(baseline(repo.judge)).toEqual({ schema: 2, counts: probe, values: {} });
    const { candidate } = proposalOnly(repo, ruffConfig);
    for (const path of ["src/build/package.py", "build/lib/package.py", "probe.py"]) {
      expect(git(candidate, "ls-files", "--error-unmatch", path)).toBe(path);
    }
    red(repo, candidate, "src/build/package.py: ruff/too-many-arguments 1 > 0 allowed");
    const { cwd } = reviewed(repo, ruffConfig);
    expect(baseline(cwd)).toEqual({ schema: 2, counts: { ...probe, ...nested }, values: {} });
    green(repo, cwd);
    const changed = checkout(repo, "wrong-config", "consume");
    put(changed, ruffConfig, read(repo.judge, ruffConfig));
    commit(changed, "omit the approved config");
    red(repo, changed, `${ruffConfig}: expected the approved blob`);
  });

  it("replays the protected pip pin alone: Ruff 0.5.7 to 0.6.0 adds notebook coverage", () => {
    const repo = project("pin");
    const rule = { "ruff/PLR0913": 1 };
    expect(baseline(repo.judge)).toEqual({ schema: 2, counts: { "package.py": rule }, values: {} });
    const { candidate } = proposalOnly(repo, "requirements.txt");
    expect(read(candidate, "requirements.txt")).toBe("ruff==0.6.0\n");
    expect(read(repo.judge, "requirements.txt")).toBe("ruff==0.5.7\n");
    red(repo, candidate, "probe.ipynb: ruff/PLR0913 1 > 0 allowed");
    const { cwd } = reviewed(repo, "requirements.txt");
    expect(baseline(cwd)).toEqual({
      schema: 2,
      counts: { "package.py": rule, "probe.ipynb": rule },
      values: {},
    });
    green(repo, cwd);
  });
});

it("reviewed upgrade across phases: exact independent reports, never a cached or cross-phase substitute", () => {
  const repo = project("mixed");
  const { proposal } = proposalOnly(repo, ruffConfig);
  const clippy = { "src/lib.rs": { "clippy/clippy::too_many_arguments": 2 } };
  expect(JSON.parse(proposal)).toMatchObject({
    static: { counts: { ...original.counts, ...probe, ...nested }, values: original.values },
    exec: { counts: clippy, values: {} },
  });
  const { cwd } = reviewed(repo, ruffConfig);
  expect(baseline(cwd)).toMatchObject({
    counts: { ...original.counts, ...probe, ...nested, ...clippy },
    values: original.values,
  });
  const marker = join(cwd, REPLAY, "exec-started");
  const logs = join(cwd, REPLAY, "exec");
  const execLog = join(logs, "clippy.sarif");
  const cached = join(cwd, ".aletha/.cache/ratchet-clippy/clippy.sarif");
  rmSync(marker); // The all-input writer had to run exec.
  rmSync(cached);
  green(repo, cwd);
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(cached)).toBe(false);
  green(repo, cwd, "exec");
  expect(existsSync(marker)).toBe(true);
  expect(existsSync(cached)).toBe(true);

  // Both substitutions are within the joint allowance. Only exact phase checks catch them.
  const old = join(cwd, REPLAY, "old.sarif");
  copyFileSync(old, join(cwd, REPLAY, "new.sarif"));
  red(repo, cwd, "static reports differ from approval at src/build/package.py");
  rmSync(join(cwd, REPLAY, "new.sarif"));
  red(repo, cwd, "new.sarif");
  expect(existsSync(join(cwd, ".aletha/.cache/ratchet-ruff/ruff.sarif"))).toBe(false);
  green(repo, cwd, "exec");
  copyFileSync(old, execLog);
  red(repo, cwd, "exec reports differ from approval", "exec");

  // A successful copy of an empty directory, then a failing copy. Seed good stale data for both.
  rmSync(execLog);
  copyFileSync(join(repo.judge, REPLAY, "exec/clippy.sarif"), cached);
  red(repo, cwd, "sarif invalid: .aletha/.cache/ratchet-clippy/*.sarif", "exec");
  expect(existsSync(cached)).toBe(false);
  rmSync(logs, { recursive: true });
  copyFileSync(join(repo.judge, REPLAY, "exec/clippy.sarif"), cached);
  red(repo, cwd, "cp:", "exec");
  expect(existsSync(cached)).toBe(false);
});

describe("base judge refuses", () => {
  it("a branch's gate or approval, an extra source edit, padded counts or measurements", () => {
    const repo = project("eslint");
    const { proposal } = proposalOnly(repo, RATCHET_ESLINT_CONFIG_PATH);
    const { cwd } = reviewed(repo, RATCHET_ESLINT_CONFIG_PATH);
    green(repo, cwd);
    function attack(name: string, path: string, text: string, reason: string) {
      const branch = checkout(repo, name, "consume");
      put(branch, path, text);
      commit(branch, name);
      red(repo, branch, reason);
    }
    attack(
      "bypass",
      GATE_CONFIG_PATH,
      JSON.stringify({ schema: 1, checks: [{ id: "ratchet", phase: "static", run: "true" }] }),
      `unexpected edit: "${GATE_CONFIG_PATH}"`,
    );
    attack(
      "self-authorize",
      UPGRADE_PATH,
      proposal.replace("Review eslint", "branch approval"),
      `max-params 2 > 1 allowed on ${DEFAULT_BASE}`,
    );
    attack(
      "source",
      source,
      `${read(cwd, source)}export const unrelated = 1;\n`,
      `unexpected edit: "${source}"`,
    );
    const text = read(cwd, BASELINE);
    attack(
      "count",
      BASELINE,
      text.replace('"max-params": 2', '"max-params": 3').replace("[5, 4]", "[5, 4, 4]"),
      "commit the exact reviewed",
    );
    attack("measurement", BASELINE, text.replace("[5, 4]", "[5, 5]"), "commit the exact reviewed");
  });

  it("ordinary growth and a spent approval even if its exact document is merged again", () => {
    const repo = project("eslint");
    const { proposal } = proposalOnly(repo, RATCHET_ESLINT_CONFIG_PATH);
    const { cwd } = reviewed(repo, RATCHET_ESLINT_CONFIG_PATH);
    green(repo, cwd);
    merge(repo, "consume");
    const growth = checkout(repo, "growth");
    put(growth, source, `${read(growth, source)}export function extra(a,b,c,d) {}\n`);
    commit(growth, "ordinary code growth");
    red(repo, growth, "src/app.js: max-params 3 > 2 allowed");

    // A separately judged rollback makes the old increase meaningful again.
    const rollback = checkout(repo, "rollback");
    git(rollback, "restore", "--source=approval", "--", RATCHET_ESLINT_CONFIG_PATH);
    shell(rollback, ratchetCommands(repo.lines).update);
    commit(rollback, "roll back the threshold and lower its counts");
    green(repo, rollback);
    merge(repo, "rollback");
    const replay = checkout(repo, "replay");
    put(replay, UPGRADE_PATH, proposal);
    commit(replay, "reintroduce the spent proposal alone");
    merge(repo, "replay");
    const again = checkout(repo, "again");
    rmSync(join(again, UPGRADE_PATH));
    git(again, "restore", "--source=consume", "--", RATCHET_ESLINT_CONFIG_PATH, BASELINE);
    commit(again, "try to spend it again");
    red(repo, again, "stale proposal: from must be the immediate first parent");
    const cancel = checkout(repo, "cancel");
    rmSync(join(cancel, UPGRADE_PATH));
    commit(cancel, "cancel without any other change");
    green(repo, cancel);
  });
});
