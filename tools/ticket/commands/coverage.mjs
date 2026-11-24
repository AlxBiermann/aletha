// `ticket.mjs coverage [--root <dir>]`: every proof criterion of the branch's ticket has a proof,
// and the criteria are the frozen ones. `ship` requires the same before it pushes.
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { CRITERIA_FILE, judgeBundleSource, readBundle } from "../../lib/evidence-bundle.mjs";
import { branchPattern, currentBranch, issueFromBranch } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { proofIds } from "../body.mjs";
import { UsageError, parseArgs, say } from "../cli.mjs";
import { criteriaRequired, criteriaVerdict } from "../criteria.mjs";
import { frozenCriteria, liveCriteria } from "../frozen-criteria.mjs";
import { Refusal, fetchIssue } from "../github.mjs";

function evidenceIds(n, root = ROOT) {
  const { bundle, errors } = readBundle(root, n);
  if (errors.length) {
    throw new Refusal(
      `the evidence bundle of #${n} is invalid:\n${errors.map((e) => `  ${e}`).join("\n")}`,
      'fix or remove the named entries, then re-capture: node tools/evidence.mjs run <P-id> "<claim>" -- <command>',
    );
  }
  return bundle === null ? [] : bundle.runs.map((r) => r.id);
}

function missingProofs(n, body, root = ROOT) {
  const ids = proofIds(body);
  if (ids.length === 0) {
    throw new Refusal(
      `#${n} has no proof criteria`,
      `add "- [ ] **P1** <behavior>" lines under "## Proof criteria" with gh issue edit ${n}`,
    );
  }
  const captured = new Set(evidenceIds(n, root));
  return { ids, missing: ids.filter((id) => !captured.has(id)) };
}

/**
 * Coverage: every proof id of #n has a run in the bundle under `root`, and the issue's criteria
 * are the frozen ones (or a recorded change of them). Returns the ids and the criteria line.
 */
export function requireCoverage(n, body, root = ROOT) {
  const { ids, missing } = missingProofs(n, body, root);
  if (missing.length) {
    throw new Refusal(
      `no evidence for ${missing.join(", ")} of #${n}`,
      'capture each: node tools/evidence.mjs run <P-id> "<claim>" -- <command>',
    );
  }
  const frozen = frozenCriteria(n, root);
  if (frozen === null && !criteriaRequired(judgeBundleSource())) {
    return { ids, criteria: `not frozen; the judge on origin/main does not know ${CRITERIA_FILE}` };
  }
  const verdict = criteriaVerdict({ frozen, liveHash: liveCriteria(n, body).hash, issue: n });
  if (!verdict.ok) throw new Refusal(verdict.cause, verdict.next);
  const criteria =
    verdict.reason === null
      ? "the ones frozen at start"
      : `changed after start: ${verdict.reason.replace(/\s*\n\s*/g, " ")}`;
  return { ids, criteria };
}

/**
 * `coverage [--root <dir>]`: every proof id of the branch's issue has a run in the evidence bundle
 * of the checkout at `--root` (default: this one), and the issue's proof criteria are the ones
 * frozen in its `criteria.json` (or the last change recorded there). Branch, bundle and criteria
 * come from that tree, read as data; the policy (which repo's issue defines the proof ids) comes
 * from this checkout, so in CI the default branch's tools and policy judge the PR.
 */
export function cmdCoverage(args, ctx) {
  const { positional, flags } = parseArgs(args, ["root"]);
  if (positional.length) throw new UsageError("coverage takes no arguments besides --root <dir>");
  const root = flags.root === undefined ? ROOT : resolve(process.cwd(), flags.root);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Refusal(`--root ${flags.root}: ${root} is not a directory`, "pass a checkout");
  }
  const prefix = ctx.policy.branchPrefix;
  const n = issueFromBranch(currentBranch(root), prefix);
  if (n === null) {
    say(`coverage: not an ${branchPattern(prefix)} branch, nothing to check`);
    return;
  }
  const { ids, criteria } = requireCoverage(
    n,
    fetchIssue(ctx.policy.board.repo, n).body ?? "",
    root,
  );
  say(`coverage: ${ids.join(", ")} captured for #${n}`);
  say(`coverage: proof criteria are ${criteria}`);
}
