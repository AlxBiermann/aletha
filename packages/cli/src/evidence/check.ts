import { isAbsolute } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { evidenceBundlePath, evidenceRunProblems } from "@aletha/core";
import type { EvidenceRun } from "@aletha/core";
import { readBundle, readTranscript } from "./bundle.ts";
import { branchChangeKey } from "./change-key.ts";
import { EVIDENCE_RUN_ENV } from "./proof.ts";
import { EvidenceFailure, ticketBranch } from "./repo.ts";

/**
 * The directory `aletha gate run` judges from, set by the runner for every check over any
 * inherited value (the working directory without `--root`). Under the gate its policy says what
 * a ticket branch is, as the judging tools' policy does for Stage 0's check.
 */
const GATE_JUDGE_ENV = "ALETHA_GATE_JUDGE";

/** The judge's directory from `env`, or undefined outside the gate; a relative path is refused. */
function judgeRoot(env: NodeJS.ProcessEnv): string | undefined {
  const judge = env[GATE_JUDGE_ENV];
  if (judge === undefined || judge === "") return undefined;
  if (isAbsolute(judge)) return judge;
  throw new EvidenceFailure(
    `${GATE_JUDGE_ENV} must be an absolute path, got "${judge}"; aletha gate run sets it, outside the gate unset it`,
  );
}

/** Prints `lines` and returns `code`. */
function verdict(code: number, lines: readonly string[]): number {
  for (const line of lines) console.log(line);
  return code;
}

/** The stored transcript of `run`; gone since the record was read is a refusal, never empty output. */
function transcriptOf(root: string, run: EvidenceRun): string {
  const transcript = readTranscript(root, run.transcript);
  if (transcript !== null) return transcript;
  throw new EvidenceFailure(
    `transcript ${run.transcript} of ${run.id} is missing; capture it again: aletha evidence run ${run.id} "<claim>" -- <command>`,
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
 * `aletha/evidence` requires. Under the gate (`ALETHA_GATE_JUDGE`) the branch prefix is the
 * judge's, so the judged tree cannot rename its branch out of the check.
 */
export function checkBundle(cwd: string, env: NodeJS.ProcessEnv): number {
  if (env[EVIDENCE_RUN_ENV]) return verdict(0, ["evidence ok: inside an evidence run"]);
  const { root, branch, issue, pattern } = ticketBranch(cwd, env, judgeRoot(env));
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
      transcriptOf: (run) => transcriptOf(root, run),
    },
    stripVTControlCharacters,
  );
  if (problems.length > 0) return verdict(1, problems);
  return verdict(0, [`evidence ok: ${String(bundle.runs.length)} run(s) of #${String(issue)}`]);
}
