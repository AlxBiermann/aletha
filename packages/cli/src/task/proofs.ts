import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { missingTaskProofs, normaliseTaskCriteria, renderTaskPr, runFailure } from "@aletha/core";
import type { EvidenceRun, FrozenCriteria } from "@aletha/core";
import { branchChangeKey, locked, readBundle } from "../evidence/index.ts";
import type { TicketRepo } from "../evidence/index.ts";
import { readReview } from "../review/index.ts";
import { readFrozen, sha256 } from "./start.ts";
import { TaskFailure } from "./store.ts";
import type { Task } from "./store.ts";

/** A later evidence capture can have the same change key without having passed `task done`. */
export function proofSnapshot(state: string, frozen: FrozenCriteria, runs: readonly EvidenceRun[]) {
  const transcripts = new Map<string, string>();
  const hashes = runs.map((run) => {
    const text = readFileSync(join(state, run.transcript), "utf8");
    transcripts.set(run.id, text);
    return sha256(text);
  });
  const hash = sha256(JSON.stringify([frozen.hash, runs, hashes]));
  return { hash, transcriptOf: (run: EvidenceRun) => transcripts.get(run.id) ?? "" };
}

function refuse(reason: string): never {
  throw new TaskFailure([`task pr: ${reason}; run aletha task done again`]);
}

function requireCurrent(task: Task, runs: readonly EvidenceRun[], current: string): void {
  const missing = missingTaskProofs(task.body, runs);
  if (missing.length) refuse(`missing ${missing.join(", ")}`);
  for (const run of runs) {
    if (run.changeHash !== current) refuse(`${run.id} is stale`);
  }
}

/** Read the complete publication under the evidence lock, before pushing or opening a connection. */
export function verifiedDescription(repo: TicketRepo, task: Task) {
  const { root, state, issue, shownIn, base } = repo;
  const current = branchChangeKey(root, base, repo.inTreeTracker);
  return locked(repo, () => {
    const frozen = readFrozen(state, issue);
    if (frozen === null) refuse("missing frozen proof criteria");
    if (normaliseTaskCriteria(task.body) !== frozen.criteria)
      refuse("proof criteria changed or missing");
    const runs = readBundle(state, issue, shownIn)?.runs ?? [];
    requireCurrent(task, runs, current);
    const { hash, transcriptOf } = proofSnapshot(state, frozen, runs);
    for (const run of runs) {
      const failure = runFailure(run, transcriptOf(run), stripVTControlCharacters);
      if (failure !== null) refuse(`${run.id}: ${failure}`);
    }
    if (frozen.verified?.hash !== hash) refuse("proofs have not been verified together");
    return renderTaskPr({
      title: task.title,
      body: task.body,
      frozen,
      verifiedAt: frozen.verified.at,
      review: readReview(repo, () => current),
      runs,
      transcriptOf,
      strip: stripVTControlCharacters,
    });
  });
}
