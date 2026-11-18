import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { bundlePath, readBundle, runFailure } from "../../lib/evidence-bundle.mjs";
import { currentBranch, issueFromBranch } from "../../lib/git.mjs";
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

/** Gate check for the checkout at `root`; `env` decides the skip and the branch. */
export function check(root = ROOT, env = process.env) {
  if (env[EVIDENCE_RUN_ENV]) return { status: "skip", reason: "inside an evidence run" };
  const branch = currentBranch(root, env);
  const issue = issueFromBranch(branch);
  if (issue === null) return { status: "skip", reason: `branch "${branch}" is not agent/<N>-…` };
  const { bundle, errors } = readBundle(root, issue);
  if (errors.length) return { status: "fail", output: errors.join("\n") };
  if (bundle === null) {
    return {
      status: "fail",
      output: `${bundlePath(issue)} is missing; capture each proof criterion with node tools/evidence.mjs run <P-id> "<claim>" -- <command>`,
    };
  }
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
