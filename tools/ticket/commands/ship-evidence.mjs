// What `ticket.mjs ship` runs in this checkout around its evidence: the re-run and its commit, a
// recorded criteria change, the owner's summary, the PR's evidence section, and the gate.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runBundle } from "../../lib/bundle.mjs";
import { criteriaPath, readBundle, readSummary, runFailure } from "../../lib/evidence-bundle.mjs";
import { changedFiles } from "../../lib/git.mjs";
import { ROOT, run } from "../../lib/sh.mjs";
import { say } from "../cli.mjs";
import { criteriaVerdict, recordCriteriaChange } from "../criteria.mjs";
import { frozenCriteria, liveCriteria, today } from "../frozen-criteria.mjs";
import { Refusal, gitOk, parsePorcelainZ, tail } from "../github.mjs";
import { summaryDecision } from "../summary.mjs";

/** Paths with uncommitted changes (tracked or untracked) outside `exceptDir`. */
export function dirtyOutside(exceptDir) {
  const porcelain = gitOk(["status", "--porcelain=v1", "-z", "-uall"]);
  return parsePorcelainZ(porcelain).filter((path) => !path.startsWith(exceptDir));
}

/** The summary of #n for the PR body (`summaryDecision`); refuses when it is missing or invalid. */
export function shipSummary(n) {
  const decision = summaryDecision({
    issue: n,
    read: readSummary(ROOT, n),
    changed: changedFiles(),
  });
  if (decision.refuse) throw new Refusal(decision.cause, decision.next);
  return decision;
}

/** The PR's evidence: the markdown of `evidence.mjs summary`, the run count, the failing ids. */
export function shipEvidence(n) {
  const summary = run("node", ["tools/evidence.mjs", "summary"]);
  if (summary.code !== 0) {
    throw new Refusal(
      `evidence summary failed:\n${tail(summary.out, 20)}`,
      "fix the evidence bundle, then ship again",
    );
  }
  const runs = readBundle(ROOT, n).bundle?.runs ?? [];
  const failed = runs
    .filter((r) => runFailure(r, readFileSync(join(ROOT, r.transcript), "utf8")) !== null)
    .map((r) => r.id);
  return { summary: summary.stdout, total: runs.length, failed };
}

/** The script `ship` runs this checkout's gate with: the launcher `pnpm gate` runs (#385, #386). */
export const GATE_LAUNCHER = "tools/gate/launch.mjs";

/** A gate's verdict line: `gate: GREEN`, or `gate: RED (<ids>)` with the red ids. */
const VERDICT = /^gate: (?:GREEN|RED \(([^)]*)\))$/;

/**
 * The verdict of a gate run `{ code, stdout }` as the launcher guarantees it: `line` is the last
 * line of stdout when it is a verdict line (an earlier `gate: RED (<id>)` may be a nested
 * report's), else null; green only on exit 0 with `gate: GREEN` there; red with the ids of a
 * `gate: RED (<ids>)` there, else with `["gate"]`: a run without a verdict (a crash, a missing
 * bundle, output after the verdict) is red. Pure.
 */
export function gateVerdict({ code, stdout }) {
  const last = stdout.trimEnd().split("\n").at(-1) ?? "";
  const verdict = VERDICT.exec(last);
  const line = verdict === null ? null : last;
  if (code === 0 && line === "gate: GREEN") return { green: true, failed: [], line };
  return { green: false, failed: verdict?.[1]?.split(", ") ?? ["gate"], line };
}

/**
 * Runs this checkout's gate through the launcher with `args`: `gateVerdict` and `out`, the report
 * with the launcher's own messages. `exec` runs a command as `run` of `tools/lib/sh.mjs` does.
 */
export function launchGate(args, exec = run) {
  const gate = exec("node", [GATE_LAUNCHER, ...args]);
  return { ...gateVerdict(gate), out: gate.out };
}

/** Runs the whole gate and prints its report; refuses unless its verdict is green. */
export function runGate() {
  const gate = launchGate([]);
  process.stdout.write(gate.out);
  if (!gate.green) {
    const missing = gate.line === null ? ": the run ended without a verdict line" : "";
    throw new Refusal(
      `gate is red${missing}`,
      "fix each failing check at its cause (the report names the fix), commit, then ship again",
    );
  }
}

/**
 * `ship --criteria-changed "<reason>"`: appends the issue's current criteria to `criteria.json`
 * with `reason`, before the evidence commit carries it; records nothing when they already match.
 */
function recordChange(n, body, reason) {
  const frozen = frozenCriteria(n);
  if (frozen === null) {
    const { cause, next } = criteriaVerdict({ frozen, liveHash: "", issue: n });
    throw new Refusal(cause, next);
  }
  const updated = recordCriteriaChange(frozen, {
    liveHash: liveCriteria(n, body).hash,
    reason,
    at: today(),
  });
  if (updated === null) {
    say("ship: the proof criteria pass as they are; --criteria-changed records nothing");
    return;
  }
  writeFileSync(join(ROOT, criteriaPath(n)), `${JSON.stringify(updated, null, 2)}\n`);
  say(`ship: criteria change recorded in ${criteriaPath(n)}: ${reason}`);
}

/** How long `usage record` may take before `ship` ends it (exit 124) and goes on. */
const USAGE_TIMEOUT_MS = 30_000;

/**
 * The warning lines of a `usage record` run (the bundle runner's result): its stderr lines; with empty
 * stderr and a non-zero exit, its output with the runner's note (a timeout, a spawn error), or
 * the exit code; the missing bundle. Pure.
 */
export function usageWarnings(usage) {
  if ("missing" in usage) return [usage.missing];
  const exited = usage.code === 0 ? "" : usage.out.trim() || `exited ${String(usage.code)}`;
  return (usage.stderr.trimEnd() || exited).split("\n").filter(Boolean);
}

/**
 * Records the token usage of this work tree's sessions since their last stop into the ticket's
 * usage file with the vendored `usage record` (#640, #656), so the evidence commit carries it.
 * A missing usage line must not block a merge: each warning line is printed as `ship: usage: `
 * and `ship` goes on whatever the exit code.
 */
function recordUsage() {
  const usage = runBundle(["usage", "record", "--allow-none"], ROOT, ROOT, {
    timeout: USAGE_TIMEOUT_MS,
  });
  for (const line of usageWarnings(usage)) say(`ship: usage: ${line}`);
}

/** (3) evidence re-run, a criteria change recorded, the sessions' usage, all committed */
export function rerunEvidence(s, criteriaChange) {
  const { n, evidenceDir } = s;
  say("ship: re-running evidence");
  const rerun = run("node", ["tools/evidence.mjs", "rerun"]);
  process.stdout.write(rerun.out);
  if (rerun.code !== 0) {
    throw new Refusal(
      "evidence re-run failed",
      'fix the cause, re-capture with node tools/evidence.mjs run <P-id> "<claim>" -- <command>, commit, then ship again',
    );
  }
  if (criteriaChange !== undefined) recordChange(n, s.issue.body ?? "", criteriaChange);
  recordUsage();
  if (gitOk(["status", "--porcelain", "-uall", "--", evidenceDir]).trim()) {
    gitOk(["add", "-A", "--", evidenceDir]);
    gitOk(["commit", "-m", `chore(evidence): #${n}`, "--", evidenceDir]);
  }
  const leftovers = dirtyOutside(evidenceDir);
  if (leftovers.length) {
    throw new Refusal(
      `proof commands left changes in the working tree:\n${leftovers.map((p) => `  ${p}`).join("\n")}`,
      "proof commands must not modify the repo; run them against temp copies, restore these files, then ship again",
    );
  }
}
