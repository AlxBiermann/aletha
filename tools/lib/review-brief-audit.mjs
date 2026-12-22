// Optional advice in a review brief (#1113): the stdout of `aletha evidence audit`, captured by the
// author under a context line of `review.mjs brief --audit-context`:
//
//   { node tools/review.mjs brief --audit-context && aletha evidence audit; } > <file>
//
// The context binds the lines to the ticket, the commit, the change key and the committed proofs.
// The file is untrusted: it is used whole or not at all, and a refusal names a fixed reason, never
// what the file holds. Nothing here runs an audit, contacts a provider or writes.
import { readFileSync } from "node:fs";
import { bundleDir, bundlePath, transcriptPath, validateBundle } from "./evidence-bundle.mjs";
import { changedFiles } from "./git.mjs";
import { run } from "./sh.mjs";

/** The lines `aletha evidence audit` prints for a proof: a score, or why there is none. */
const SCORE = /^(P[1-9]\d*) (supported|unsure|not shown) p=(0\.\d\d|1\.00)$/;
const UNSCORED = /^(P[1-9]\d*) skipped: [ -~]{1,120}$/;
/**
 * The probabilities each word can stand for once rounded to two places: the word was chosen on the
 * exact number, so `supported p=0.70` and `unsure p=0.70` are both possible.
 */
const BANDS = { supported: [0.7, 1], unsure: [0.3, 0.7], "not shown": [0, 0.3] };
/** The largest advice file worth reading, in characters. */
const MAX_LENGTH = 65_536;

function gitText(root, args) {
  const result = run("git", args, { cwd: root });
  return result.code === 0 ? result.stdout : null;
}

/** Whether `path` is the record or a transcript in the folder `dir`. */
function isProofFile(path, dir) {
  return path.startsWith(dir) && /^(evidence\.json|P\d+\.txt)$/.test(path.slice(dir.length));
}

/**
 * The proofs committed at `HEAD` as `{ proofs }`, proof id → the blob ids of the record and its
 * transcript, or `{ problem }`: no usable record, a record of another change, or proof files in
 * the work tree that differ from the commit.
 */
function committedProofs({ root, issue, key }) {
  const dir = bundleDir(issue);
  if (changedFiles("HEAD", root).some((path) => isProofFile(path, dir))) {
    return { problem: "the proofs in the work tree are not the committed ones" };
  }
  const text = gitText(root, ["show", `HEAD:${bundlePath(issue)}`]);
  if (text === null) return { problem: "no proofs are committed" };
  let bundle;
  try {
    bundle = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { problem: "the committed proof record is not valid" };
  }
  if (validateBundle(bundle, issue).length > 0) {
    return { problem: "the committed proof record is not valid" };
  }
  if (bundle.runs.some(({ changeHash }) => changeHash !== key)) {
    return { problem: "the committed proofs are about another change" };
  }
  return proofIds(root, issue, bundle);
}

/** `{ proofs }` of a valid `bundle`, from the tree of `HEAD`; `{ problem }` without a transcript. */
function proofIds(root, issue, bundle) {
  const blob = (path) => gitText(root, ["rev-parse", "--verify", "-q", `HEAD:${path}`])?.trim();
  const record = blob(bundlePath(issue));
  const proofs = {};
  for (const { id } of bundle.runs) {
    const transcript = blob(transcriptPath(issue, id));
    if (transcript === undefined) return { problem: "a committed transcript is missing" };
    proofs[id] = `${record} ${transcript}`;
  }
  return { proofs };
}

function contextLine({ issue, commit, key }, proofs) {
  return JSON.stringify({ schema: 1, issue, commit, changedHash: key, proofs });
}

/** The first line of an advice file for the branch `state`; throws when there is nothing to audit. */
export function auditContext(state) {
  const { proofs, problem } = committedProofs(state);
  if (problem !== undefined) throw new Error(`no audit context: ${problem}`);
  return contextLine(state, proofs);
}

/** One proof line as `{ id, text }` to show, null when it is not exactly what the audit prints. */
function proofLine(line) {
  const unscored = UNSCORED.exec(line);
  if (unscored !== null) return { id: unscored[1], text: `${unscored[1]} no advice` };
  const score = SCORE.exec(line);
  if (score === null) return null;
  const [low, high] = BANDS[score[2]];
  const probability = Number(score[3]);
  return probability >= low && probability <= high ? { id: score[1], text: line } : null;
}

/**
 * The advice in the file at `path` for the branch `state`: `{ lines }`, one per committed proof, or
 * `{ discarded }` with a fixed reason. Checked again on every call, so advice about an earlier
 * commit, change or proof never reaches a later brief.
 */
export function readAuditAdvice(path, state) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === undefined) throw error;
    return { discarded: "the file cannot be read" };
  }
  const { proofs, problem } = committedProofs(state);
  if (problem !== undefined) return { discarded: problem };
  if (text.length > MAX_LENGTH) return { discarded: "the file is too long" };
  const [context, ...output] = text.replace(/\n$/, "").split("\n");
  if (context !== contextLine(state, proofs)) {
    return { discarded: "its context is not this ticket, commit, change and proofs" };
  }
  const lines = output.map(proofLine);
  if (lines.includes(null)) return { discarded: "it holds more than one plain line per proof" };
  const ids = lines.map(({ id }) => id).sort();
  if (JSON.stringify(ids) !== JSON.stringify(Object.keys(proofs).sort())) {
    return { discarded: "its proofs are not the committed ones, each once" };
  }
  return { lines: lines.map((line) => line.text) };
}
