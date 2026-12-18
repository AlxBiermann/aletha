import { stripVTControlCharacters } from "node:util";
import { evidenceBundlePath, evidenceRunProblems } from "@aletha/core";
import type { EvidenceRun } from "@aletha/core";
import { readBundle, readTranscript } from "./bundle.ts";
import { branchChangeKey } from "./change-key.ts";
import { EVIDENCE_RUN_ENV } from "./proof.ts";
import { EvidenceFailure, judgeRoot, shownPath, ticketBranch } from "./repo.ts";

/** Prints `lines` and returns `code`. */
function verdict(code: number, lines: readonly string[]): number {
  for (const line of lines) console.log(line);
  return code;
}

/**
 * The stored transcript of `run` under the state root `state`; gone since the record was read is
 * a refusal naming it as `shownPath` does, never empty output.
 */
function transcriptOf(state: string, shownIn: string | undefined, run: EvidenceRun): string {
  const transcript = readTranscript(state, run.transcript);
  if (transcript !== null) return transcript;
  throw new EvidenceFailure(
    `transcript ${shownPath(run.transcript, shownIn)} of ${run.id} is missing; capture it again: aletha evidence run ${run.id} "<claim>" -- <command>`,
  );
}

/**
 * `evidence check`: judges the record of the ticket branch checked out at `cwd` as data, without
 * running a proof and without writing. Only that branch's own record is read (#229), and only
 * under the current evidence root (`EVIDENCE_ROOT`): a folder under a former root is no evidence.
 * Exit 1 with one line per problem when `evidence.json` is missing, or a run did not pass against
 * its transcript or is stale (`evidenceRunProblems`); an invalid record is an `EvidenceFailure`
 * naming each entry. Passes with the reason inside a proof run and off a ticket branch; every
 * passing end prints a line that starts with `evidence ok: `, which the gate's built-in
 * `aletha/evidence` requires. Under the gate (`ALETHA_GATE_JUDGE`) the branch prefix and the base
 * are the judge's, so the judged tree cannot rename its branch out of the check. The record is
 * the state root's (the local folder in local mode, its paths named absolute), the change key the
 * work tree's.
 */
export function checkBundle(cwd: string, env: NodeJS.ProcessEnv): number {
  if (env[EVIDENCE_RUN_ENV]) return verdict(0, ["evidence ok: inside an evidence run"]);
  const { root, state, shownIn, branch, issue, pattern, base, inTreeTracker } = ticketBranch(
    cwd,
    env,
    judgeRoot(env),
  );
  if (issue === null) return verdict(0, [`evidence ok: branch "${branch}" is not ${pattern}`]);
  const record = evidenceBundlePath(issue);
  const bundle = readBundle(state, issue, shownIn);
  if (bundle === null) {
    return verdict(1, [
      `${shownPath(record, shownIn)} is missing; capture each proof criterion: aletha evidence run <P-id> "<claim>" -- <command>`,
    ]);
  }
  const problems = evidenceRunProblems(
    {
      issue,
      runs: bundle.runs,
      current: branchChangeKey(root, base, inTreeTracker),
      transcriptOf: (run) => transcriptOf(state, shownIn, run),
    },
    stripVTControlCharacters,
  );
  if (problems.length > 0) {
    // Each problem starts with the record's path (`evidenceRunProblems`).
    const shown = shownPath(record, shownIn);
    return verdict(
      1,
      problems.map((line) => (line.startsWith(record) ? shown + line.slice(record.length) : line)),
    );
  }
  return verdict(0, [`evidence ok: ${String(bundle.runs.length)} run(s) of #${String(issue)}`]);
}
