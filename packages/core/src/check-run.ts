// The check runs `aletha gate publish` creates (H-2; docs/architecture/check-runs.md): one request
// body per group of a results file. The file comes from a job that ran with the pull request's
// tree, so nothing of it is copied into a request unchecked. What reaches GitHub of it: the ids of
// a group's checks (cut), their statuses, from which the conclusion is computed again, and the
// report lines of its red checks, which stay inside a code fence they cannot close.
import { GATE_GROUPS, emptyGroupFix, gateGroupName, groupConclusion } from "./gate-group.ts";
import type { GateGroup, GroupConclusion, MemberStatus } from "./gate-group.ts";
import type { GateResult } from "./gate-result.ts";

/**
 * GitHub's limit for a check run's summary. Counted in UTF-8 bytes here, which are never fewer
 * than characters, so the summary fits whichever of the two GitHub counts.
 */
const SUMMARY_MAX = 65535;
const TITLE_MAX = 200;
/** Characters of a check id that are shown: the schema bounds an id's alphabet, not its length. */
const ID_MAX = 80;
/** Characters of one report line that are shown. */
const LINE_MAX = 400;
const FENCE = "```";
const CUT_NOTE =
  "Cut here: the summary of a check run holds at most 65535 bytes. The log of the job that ran the gate has the whole report.";

/** The body of `POST /repos/{owner}/{repo}/check-runs` for one group. */
export interface CheckRunRequest {
  /** `aletha/<group>`, built from `GATE_GROUPS`, never read from the results file. */
  readonly name: string;
  readonly head_sha: string;
  readonly status: "completed";
  readonly conclusion: GroupConclusion;
  readonly output: { readonly title: string; readonly summary: string };
}

/** A check of a group as the summary names it. */
interface Member {
  readonly id: string;
  readonly status: MemberStatus;
  /** A red check's report lines, as the file holds them. */
  readonly lines: readonly string[];
}

/** A line of the summary; `open`: a code fence is open after it. */
interface SummaryLine {
  readonly text: string;
  readonly open: boolean;
}

/** What a member's status is called; fixed words, the only ones beside ids outside the fence. */
const STATUS_WORD = { pass: "passed", fail: "failed", skip: "skipped" } as const;

function wordOf(status: MemberStatus): string {
  return status === undefined ? "not run" : STATUS_WORD[status];
}

/** `text` cut to `max` characters, ending in `…` when cut; never half of a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  return `${/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head}…`;
}

/** The bytes `text` takes in UTF-8. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else bytes += code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * A report line as it may stand inside the code fence: control and format characters, line and
 * paragraph separators and lone surrogates become a space (one entry stays one line, no escape
 * sequence, no hidden reordering), every backtick becomes `'` (only backticks close the fence),
 * and the line is cut to `LINE_MAX`.
 */
function fenced(line: string): string {
  const plain = line.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, " ").replaceAll("`", "'");
  return cut(plain, LINE_MAX);
}

/**
 * The checks of `group` in the file's order, each with the status the run gave it. One pass over
 * the file's lists: the file is untrusted, and its lists are as long as its writer chose.
 */
function membersOf(result: GateResult, group: GateGroup): Member[] {
  const entry = result.groups.find((candidate) => candidate.group === group);
  if (entry === undefined) return [];
  const missing = new Set(entry.missing);
  const judged = new Map(
    result.checks.filter((check) => check.group === group).map((check) => [check.id, check]),
  );
  return entry.checks.map((id) => {
    const check = missing.has(id) ? undefined : judged.get(id);
    const lines = check?.status === "fail" ? check.lines : [];
    return { id, status: check?.status, lines };
  });
}

/** One line: how many checks passed, or which did not and why. */
function titleOf(group: GateGroup, members: readonly Member[]): string {
  if (members.length === 0) return `no check in group ${group}`;
  const noun = members.length === 1 ? "check" : "checks";
  const total = String(members.length);
  const open = members.filter((member) => member.status !== "pass");
  if (open.length === 0) return `${total} ${noun} passed`;
  const named = open.map(({ id, status }) =>
    status === "fail" ? cut(id, ID_MAX) : `${cut(id, ID_MAX)} (${wordOf(status)})`,
  );
  return cut(`${String(open.length)} of ${total} ${noun} failed: ${named.join(", ")}`, TITLE_MAX);
}

/** The summary's lines: one per check with its status, then each red check's report in a fence. */
function summaryLines(group: GateGroup, members: readonly Member[]): SummaryLine[] {
  const outside = (text: string): SummaryLine => ({ text, open: false });
  if (members.length === 0) {
    return [
      outside(
        `The default branch's gate config has no check in the group \`${group}\`: nothing was judged, so this check run fails.`,
      ),
      outside(""),
      outside(`Under \`checks\` of \`.aletha/gate.json\`, ${emptyGroupFix(group)}.`),
      outside(""),
      outside(
        "The pull request that adds it is still judged by the default branch's config: merge that one past this check run.",
      ),
    ];
  }
  const lines = members.map(({ id, status }) =>
    outside(`- \`${cut(id, ID_MAX)}\`: ${wordOf(status)}`),
  );
  for (const member of members.filter((candidate) => candidate.lines.length > 0)) {
    lines.push(
      outside(""),
      outside(`\`${cut(member.id, ID_MAX)}\` reported:`),
      outside(""),
      { text: `${FENCE}text`, open: true },
      ...member.lines.map((line) => ({ text: fenced(line), open: true })),
      outside(FENCE),
    );
  }
  return lines;
}

/**
 * `lines` joined; when they exceed `SUMMARY_MAX` bytes, as many whole lines as fit before the
 * closing note, with an open code fence closed first.
 */
function fit(lines: readonly SummaryLine[]): string {
  const whole = lines.map((line) => line.text).join("\n");
  if (utf8Length(whole) <= SUMMARY_MAX) return whole;
  const closing = `${FENCE}\n\n${CUT_NOTE}`;
  const budget = SUMMARY_MAX - utf8Length(closing) - 1;
  const kept: SummaryLine[] = [];
  let used = 0;
  for (const line of lines) {
    used += utf8Length(line.text) + 1;
    if (used > budget) break;
    kept.push(line);
  }
  const end = kept.at(-1)?.open === true ? closing : `\n${CUT_NOTE}`;
  return [...kept.map((line) => line.text), end].join("\n");
}

/**
 * The three check runs of a results file for the commit `headSha`, in `GATE_GROUPS` order. Each
 * `name` comes from `GATE_GROUPS`; each `conclusion` is computed from the statuses the file gives
 * the group's checks (`groupConclusion`), the same rule `parseGateResult` holds the file to; the
 * title is one line of at most 200 characters, the summary at most 65535 bytes.
 */
export function checkRunRequests(result: GateResult, headSha: string): CheckRunRequest[] {
  return GATE_GROUPS.map((group) => {
    const members = membersOf(result, group);
    return {
      name: gateGroupName(group),
      head_sha: headSha,
      status: "completed",
      conclusion: groupConclusion(members.map((member) => member.status)),
      output: { title: titleOf(group, members), summary: fit(summaryLines(group, members)) },
    };
  });
}
