import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { currentBranch, issueFromBranch } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { sourceHash } from "../../lib/source-hash.mjs";

export function bundlePath(issue) {
  return `.trellis/evidence/${issue}/evidence.json`;
}

/**
 * Checks an evidence bundle (parsed `evidence.json`, or null when missing) for `issue`
 * against the current source hash. `transcriptExists(path)` resolves repo-relative paths.
 */
export function checkEvidence({ issue, bundle, currentHash, transcriptExists }) {
  const file = bundlePath(issue);
  if (bundle === null) {
    return [
      `${file} is missing; capture each proof criterion with node tools/evidence.mjs run <P-id> "<claim>" -- <command>`,
    ];
  }
  if (typeof bundle !== "object" || Array.isArray(bundle)) return [`${file}: must be an object`];
  const errors = [];
  if (bundle.issue !== issue) {
    errors.push(`${file}: "issue" is ${JSON.stringify(bundle.issue)}, expected ${issue}`);
  }
  if (!Array.isArray(bundle.runs) || bundle.runs.length === 0) {
    errors.push(`${file}: "runs" must be a non-empty array; capture proofs with evidence.mjs run`);
    return errors;
  }
  bundle.runs.forEach((runEntry, i) => {
    const id = runEntry?.id ?? `runs[${i}]`;
    const where = `${file}: ${id}`;
    if (runEntry?.exitCode !== runEntry?.expectExit) {
      errors.push(`${where}: exit code ${runEntry?.exitCode}, expected ${runEntry?.expectExit}`);
    }
    if (typeof runEntry?.transcript !== "string" || !transcriptExists(runEntry.transcript)) {
      errors.push(`${where}: transcript ${JSON.stringify(runEntry?.transcript)} does not exist`);
    }
    if (runEntry?.sourceHash !== currentHash) {
      errors.push(`${where}: stale, sources changed since it ran (sourceHash differs)`);
    }
  });
  return errors;
}

export function check(root = ROOT, env = process.env) {
  if (env[EVIDENCE_RUN_ENV]) return { status: "skip", reason: "inside an evidence run" };
  const branch = currentBranch();
  const issue = issueFromBranch(branch);
  if (issue === null) return { status: "skip", reason: `branch "${branch}" is not agent/<N>-…` };
  const file = join(root, bundlePath(issue));
  let bundle = null;
  if (existsSync(file)) {
    try {
      bundle = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      return { status: "fail", output: `${bundlePath(issue)}: invalid JSON (${error.message})` };
    }
  }
  const errors = checkEvidence({
    issue,
    bundle,
    currentHash: sourceHash(root),
    transcriptExists: (path) => existsSync(join(root, path)),
  });
  return errors.length === 0
    ? { status: "pass", output: `${bundle.runs.length} proof runs current` }
    : { status: "fail", output: errors.join("\n") };
}
