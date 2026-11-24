// What `ticket.mjs ship` runs in this checkout around its evidence: the re-run and its commit, a
// recorded criteria change, the owner's summary, the PR's evidence section, and the gate.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  criteriaPath,
  judgeBundleSource,
  readBundle,
  readSummary,
  runFailure,
} from "../../lib/evidence-bundle.mjs";
import { changedFiles } from "../../lib/git.mjs";
import { ROOT, run } from "../../lib/sh.mjs";
import { say } from "../cli.mjs";
import { criteriaRequired, criteriaVerdict, recordCriteriaChange } from "../criteria.mjs";
import { frozenCriteria, liveCriteria, today } from "../frozen-criteria.mjs";
import { Refusal, gitOk, parsePorcelainZ, tail } from "../github.mjs";
import { judgeKnowsSummary, summaryDecision } from "../summary.mjs";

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
    judgeKnows: judgeKnowsSummary(judgeBundleSource()),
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

/** Runs the whole gate and prints its report; refuses when it is red. */
export function runGate() {
  const gate = run("node", ["tools/gate/run.mjs"]);
  process.stdout.write(gate.out);
  if (gate.code !== 0) {
    throw new Refusal(
      "gate is red",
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
    if (!criteriaRequired(judgeBundleSource())) {
      throw new Refusal(
        `--criteria-changed: the criteria of #${n} are not frozen, so there is nothing to record`,
        "ship again without --criteria-changed",
      );
    }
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

/** (3) evidence re-run, a criteria change recorded, both committed */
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
