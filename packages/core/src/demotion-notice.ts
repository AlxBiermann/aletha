import type { DemotionResult } from "./level.ts";
import type { CiAttempt } from "./metrics-ci.ts";
import type { ChangeRow } from "./metrics.ts";

// K-4: the issue that says why auto-merge was switched off (docs/architecture/factory.md, "The
// watch"). Only numbers, commits and links: no text of a commit, a pull request or a log. Pure.

export const DEMOTION_LABEL = "aletha-demotion";

/** The body's first line: how the watch knows its own issue, and which state it last wrote. */
const MARKER = "<!-- aletha:demotion";
const marker = (state: "off" | "recovered") => `${MARKER} ${state} -->`;

/** Causes listed per kind; the rest is counted. */
const LISTED = 20;

export interface DemotionCause {
  /** Why nothing merges by itself now: `levelAllowsMerge`'s words. */
  readonly why: string;
  readonly demotions: readonly DemotionResult[];
  /** The changes of the window that a revert undid. */
  readonly reverted: readonly ChangeRow[];
  readonly flaky: readonly CiAttempt[];
  /** The pull requests GitHub did not disarm; null when it did not even list the armed ones. */
  readonly stillArmed: readonly number[] | null;
  /** `https://github.com/<owner>/<name>`. */
  readonly repoUrl: string;
}

const short = (sha: string) => sha.slice(0, 7);

function listed(title: string, lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  const more = lines.length - LISTED;
  return [
    "",
    `${title}:`,
    "",
    ...lines.slice(0, LISTED),
    ...(more > 0 ? [`- and ${String(more)} more`] : []),
  ];
}

/** One line per trigger that holds, each once although it was judged on two days. */
function triggerLines(demotions: readonly DemotionResult[]): string[] {
  const held = demotions.flatMap(({ triggers }) =>
    triggers.filter(({ status }) => status === "triggered"),
  );
  const byColumn = new Map(held.map((trigger) => [trigger.reads, trigger]));
  return [...byColumn.values()].map(({ reads, value, op, threshold }) => {
    const sample = reads === "flake_rate" ? "CI attempts" : "changes";
    return `- \`${reads}\` is ${(value ?? 0).toFixed(4)}, over at least the minimum sample of ${sample}; the rule holds at ${op} ${String(threshold)}`;
  });
}

const revertedLine = ({ commit, pr, revertedBy }: ChangeRow): string => {
  const change = pr === null ? short(commit) : `#${String(pr)} (${short(commit)})`;
  return `- ${change}, reverted by ${short(revertedBy ?? "")}`;
};

/** What is left armed: a person has to know what can still merge. */
function armedLine(stillArmed: DemotionCause["stillArmed"]): string {
  const press = "press **Disable auto-merge** there";
  if (stillArmed === null) {
    return `GitHub did not list the armed pull requests, which can still merge: ${press}.`;
  }
  if (stillArmed.length === 0) return "Every armed pull request was disarmed.";
  const numbers = stillArmed.map((number) => `#${String(number)}`).join(", ");
  return `GitHub did not disarm ${numbers}, which can still merge: ${press}.`;
}

/** The issue's title and body; equal causes give equal text, so a second run changes nothing. */
export function demotionNotice(cause: DemotionCause): { title: string; body: string } {
  const { why, demotions, reverted, flaky, stillArmed, repoUrl } = cause;
  const attempts = flaky.map(
    ({ runId, attempt }) =>
      `- [run ${String(runId)}](${repoUrl}/actions/runs/${String(runId)}), attempt ${String(attempt)}`,
  );
  const lines = [
    marker("off"),
    `Auto-merge is off: ${why}. Until this issue is closed a person merges.`,
    armedLine(stillArmed),
    ...listed("The demotion rule", triggerLines(demotions)),
    ...listed("Reverted changes in the window", reverted.map(revertedLine)),
    ...listed("Attempts that were green only on a second try", attempts),
    "",
    "The way back: fix what caused it. `aletha level --github <snapshot>` shows the numbers. When they",
    "are good again, a comment says so here. While this issue is open `aletha factory merge` merges",
    "nothing, whatever the level is: a person switches auto-merge on again by closing it.",
  ];
  return { title: "Auto-merge is switched off", body: `${lines.join("\n")}\n` };
}

/**
 * The comment once the cause is gone, and the body that says the same and is written first: a run
 * that breaks off in between neither comments twice nor leaves it unsaid. Null when it is known.
 */
export function recoveryNotice(
  body: string,
  why: string,
): { comment: string; body: string } | null {
  const off = `${marker("off")}\n`;
  if (!body.startsWith(off)) return null;
  const comment = [
    `The cause is gone (${why}). Proposal: look at the numbers with \`aletha level\`, then close this issue.`,
    "Until then nothing merges by itself; afterwards the merge run judges every pull request anew.",
  ].join("\n");
  return { comment, body: `${marker("recovered")}\n${comment}\n\n${body.slice(off.length)}` };
}

/** Whether `body` is an issue of the watch. */
export const isDemotionNotice = (body: string): boolean => body.startsWith(MARKER);
