import { z } from "zod";
import { cappedLine } from "./cockpit-snapshot.ts";
import {
  EvidenceError,
  evidenceBundlePath,
  evidenceDir,
  isProofId,
  parseEvidenceBundle,
} from "./evidence.ts";
import type { ControlStripper, EvidenceRun } from "./evidence.ts";
import type { BoundedMatcher } from "./evidence-audit.ts";
import { MUST_RESOLVE, ReviewError, parseReviewRecord } from "./review.ts";
import type { ReviewRecord } from "./review.ts";

// What the reviewer's clone says about the head of an open pull request (K-3), pure: the ticket's
// evidence folder at that commit, judged as `aletha evidence check` judges a work tree, without
// running a proof. The queue and the evidence view both read this judgement, so they cannot
// disagree. Everything in the folder was written by the pull request: a pattern is matched by the
// caller's bounded matcher only, and no text is trusted.

/** The texts of a ticket's evidence folder at one commit, by file name, and its regular files. */
export interface HeadFolder {
  readonly issue: number;
  readonly texts: Readonly<Record<string, string>>;
  readonly entries: readonly { readonly name: string; readonly isFile: boolean }[];
}

/** One commit as the clone holds it: every path it changes against the base, and its change key. */
export interface HeadChange {
  /** Both names of a renamed file; the paths no key covers (`isKeyed`) are left out. */
  readonly paths: readonly string[];
  readonly key: string;
}

/** What the IO boundary supplies to judge a text a pull request wrote. */
export interface HeadIo {
  readonly strip: ControlStripper;
  readonly match: BoundedMatcher;
}

/** A stored proof run judged as data. */
export interface HeadProof {
  readonly run: EvidenceRun;
  /** Without control sequences; null when the file cannot be read. */
  readonly transcript: string | null;
  /** Why it did not pass; null when it did. */
  readonly failure: string | null;
  /** Whether it ran on another change than this head's. */
  readonly stale: boolean;
}

/** One criterion frozen when the ticket started. */
export interface HeadCriterion {
  readonly id: string;
  readonly text: string;
}

/** Something that keeps the evidence from standing for the head. */
export interface HeadProblem {
  readonly kind: "invalid" | "failed" | "incomplete" | "stale" | "review";
  readonly text: string;
}

/** The evidence at one head; `proofs` is empty when there is none or it is invalid. */
export interface HeadJudgement {
  readonly paths: readonly string[];
  readonly proofs: readonly HeadProof[];
  readonly criteria: readonly HeadCriterion[];
  /** Why the criteria were changed after the start, oldest first. */
  readonly criteriaChanges: readonly string[];
  /** The `## Summary` of the author's `summary.md`: what was asked and what changes; or null. */
  readonly goal: string | null;
  readonly review: ReviewRecord | null;
  readonly problems: readonly HeadProblem[];
}

const criteriaSchema = z.object({
  criteria: z.string(),
  changes: z.array(z.object({ reason: z.string() })).default([]),
});

/** `- [ ] **P1** text`, as `ticket.mjs start` freezes a criterion. */
const CRITERION = /^- \[[ xX]\] \*\*(P\d+)\*\*:?\s*(.*)$/;

/** The criteria in the frozen Markdown list; the lines after an item belong to it. */
function criteriaOf(markdown: string): HeadCriterion[] {
  const found: { id: string; lines: string[] }[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const [, id, text = ""] = CRITERION.exec(line) ?? [];
    if (id !== undefined) found.push({ id, lines: [text] });
    else found.at(-1)?.lines.push(line);
  }
  return found.map(({ id, lines }) => ({ id, text: lines.join("\n").trim() }));
}

/** The text under `## Summary` of `summary.md`, without the comments GitHub would hide. */
function goalOf(summary: string | undefined): string | null {
  const lines = (summary ?? "").split(/\r?\n/);
  const start = lines.findIndex((line) => /^## Summary\s*$/.test(line));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").trim() || null;
}

/** `text` as JSON; undefined when it is none, or nested too deep to read. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) return undefined;
    throw error;
  }
}

/** Why `run` did not pass by its `transcript`, or null: `runFailure` with a bounded matcher. */
function failureOf(run: EvidenceRun, transcript: string | null, io: HeadIo): string | null {
  const { exitCode, expectExit, expectOutput } = run;
  if (exitCode !== expectExit) return `exit ${String(exitCode)}, expected ${String(expectExit)}`;
  if (transcript === null) return "its transcript cannot be read";
  if (expectOutput === undefined) return null;
  const found = io.match(expectOutput, transcript);
  if (found === "refused") return "its output pattern was not evaluated: it is unsafe or too slow";
  return found === null ? "its output does not match the pattern it expects" : null;
}

type Judged<T> = readonly [T, readonly HeadProblem[]];

function proofsOf(folder: HeadFolder, key: string, io: HeadIo): Judged<readonly HeadProof[]> {
  const dir = evidenceDir(folder.issue);
  const text = folder.texts["evidence.json"];
  if (text === undefined) {
    const there = folder.entries.some(({ name }) => name === "evidence.json");
    const unread = `${evidenceBundlePath(folder.issue)} cannot be read`;
    return [[], there ? [{ kind: "invalid", text: unread }] : []];
  }
  try {
    const { runs } = parseEvidenceBundle(jsonOf(text), folder.issue, folder.entries);
    const proofs = runs.map((run): HeadProof => {
      const stored = folder.texts[run.transcript.slice(dir.length)];
      const transcript = stored === undefined ? null : io.strip(stored);
      return {
        run,
        transcript,
        failure: failureOf(run, transcript, io),
        stale: run.changeHash !== key,
      };
    });
    const problems = proofs.flatMap(({ run, failure, stale }): HeadProblem[] => [
      ...(failure === null
        ? []
        : [{ kind: "failed" as const, text: `${run.id} failed: ${failure}` }]),
      ...(stale
        ? [
            {
              kind: "stale" as const,
              text: `${run.id} is stale: it ran on another change than this head's`,
            },
          ]
        : []),
    ]);
    return [proofs, problems];
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    const first = error.issues[0] ?? `${evidenceBundlePath(folder.issue)}: invalid`;
    return [[], [{ kind: "invalid", text: `the evidence is invalid: ${cappedLine(first)}` }]];
  }
}

type Frozen = Pick<HeadJudgement, "criteria" | "criteriaChanges">;

/** The frozen criteria, and a problem for each without a run and for a file that is unreadable. */
function frozenOf(folder: HeadFolder, proofs: readonly HeadProof[]): Judged<Frozen> {
  const text = folder.texts["criteria.json"];
  if (text === undefined) return [{ criteria: [], criteriaChanges: [] }, []];
  const parsed = criteriaSchema.safeParse(jsonOf(text));
  const criteria = parsed.success ? criteriaOf(parsed.data.criteria) : [];
  const criteriaChanges = parsed.success ? parsed.data.changes.map(({ reason }) => reason) : [];
  if (criteria.length === 0) {
    const problem = "the frozen criteria cannot be read from criteria.json";
    return [{ criteria, criteriaChanges }, [{ kind: "incomplete", text: problem }]];
  }
  const missing = criteria
    .filter(({ id }) => isProofId(id) && !proofs.some(({ run }) => run.id === id))
    .map(({ id }): HeadProblem => ({ kind: "incomplete", text: `${id} has no proof` }));
  return [{ criteria, criteriaChanges }, missing];
}

/**
 * The independent review's record and what is wrong with it. A repository without such reviews has
 * no record, which is no problem; a record that asks for changes or is about another change is one.
 */
function reviewOf(folder: HeadFolder, key: string): Judged<ReviewRecord | null> {
  const text = folder.texts["review.json"];
  if (text === undefined) return [null, []];
  const problem = (why: string): HeadProblem => ({
    kind: "review",
    text: `the independent review ${why}`,
  });
  try {
    const record = parseReviewRecord(jsonOf(text), folder.issue);
    return [
      record,
      [
        ...(record.verdict === "approve" ? [] : [problem("asks for changes")]),
        ...(record.changedHash === key ? [] : [problem("read another change than this head's")]),
      ],
    ];
  } catch (error) {
    if (!(error instanceof ReviewError)) throw error;
    return [null, [problem(`is invalid: ${cappedLine(error.issues[0] ?? "no record")}`)]];
  }
}

/** Severities whose findings the author had to answer, for the evidence view's order. */
export const isGrave = (severity: string): boolean => MUST_RESOLVE.includes(severity);

/**
 * Judges the evidence `folder` of a ticket at a commit that changes `change`: every proof against
 * its transcript and the change key, every frozen criterion for a proof, the review's record.
 * `folder` is null for a branch that names no ticket: then only the paths are known.
 */
export function judgeHead(
  change: HeadChange,
  folder: HeadFolder | null,
  io: HeadIo,
): HeadJudgement {
  if (folder === null) {
    const nothing = { proofs: [], criteria: [], criteriaChanges: [], problems: [] };
    return { paths: change.paths, ...nothing, goal: null, review: null };
  }
  const [proofs, runProblems] = proofsOf(folder, change.key, io);
  // An invalid bundle has no runs to compare: naming each criterion as missing would hide that.
  const invalid = runProblems.some(({ kind }) => kind === "invalid");
  const [frozen, unproven] = frozenOf(folder, proofs);
  const [review, reviewProblems] = reviewOf(folder, change.key);
  return {
    paths: change.paths,
    proofs,
    ...frozen,
    goal: goalOf(folder.texts["summary.md"]),
    review,
    problems: [...runProblems, ...(invalid ? [] : unproven), ...reviewProblems],
  };
}
