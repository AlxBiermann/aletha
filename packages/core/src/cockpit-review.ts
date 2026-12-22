import type { HeadCriterion, HeadJudgement, HeadProof } from "./cockpit-head.ts";
import { isGrave } from "./cockpit-head.ts";
import { cockpitPage, html, lamps, link, points, table, trusted } from "./cockpit-html.ts";
import type { CockpitLinks, Html, Lamp, PageNeeds } from "./cockpit-html.ts";
import { evidenceText, judgementText, plural, threadsText } from "./cockpit-queue-page.ts";
import type { OpenPull, OpenSnapshot } from "./cockpit-snapshot.ts";
import { mediaHtml } from "./evidence-page.ts";
import type { ShownMedia } from "./evidence-page.ts";
import { humanMergeFiles } from "./policy-paths.ts";
import type { Policy } from "./policy.ts";
import { neverAutomaticFiles, onEvidenceAlone } from "./review-queue.ts";
import type { QueueItem } from "./review-queue.ts";
import type { ReviewFinding } from "./review.ts";

// The cockpit's evidence view (K-3): one pull request judged without its diff. What is red or
// missing comes first, then the goal and the frozen criteria, each with its proof. The page links
// the diff and never holds it. Every text is the pull request's own word: it is escaped, makes no
// link, and media come only from the validated bundle.

/** The media of the bundle by run id with how the page loads them, or why there are none here. */
export type MediaView =
  | {
      readonly needs: NonNullable<PageNeeds["media"]>;
      readonly runs: ReadonlyMap<string, readonly ShownMedia[]>;
    }
  | { readonly why: string };

/**
 * How a judgement is given, from whoever can send one: `aletha cockpit serve` (#1237) passes its
 * forms. Shown only when the item can be judged on its evidence.
 */
export interface Decision {
  readonly markup: Html;
  readonly forms: boolean;
}

export interface EvidenceViewInput {
  readonly open: Pick<OpenSnapshot, "repo" | "url" | "fetchedAt">;
  readonly pull: OpenPull;
  /** The pull request as `reviewQueue` judged it. */
  readonly item: QueueItem;
  /** What the clone says about the head; null when it does not hold it. */
  readonly head: HeadJudgement | null;
  readonly policy: Policy;
  readonly media: MediaView;
  readonly links: CockpitLinks;
  readonly decision?: Decision;
  /** The button of the running cockpit that fetches again. */
  readonly refresh?: Html;
}

/** Transcript lines that stand open; the lines before them are folded. */
const TAIL_LINES = 20;
/** Folded lines at most: a transcript is evidence to skim, and the file is in the repository. */
const FOLDED_LINES = 2000;

function transcriptHtml(id: string, transcript: string | null): Html {
  if (transcript === null) return html`<p class="hold">The transcript cannot be read.</p>`;
  const lines = transcript.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  const cut = Math.max(0, lines.length - TAIL_LINES);
  const folded = lines.slice(Math.max(0, cut - FOLDED_LINES), cut);
  const left = cut - folded.length;
  const note = left === 0 ? "" : `[${String(left)} earlier lines are in the transcript file]\n`;
  const tail = lines.slice(cut).join("\n");
  return html`${
      cut === 0
        ? null
        : html`<details>
            <summary>${folded.length} earlier lines of the ${id} transcript</summary>
            <pre>${note}${folded.join("\n")}</pre>
          </details>`
    }
    <p class="quiet">
      ${cut === 0 ? "Transcript" : `Last ${String(TAIL_LINES)} lines of the transcript`}
    </p>
    <pre>${tail === "" ? "(no output)" : tail}</pre>`;
}

function proofMedia(proof: HeadProof, media: MediaView): Html | null {
  const { id, artifacts = [] } = proof.run;
  if (artifacts.length === 0) return null;
  if ("why" in media) {
    const names = artifacts.map(({ kind, path }) => html`${kind} <code>${path}</code>`);
    return html`<p>Media of this proof, not shown here: ${media.why}</p>
      ${points(names)}`;
  }
  const shown = media.runs.get(id) ?? [];
  return html`${shown.map((item) => trusted(mediaHtml(id, item)))}`;
}

/** `passed`, or what is wrong, with its colour. */
function proofState(proof: HeadProof | undefined): Html {
  if (proof === undefined) return html`<span class="state hold">no proof</span>`;
  if (proof.failure !== null) return html`<span class="state hold">failed</span>`;
  return proof.stale
    ? html`<span class="state hold">stale</span>`
    : html`<span class="state go">passed</span>`;
}

/** The proof of one criterion, or the criterion without one. */
interface Pair {
  readonly id: string;
  readonly criterion: HeadCriterion | undefined;
  readonly proof: HeadProof | undefined;
}

/** Without a proof, with one that did not pass, or with one of another change. */
const isBroken = ({ proof }: Pair) => proof?.failure !== null || proof.stale;

/** Every criterion with its proof and every proof without a criterion; what is broken first. */
function pairsOf({ criteria, proofs }: HeadJudgement): Pair[] {
  const frozen = criteria.map((criterion): Pair => {
    const proof = proofs.find(({ run }) => run.id === criterion.id);
    return { id: criterion.id, criterion, proof };
  });
  const others = proofs
    .filter(({ run }) => !criteria.some(({ id }) => id === run.id))
    .map((proof): Pair => ({ id: proof.run.id, criterion: undefined, proof }));
  const all = [...frozen, ...others];
  return [...all.filter(isBroken), ...all.filter((pair) => !isBroken(pair))];
}

function pairHtml({ id, criterion, proof }: Pair, media: MediaView): Html {
  const run = proof?.run;
  const pattern =
    run?.expectOutput === undefined
      ? null
      : html`, output must match <code>/${run.expectOutput}/</code>`;
  const details =
    run === undefined || proof === undefined
      ? null
      : html`<p>${run.claim}</p>
          <pre><code>${run.command}</code></pre>
          <p>Exit ${run.exitCode}, expected ${run.expectExit}${pattern}.</p>
          ${proof.failure === null ? null : html`<p class="hold">${proof.failure}</p>`}
          ${proofMedia(proof, media)} ${transcriptHtml(id, proof.transcript)}`;
  const text = criterion?.text ?? "none that names this proof";
  return html`<li class="item" id="${id}">
    <h3>${id} ${proofState(proof)}</h3>
    <p class="quiet">Criterion: ${text}</p>
    ${details}
  </li>`;
}

function proofsHtml(head: HeadJudgement | null, media: MediaView): Html | null {
  const pairs = head === null ? [] : pairsOf(head);
  if (head === null || pairs.length === 0) return null;
  const changes = head.criteriaChanges;
  const frozen =
    head.criteria.length === 0
      ? "No criteria were frozen for this ticket: check that the proofs cover the goal."
      : "The criteria were frozen when the ticket started.";
  return html`<section aria-labelledby="proofs">
    <h2 id="proofs">Criteria and proofs</h2>
    <p>${frozen} A proof is a command with what it printed.</p>
    ${
      changes.length === 0
        ? null
        : html`<p>The criteria were changed after the start, for this reason:</p>
            ${points(changes)}`
    }
    <ol class="stack wide">
      ${pairs.map((pair) => pairHtml(pair, media))}
    </ol>
  </section>`;
}

const findingHtml = ({ severity, file, line, summary, resolution }: ReviewFinding): Html => {
  const place = `${file}${line === null ? "" : `:${String(line)}`}`;
  const answer = resolution ?? "not answered";
  return html`<strong>${severity}</strong> <code>${place}</code> ${summary}
    <span class="quiet">Answer: ${answer}</span>`;
};

function reviewHtml(head: HeadJudgement | null): Html | null {
  if (head === null) return null;
  const { review } = head;
  const title = html`<h2 id="review">Independent review</h2>`;
  if (review === null) {
    return html`<section aria-labelledby="review">
      ${title}
      <p>No second agent's review is recorded at this head.</p>
    </section>`;
  }
  const grave = review.findings.filter(({ severity }) => isGrave(severity));
  const others = review.findings.filter(({ severity }) => !isGrave(severity));
  const verdict = review.verdict === "approve" ? "approves" : "asks for changes";
  return html`<section aria-labelledby="review">
    ${title}
    <p>${review.reviewer} ${verdict}, with ${plural(review.findings.length, "finding")}.</p>
    ${review.findings.length === 0 ? null : points([...grave, ...others].map(findingHtml))}
  </section>`;
}

/** Whose look a changed path needs, in words. */
function pathNote(path: string, policy: Policy): Html | string {
  if (neverAutomaticFiles([path], policy).length > 0) {
    return html`<span class="hold">needs a look at the diff</span>`;
  }
  return humanMergeFiles([path], policy).length > 0
    ? "outside agentPaths: a person merges it"
    : "agents may change it";
}

function pathsHtml({ pull, head, policy }: EvidenceViewInput): Html {
  const paths = [...new Set([...pull.files, ...(head?.paths ?? [])])].sort();
  const never = neverAutomaticFiles(paths, policy).map(({ file }) => file);
  const ordered = [...never, ...paths.filter((path) => !never.includes(path))];
  const rows = ordered.map((path) => [html`<code>${path}</code>`, pathNote(path, policy)]);
  return html`<section aria-labelledby="paths">
<h2 id="paths">Changed paths</h2>
<p>${never.length === 0 ? "No path rules out a judgement on the evidence alone." : `${String(never.length)} of ${String(paths.length)} paths rule out a judgement on the evidence alone.`}</p>
<details${paths.length <= 30 ? trusted(" open") : null}><summary>${paths.length} changed paths</summary>
${table("Changed paths", ["Path", "Who decides"], rows)}</details>
</section>`;
}

/** What is missing, or the way to decide: never both. */
function decisionHtml({ item, decision }: EvidenceViewInput): Html {
  if (!onEvidenceAlone(item)) {
    return html`<section aria-labelledby="missing">
      <h2 id="missing">Missing for a judgement on the evidence</h2>
      ${points(item.missing, true)}
      <p>
        Until then this page offers no approval.
        ${link(`${item.url}/files`, "Read the diff on GitHub")}
      </p>
    </section>`;
  }
  const own = html`<p>
      Every proof passed on this head, every check is green and no path needs a look at the diff.
    </p>
    <p>
      ${link(item.url, "Approve it on GitHub")}, for the head
      <code>${item.headSha.slice(0, 10)}</code>.
    </p>`;
  return html`<section aria-labelledby="decide" class="panel">
    <h2 id="decide">Decide</h2>
    ${decision?.markup ?? own}
  </section>`;
}

const RESULTS: Readonly<Record<string, string>> = { success: "go", failure: "hold" };

function checksHtml({ checks }: OpenPull): Html {
  const red = (conclusion: string | null) => (conclusion === "success" ? 1 : 0);
  const rows = [...checks]
    .sort((a, b) => red(a.conclusion) - red(b.conclusion) || (a.name < b.name ? -1 : 1))
    .map(({ name, conclusion, counts }) => {
      const text = conclusion === null ? "not finished" : conclusion.replaceAll("_", " ");
      const sum =
        counts === null ? "" : `${String(counts.passed)} of ${String(counts.total)} passed`;
      return [name, html`<span class="state ${RESULTS[text] ?? "quiet"}">${text}</span>`, sum];
    });
  return html`<section aria-labelledby="checks">
    <h2 id="checks">Checks at this head</h2>
    ${rows.length === 0 ? html`<p>No check ran at this head.</p>` : table("Checks at this head", ["Check", "Result", "Counts"], rows)}
  </section>`;
}

const lampOf = (pair: Pair): Lamp => (isBroken(pair) ? "hold" : "go");

/** Where the parts this page leaves out are: the diff, the ticket, CI's own evidence page. */
function sourcesHtml({ open, pull, item }: EvidenceViewInput): Html {
  const ticket = pull.ticket?.number;
  const sources = [
    link(`${item.url}/files`, "The diff on GitHub"),
    ...(ticket === undefined
      ? []
      : [link(`${open.url}/issues/${String(ticket)}`, `Ticket #${String(ticket)}`)]),
    ...(pull.evidencePage === null
      ? []
      : [link(pull.evidencePage, "Evidence page of this head, uploaded by CI")]),
  ];
  return html`<section aria-labelledby="sources">
    <h2 id="sources">Elsewhere</h2>
    ${points(sources)}
  </section>`;
}

/** The evidence view of one pull request; see `EvidenceViewInput`. */
export function renderEvidenceView(input: EvidenceViewInput): string {
  const { open, pull, item, head, media, links, decision, refresh } = input;
  const offered = onEvidenceAlone(item) ? decision : undefined;
  const pairs = head === null ? [] : pairsOf(head);
  return cockpitPage({
    title: `#${String(pull.number)}`,
    heading: `#${String(pull.number)} ${pull.title}`,
    longHeading: true,
    current: null,
    links,
    ...("needs" in media ? { media: media.needs } : {}),
    forms: offered?.forms === true || refresh !== undefined,
    verdict: html`${pairs.length === 0 ? null : lamps([pairs.map(lampOf)])}
      <p>${judgementText(item)}: ${evidenceText(item.evidence)}.${threadsText(item)}</p>
      <p class="quiet">
        Head <code>${pull.headSha.slice(0, 10)}</code> into ${pull.base}, as GitHub had it at
        ${open.fetchedAt}. ${link(item.url, "Open it on GitHub")}
      </p>
      ${refresh ?? null}`,
    main: html`${decisionHtml(input)}
      <section aria-labelledby="goal">
        <h2 id="goal">Goal</h2>
        ${
          head?.goal == null
            ? html`<p>The author wrote no summary at this head.</p>`
            : html`<p class="quiet">In the author's words:</p>
                ${head.goal.split(/\n{2,}/).map((text) => html`<p>${text}</p>`)}`
        }
        <p>It waits for a person because of:</p>
        ${points(item.reasons.map(({ text }) => text))}
      </section>
      ${proofsHtml(head, media)} ${reviewHtml(head)} ${checksHtml(pull)} ${pathsHtml(input)}
      ${sourcesHtml(input)}`,
  });
}
