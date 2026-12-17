import { z } from "zod";
import { renderEvidenceSummary } from "./evidence-summary.ts";
import type { ControlStripper, EvidenceRun } from "./evidence.ts";
import { GithubResponseError } from "./github-snapshot-api.ts";
import { TaskError, taskPullUrl, taskSections } from "./task.ts";
import type { FrozenCriteria } from "./task.ts";

const LIMIT = 60_000;

/** Never interpret an unrecognised response as permission to create another pull request. */
export function openPullNumber(json: unknown): number | null {
  const pulls = z.array(z.object({ number: z.int().positive() })).safeParse(json);
  if (!pulls.success) throw new GithubResponseError(["expected a list of pull request numbers"]);
  return pulls.data[0]?.number ?? null;
}

export function pullRequestUrl(json: unknown): string {
  const pull = z.object({ html_url: taskPullUrl }).safeParse(json);
  if (!pull.success) throw new GithubResponseError(["expected a pull request html_url"]);
  return pull.data.html_url;
}

interface Description {
  readonly title: string;
  readonly body: string;
  readonly frozen: FrozenCriteria;
  readonly verifiedAt: string;
  readonly runs: readonly EvidenceRun[];
  readonly transcriptOf: (run: EvidenceRun) => string;
  readonly strip: ControlStripper;
}

function history({ frozenAt, originalHash, hash, changes }: FrozenCriteria): string {
  // Older tasks replaced the only copy of the initial hash on their first criteria edit.
  const initial = originalHash ?? (changes.length === 0 ? hash : null);
  const label = initial === null ? "original hash not recorded" : `sha256 \`${initial}\``;
  return [
    `Frozen on ${frozenAt}: ${label}.`,
    ...changes.map(({ at, hash, reason }) => `- Changed on ${at}: sha256 \`${hash}\` — ${reason}`),
  ].join("\n");
}

/** Split each single-run summary at its first blank line, never inside untrusted output. */
function evidence({ runs, transcriptOf, strip }: Description) {
  const header = renderEvidenceSummary([], transcriptOf, strip);
  const rows: string[] = [];
  const transcripts: string[] = [];
  for (const run of runs) {
    const summary = renderEvidenceSummary([run], transcriptOf, strip);
    const split = summary.indexOf("\n\n");
    rows.push(summary.slice(header.length, split));
    transcripts.push(summary.slice(split + 2).trimEnd());
  }
  return { table: header + rows.join("\n"), transcripts };
}

function typeOf(playbook: string | undefined): string {
  switch (playbook) {
    case "feature":
      return "feat";
    case "bugfix":
      return "fix";
    case "chore":
      return "chore";
    default:
      throw new TaskError(["expected a feature, bugfix or chore playbook"]);
  }
}

/** The table and verification scope always survive. Remove whole transcripts, last first. */
export function renderTaskPr(input: Description): { title: string; body: string } {
  const { goal, criteria, playbook } = taskSections(input.body);
  const title = `${typeOf(playbook)}: ${input.title}`;
  if (!goal || !criteria) throw new TaskError(["missing task goal or proof criteria"]);
  const { table, transcripts } = evidence(input);
  const start = [
    "## Goal",
    goal,
    "## Proof criteria",
    criteria,
    history(input.frozen),
    "## Evidence",
    `${String(input.runs.length)} proofs, all as expected`,
    "<details><summary>Proofs and transcripts</summary>",
    table,
  ].join("\n\n");
  const end = `</details>\n\nProofs were re-run in the author's work tree with \`aletha task done\` on ${input.verifiedAt}, not on a clean checkout.`;
  const body = capped(start, end, transcripts, input.runs);
  return { title, body };
}

function capped(
  start: string,
  end: string,
  transcripts: string[],
  runs: readonly EvidenceRun[],
): string {
  let length = start.length + end.length + 2;
  for (const text of transcripts) length += text.length + 2;
  for (let i = transcripts.length - 1; length > LIMIT && i >= 0; i--) {
    const omitted = `${runs[i]?.id ?? ""} transcript omitted to fit the pull request description.`;
    length += omitted.length - (transcripts[i]?.length ?? 0);
    transcripts[i] = omitted;
  }
  if (length > LIMIT)
    throw new TaskError([
      "description exceeds 60,000 characters even without transcripts; shorten the goal, criteria or proof table",
    ]);
  return [start, ...transcripts, end].join("\n\n");
}
