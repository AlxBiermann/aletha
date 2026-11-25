import { stripVTControlCharacters } from "node:util";
import { evidenceBundlePath, evidenceRunProblems } from "@aletha/core";
import { readBundle, readTranscript } from "./bundle.ts";
import { branchChangeKey } from "./change-key.ts";
import { EVIDENCE_RUN_ENV } from "./proof.ts";
import { ticketBranch } from "./repo.ts";

/** Prints `lines` and returns `code`. */
function verdict(code: number, lines: readonly string[]): number {
  for (const line of lines) console.log(line);
  return code;
}

/**
 * `evidence check`: judges the record of the ticket branch checked out at `cwd` as data, without
 * running a proof and without writing. Only that branch's own record is read (#229), and only
 * under the current evidence root (`EVIDENCE_ROOT`): a folder under a former root is no evidence.
 * Exit 1 with one line per problem when `evidence.json` is missing, or a run did not pass against
 * its transcript or is stale (`evidenceRunProblems`); an invalid record is an `EvidenceFailure`
 * naming each entry. Passes with the reason inside a proof run and off a ticket branch; every
 * passing end prints a line that starts with `evidence ok: `, which the gate's built-in
 * `aletha/evidence` requires.
 */
export function checkBundle(cwd: string, env: NodeJS.ProcessEnv): number {
  if (env[EVIDENCE_RUN_ENV]) return verdict(0, ["evidence ok: inside an evidence run"]);
  const { root, branch, issue, pattern } = ticketBranch(cwd, env);
  if (issue === null) return verdict(0, [`evidence ok: branch "${branch}" is not ${pattern}`]);
  const bundle = readBundle(root, issue);
  if (bundle === null) {
    return verdict(1, [
      `${evidenceBundlePath(issue)} is missing; capture each proof criterion: aletha evidence run <P-id> "<claim>" -- <command>`,
    ]);
  }
  const problems = evidenceRunProblems(
    {
      issue,
      runs: bundle.runs,
      current: branchChangeKey(root),
      transcriptOf: (run) => readTranscript(root, run.transcript) ?? "",
    },
    stripVTControlCharacters,
  );
  if (problems.length > 0) return verdict(1, problems);
  return verdict(0, [`evidence ok: ${String(bundle.runs.length)} run(s) of #${String(issue)}`]);
}
