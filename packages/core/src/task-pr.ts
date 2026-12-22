import { z } from "zod";
import { renderEvidenceSummary } from "./evidence-summary.ts";
import type { ControlStripper, EvidenceRun } from "./evidence.ts";
import { GithubResponseError } from "./github-snapshot-api.ts";
import type { TextHash } from "./repo-signals-files.ts";
import type { ReviewRecord } from "./review.ts";
import { TaskError, taskPullUrl, taskSections } from "./task.ts";

const LIMIT = 60_000;

/** `criteria.json`: the original freeze, subsequent changes and last verified proof set. */
export interface FrozenCriteria {
  schema: 1;
  issue: number;
  /** The sha256 of `criteria`, lowercase hex. */
  hash: string;
  criteria: string;
  /** `YYYY-MM-DD`. */
  frozenAt: string;
  changes: { at: string; hash: string; reason: string }[];
  /** Before the first explained edit, `hash` itself is the original hash. */
  originalHash?: string | undefined;
  /** Last successful `task done`, bound to the criteria, runs and transcripts it verified. */
  verified?: { at: string; hash: string } | undefined;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The record that freezes the normalised `criteria` of task `issue` on day `at`. */
export function freezeTaskCriteria(
  issue: number,
  criteria: string,
  at: string,
  hash: TextHash,
): FrozenCriteria {
  return { schema: 1, issue, hash: hash(criteria), criteria, frozenAt: at, changes: [] };
}

/** The schema of `criteria.json` of task `issue`, whose `hash` must be `hash` of its text. */
function frozenSchema(issue: number, hash: TextHash): z.ZodType<FrozenCriteria> {
  const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex characters");
  const day = z
    .string({ error: "must be a YYYY-MM-DD date" })
    .regex(DAY, "must be a YYYY-MM-DD date");
  return z
    .strictObject({
      schema: z.literal(1, { error: "must be 1" }),
      issue: z.literal(issue, { error: `must be ${String(issue)}` }),
      hash: sha256,
      criteria: z.string({ error: "must be the normalised criteria text" }).min(1),
      frozenAt: day,
      changes: z.array(
        z.strictObject({
          at: day,
          hash: sha256,
          reason: z.string().regex(/\S/, "must not be blank"),
        }),
      ),
      originalHash: sha256.optional(),
      verified: z.strictObject({ at: z.iso.date(), hash: sha256 }).optional(),
    })
    .refine((record) => record.hash === hash(record.criteria), {
      path: ["hash"],
      message: 'is not the sha256 of "criteria"; the frozen record was edited',
    });
}

/** Validates the parsed `criteria.json` of task `issue`; throws a `TaskError` naming each key. */
export function parseFrozenCriteria(input: unknown, issue: number, hash: TextHash): FrozenCriteria {
  const result = frozenSchema(issue, hash).safeParse(input);
  if (result.success) return result.data;
  throw TaskError.fromZod(result.error);
}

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
  readonly review?: ReviewRecord | null;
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

/** Keep reviewer text inside one table cell and a code span, even with embedded backticks. */
function reviewCell(value: string): string {
  const text = value.replace(/[\r\n]+/g, " ").replaceAll("|", "\\|");
  let length = 1;
  for (const [run] of text.matchAll(/`+/g)) length = Math.max(length, run.length + 1);
  const fence = "`".repeat(length);
  return length === 1 ? `\`${text}\`` : `${fence} ${text} ${fence}`;
}

function reviewSection({ reviewer, verdict, findings }: ReviewRecord): string {
  const heading = `## Review\n\nReviewer: ${reviewCell(reviewer)}. Verdict: **${verdict}**.`;
  if (!findings.length) return `${heading}\n\nNo findings.`;
  return [
    heading,
    "",
    "| severity | where | finding | resolution |",
    "| --- | --- | --- | --- |",
    ...findings.map(({ severity, file, line, summary, resolution }) => {
      const where = line === null ? file : `${file}:${String(line)}`;
      const answer = resolution === undefined ? "–" : reviewCell(resolution);
      return `| ${severity} | ${reviewCell(where)} | ${reviewCell(summary)} | ${answer} |`;
    }),
  ].join("\n");
}

// Any white space counts, a line break or a folded trailer too: GitHub does not say what it reads.
const SKIP_BRACKETED = /\[(?:skip\s+ci|ci\s+skip|no\s+ci|skip\s+actions|actions\s+skip)\]/gi;
const SKIP_TRAILER = /\b(skip-checks)\s*:(\s*true)\b/gi;

/**
 * `text` with GitHub's skip instructions readable but inert (`[skip-ci]`, `skip-checks= true`). A
 * squash commit can take the pull request's title and body as its message, and GitHub starts no
 * workflow for a commit that holds one: a quoted instruction would silence the base branch's CI.
 * https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs
 */
function withoutSkips(text: string): string {
  const hyphened = text.replace(SKIP_BRACKETED, (form) => form.replace(/\s+/, "-"));
  return hyphened.replace(SKIP_TRAILER, "$1=$2");
}

/** The table and verification scope always survive. Remove whole transcripts, last first. */
export function renderTaskPr(input: Description): { title: string; body: string } {
  const { goal, criteria, type } = taskSections(input.body);
  const title = `${type}: ${input.title}`;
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
  const tail = input.review ? `${end}\n\n${reviewSection(input.review)}` : end;
  const body = capped(start, tail, transcripts, input.runs);
  return { title: withoutSkips(title), body: withoutSkips(body) };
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
      "description exceeds 60,000 characters even without transcripts; shorten the goal, criteria or proof table to leave room for the review",
    ]);
  return [start, ...transcripts, end].join("\n\n");
}
