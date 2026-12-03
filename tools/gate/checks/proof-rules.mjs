// Gate row `proof-rules` (#403): this repository's own rules over the proof record of the branch's
// ticket, the part of Stage 0's former `evidence` check that the product's `aletha/evidence` (the
// row `evidence`: the bundle is present, valid, and every run passed and is current) does not
// judge. The frozen `criteria.json` is valid; no stored run runs the test suite on this tree
// (#226's rule over stored runs, #229); `summary.md` passes its lint, and exists when the diff
// changes more than Markdown (the `review` rule). It skips where `evidence` skips: off a ticket
// branch and inside a proof run.
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { BASE_REF } from "../../lib/bundle.mjs";
import {
  bundlePath,
  readBundle,
  readCriteria,
  readSummary,
  summaryPath,
} from "../../lib/evidence-bundle.mjs";
import { branchPattern, changedFiles, ticketBranch } from "../../lib/git.mjs";
import { storedRunRefusals } from "../../lib/proof-command.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { reviewRequired } from "../../review.mjs";
import { SUMMARY_HINT, lintSummary } from "../../ticket/summary.mjs";
import { checkRow, main } from "./tool.mjs";

/**
 * Problems with the agent's summary of `issue` under `root`: lint errors whenever the file exists;
 * when it is missing, an error on a branch whose diff changes more than Markdown outside the
 * evidence folder (the `review` rule).
 */
function summaryErrors(root, issue) {
  const file = summaryPath(issue);
  const { text, errors } = readSummary(root, issue);
  if (errors.length) return errors;
  if (text !== null) return lintSummary(text).map((error) => `${file}: ${error}`);
  let changed;
  try {
    changed = changedFiles(BASE_REF, root);
  } catch (error) {
    return [`cannot tell whether ${file} is required: ${error.message}`];
  }
  if (!reviewRequired(changed)) return [];
  return [`${file} is missing; the diff changes more than Markdown, so ${SUMMARY_HINT}`];
}

/**
 * This repository's rules over the record of `issue` under `root`: the frozen criteria (validated
 * whenever they exist; `ticket.mjs coverage` compares them with the issue), the stored runs of a
 * bundle that reads (a missing or invalid one is the row `evidence`'s to report), and the summary.
 */
function ruleErrors(root, issue) {
  const { errors: criteriaErrors } = readCriteria(root, issue);
  const { bundle } = readBundle(root, issue);
  const refused = bundle === null ? [] : storedRunRefusals(bundlePath(issue), bundle.runs);
  return [...criteriaErrors, ...refused, ...summaryErrors(root, issue)];
}

/**
 * Gate check for the checkout at `root`; `env` decides the skip and the branch. The branch prefix
 * comes from the policy under `policyRoot` (the judging tools' repo); a policy that cannot be read
 * fails the check. Only the record of the branch's own ticket (`.aletha/evidence/<N>/`) is
 * judged: records of earlier tickets in the tree, some captured before a rule existed (a whole-gate
 * proof before #226), are never read.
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
  const errors = ruleErrors(root, issue);
  return errors.length === 0
    ? { status: "pass", output: `proof rules ok: ${bundlePath(issue)}` }
    : { status: "fail", output: errors.join("\n") };
}

if (import.meta.main) main("proof-rules.mjs", checkRow(check));
