import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { BASE_REF } from "../../lib/bundle.mjs";
import {
  bundlePath,
  judgeBundleSource,
  readBundle,
  readCriteria,
  readSummary,
  runFailure,
  summaryPath,
} from "../../lib/evidence-bundle.mjs";
import { branchPattern, changedFiles, ticketBranch } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { branchHash } from "../../lib/source-hash.mjs";
import { reviewRequired } from "../../review.mjs";
import { SUMMARY_HINT, judgeKnowsSummary, lintSummary } from "../../ticket/summary.mjs";

/**
 * Checks the runs of a validated bundle: each passed (exit code and output assertion against its
 * transcript, `transcriptOf(run)`) and ran on the files the branch changes now (`changeHash`
 * equal to `currentHash`, the `branchHash` of the checkout). `sourceHash` is not compared: a merge
 * of `main` that changes no file of the branch keeps every run current. Pure.
 */
export function checkRuns({ issue, bundle, currentHash, transcriptOf }) {
  const errors = [];
  for (const r of bundle.runs) {
    const where = `${bundlePath(issue)}: ${r.id}`;
    const failure = runFailure(r, transcriptOf(r));
    if (failure) errors.push(`${where}: ${failure}`);
    const stale = staleness(r, currentHash);
    if (stale) errors.push(`${where}: stale, ${stale}; re-run: node tools/evidence.mjs rerun`);
  }
  return errors;
}

/** Why a run is stale against `currentHash`, or null when its `changeHash` equals it. Pure. */
function staleness(r, currentHash) {
  if (r.changeHash === undefined) return "recorded without changeHash";
  if (r.changeHash === currentHash) return null;
  return "files this branch changes differ from when it ran (changeHash differs)";
}

/**
 * Problems with the agent's summary of `issue` under `root`: lint errors whenever the file exists;
 * when it is missing, whether it is required: once the judge on origin/main knows the file, on a
 * branch whose diff changes more than Markdown outside the evidence folder (the `review` rule).
 */
function summaryErrors(root, issue) {
  const file = summaryPath(issue);
  const { text, errors } = readSummary(root, issue);
  if (errors.length) return errors;
  if (text !== null) return lintSummary(text).map((error) => `${file}: ${error}`);
  if (!judgeKnowsSummary(judgeBundleSource(root))) return [];
  let changed;
  try {
    changed = changedFiles(BASE_REF, root);
  } catch (error) {
    return [`cannot tell whether ${file} is required: ${error.message}`];
  }
  if (!reviewRequired(changed)) return [];
  return [`${file} is missing; the diff changes more than Markdown, so ${SUMMARY_HINT}`];
}

/** Problems with the bundle, the frozen criteria and the summary of `issue` under `root`. */
function bundleErrors(root, issue) {
  // The frozen proof criteria are validated whenever they exist; `ticket.mjs coverage` compares
  // them with the issue.
  const { errors: criteriaErrors } = readCriteria(root, issue);
  const { bundle, errors } = readBundle(root, issue);
  const invalid = [...errors, ...criteriaErrors];
  if (bundle === null && errors.length === 0) {
    invalid.push(
      `${bundlePath(issue)} is missing; capture each proof criterion with node tools/evidence.mjs run <P-id> "<claim>" -- <command>`,
    );
  }
  return { bundle, invalid: [...invalid, ...summaryErrors(root, issue)] };
}

/**
 * Gate check for the checkout at `root`; `env` decides the skip and the branch. The branch prefix
 * comes from the policy under `policyRoot` (the judging tools' repo); a policy that cannot be read
 * fails the check.
 */
export function check(root = ROOT, env = process.env, policyRoot = ROOT) {
  if (env[EVIDENCE_RUN_ENV]) return { status: "skip", reason: "inside an evidence run" };
  let target;
  try {
    target = ticketBranch({ root, env, policyRoot });
  } catch (error) {
    return { status: "fail", output: error.message };
  }
  const { branch, prefix, issue } = target;
  if (issue === null) {
    return { status: "skip", reason: `branch "${branch}" is not ${branchPattern(prefix)}` };
  }
  const { bundle, invalid } = bundleErrors(root, issue);
  if (invalid.length) return { status: "fail", output: invalid.join("\n") };
  const failures = checkRuns({
    issue,
    bundle,
    currentHash: branchHash(root),
    transcriptOf: (r) => readFileSync(join(root, r.transcript), "utf8"),
  });
  return failures.length === 0
    ? { status: "pass", output: `${bundle.runs.length} proof runs current` }
    : { status: "fail", output: failures.join("\n") };
}
