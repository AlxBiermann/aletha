import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { bundlePath, readBundle, readCriteria, runFailure } from "../../lib/evidence-bundle.mjs";
import { branchPattern, ticketBranch } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { sourceHash } from "../../lib/source-hash.mjs";

/**
 * Checks the runs of a validated bundle: each passed (exit code and output assertion against its
 * transcript, `transcriptOf(run)`) and ran on the current sources (`currentHash`). Pure.
 */
export function checkRuns({ issue, bundle, currentHash, transcriptOf }) {
  const errors = [];
  for (const r of bundle.runs) {
    const where = `${bundlePath(issue)}: ${r.id}`;
    const failure = runFailure(r, transcriptOf(r));
    if (failure) errors.push(`${where}: ${failure}`);
    if (r.sourceHash !== currentHash) {
      errors.push(`${where}: stale, sources changed since it ran (sourceHash differs)`);
    }
  }
  return errors;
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
  if (invalid.length) return { status: "fail", output: invalid.join("\n") };
  const failures = checkRuns({
    issue,
    bundle,
    currentHash: sourceHash(root),
    transcriptOf: (r) => readFileSync(join(root, r.transcript), "utf8"),
  });
  return failures.length === 0
    ? { status: "pass", output: `${bundle.runs.length} proof runs current` }
    : { status: "fail", output: failures.join("\n") };
}
