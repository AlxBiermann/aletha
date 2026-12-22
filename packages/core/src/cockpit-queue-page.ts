import { cockpitPage, html, lamps, link, points } from "./cockpit-html.ts";
import type { CockpitLinks, Html, Lamp } from "./cockpit-html.ts";
import { onEvidenceAlone } from "./review-queue.ts";
import type { EvidenceState, QueueEvidence, QueueItem } from "./review-queue.ts";
import type { SampleStatus } from "./sample-draw.ts";

// The cockpit's queue page (K-3): what waits for a person, and the merged changes to look at again.
// Titles, paths and check names come from pull requests and are text here, whatever they hold.

/** A merged change drawn for a review afterwards, as the page names it. */
export interface OpenSample {
  readonly commit: string;
  readonly mergedAt: string;
  readonly pr: number | null;
}

/** The day's sample, or why there is none. */
export type SampleView =
  | {
      readonly on: string;
      /** The options the sample was drawn with, as `record` needs them; empty for the defaults. */
      readonly options: string;
      readonly open: readonly OpenSample[];
      readonly status: SampleStatus;
    }
  | { readonly why: string };

/** What the running cockpit adds to the queue: its forms in place of commands to type. */
export interface QueueActions {
  /** The button that fetches again; null without a token to do it with. */
  readonly refresh: Html | null;
  readonly sample: (sample: OpenSample, on: string) => Html;
}

export interface QueuePageInput {
  readonly repo: string;
  /** The repository's page on GitHub. */
  readonly url: string;
  readonly fetchedAt: string;
  readonly items: readonly QueueItem[];
  readonly samples: SampleView;
  readonly links: CockpitLinks;
  readonly actions?: QueueActions;
}

const STATE_TEXT: Readonly<Record<EvidenceState, string>> = {
  none: "no evidence",
  invalid: "invalid evidence",
  failed: "a proof failed",
  incomplete: "a criterion has no proof",
  stale: "stale evidence",
  unchecked: "not compared with this head",
  current: "current evidence",
};

/** `1 day`, `2 days`; `many` when the plural is no `s`. */
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${String(n)} ${n === 1 ? one : many}`;

/** `current evidence, 4 of 4 proofs passed, 2 screenshots or videos`. */
export function evidenceText({ state, criteria, passed, media }: QueueEvidence): string {
  if (state === "none" || state === "invalid") return STATE_TEXT[state];
  const shown =
    media === 0 ? "no media" : plural(media, "screenshot or video", "screenshots and videos");
  return `${STATE_TEXT[state]}, ${String(passed)} of ${plural(criteria, "proof")} passed, ${shown}`;
}

/** One lamp per criterion: green only for a proof known to have passed on this very head. */
function evidenceLamps({ state, criteria, passed }: QueueEvidence): Html | null {
  if (criteria === 0) return null;
  const lit = state === "unchecked" ? "off" : "go";
  const row = Array.from({ length: criteria }, (_, i): Lamp => (i < passed ? lit : "hold"));
  return lamps([row]);
}

/** Whether `item` can be judged on its evidence, as a sentence with its colour. */
export function judgementText(item: QueueItem): Html {
  return onEvidenceAlone(item)
    ? html`<span class="state go">Can be judged on its evidence</span>`
    : html`<span class="state hold">Needs more than the evidence</span>`;
}

/** ` 2 review threads unresolved.`, or nothing. */
export function threadsText({ unresolvedThreads: open }: QueueItem): string {
  return open === 0 ? "" : ` ${plural(open, "review thread")} unresolved.`;
}

function itemHtml(item: QueueItem, links: CockpitLinks): Html {
  const number = `#${String(item.number)}`;
  const age = item.ageDays === 0 ? "opened today" : `open for ${plural(item.ageDays, "day")}`;
  const by = { human: "by a person", bot: "by an app", unknown: "by an unknown account" };
  return html`<li class="item">
    <h3>${link(links.pull(item.number), html`${number} ${item.title}`)}</h3>
    <p class="quiet">${age}, ${by[item.author]}. ${link(item.url, `${number} on GitHub`)}</p>
    ${item.blocks === null ? null : html`<p>${item.blocks}</p>`} ${evidenceLamps(item.evidence)}
    <p>${judgementText(item)}: ${evidenceText(item.evidence)}.${threadsText(item)}</p>
    <p>Waits for a person because of:</p>
    ${points(item.reasons.map(({ text }) => text))}
    ${
      item.missing.length === 0
        ? null
        : html`<p>Missing for a judgement on the evidence:</p>
            ${points(item.missing, true)}`
    }
  </li>`;
}

interface Tier {
  readonly id: string;
  readonly title: string;
  readonly holds: (item: QueueItem) => boolean;
}

/** The parts of the queue, in `reviewQueue`'s order. */
const TIERS: readonly Tier[] = [
  { id: "blocking", title: "Holds up the main line", holds: ({ blocks }) => blocks !== null },
  {
    id: "ready",
    title: "Ready for a reviewer",
    holds: ({ blocks, waitsFor }) => blocks === null && waitsFor === "reviewer",
  },
  {
    id: "author",
    title: "Waits for its author",
    holds: ({ blocks, waitsFor }) => blocks === null && waitsFor === "author",
  },
];

function tierHtml({ id, title, holds }: Tier, { items, links }: QueuePageInput): Html[] {
  const own = items.filter(holds);
  if (own.length === 0) return [];
  return [
    html`<section aria-labelledby="${id}">
      <h2 id="${id}">${title}</h2>
      <ol class="stack wide">
        ${own.map((item) => itemHtml(item, links))}
      </ol>
    </section>`,
  ];
}

function sampleHtml(
  sample: OpenSample,
  { on, options }: { readonly on: string; readonly options: string },
  { url, actions }: QueuePageInput,
): Html {
  const { commit, mergedAt, pr } = sample;
  const short = commit.slice(0, 10);
  const page =
    pr === null
      ? link(`${url}/commit/${commit}`, `commit ${short}`)
      : link(`${url}/pull/${String(pr)}`, `#${String(pr)}`);
  return html`<li class="item">
    <h3>${page}, merged on ${mergedAt.slice(0, 10)}</h3>
    <p>Look at it again, then record what you found:</p>
    ${
      actions?.sample(sample, on) ??
      html`<pre><code>aletha cockpit sample record ${commit} --on ${on}${options} --outcome ok</code></pre>`
    }
  </li>`;
}

function samplesHtml(input: QueuePageInput): Html {
  const body = (view: SampleView) => {
    if ("why" in view) return html`<p>${view.why}</p>`;
    const { reviewed, findings } = view.status;
    const so = `${plural(reviewed, "sample")} reviewed so far, ${String(findings)} with a finding.`;
    return html`<p>${so} The draw is by chance and the same for everyone on ${view.on}.</p>
      ${
        view.open.length === 0
          ? html`<p>No merged change waits for a second look.</p>`
          : html`<ul class="stack wide">
              ${view.open.map((sample) => sampleHtml(sample, view, input))}
            </ul>`
      }`;
  };
  return html`<section aria-labelledby="samples">
    <h2 id="samples">Merged without a review, drawn for a second look</h2>
    ${body(input.samples)}
  </section>`;
}

/** The queue page: what `reviewQueue` returned, in its order, and the open samples of the day. */
export function renderReviewQueue(input: QueuePageInput): string {
  const { items, repo, url, fetchedAt, links, actions } = input;
  const ready = items.filter(onEvidenceAlone).length;
  const waiting = plural(items.length, "pull request waits", "pull requests wait");
  return cockpitPage({
    title: "Review queue",
    heading: items.length === 0 ? "Nothing waits for a person" : `${waiting} for a person`,
    current: "queue",
    links,
    forms: actions !== undefined,
    verdict: html`<p>
        ${items.length === 0 ? "" : `${String(ready)} of them can be judged on the evidence alone.`}
      </p>
      <p class="quiet">
        ${link(url, repo)}, as GitHub had it at ${fetchedAt}.
        ${actions?.refresh == null ? html`Fetch again with <code>aletha cockpit fetch</code>.` : null}
      </p>
      ${actions?.refresh ?? null}`,
    main: html`${TIERS.flatMap((tier) => tierHtml(tier, input))} ${samplesHtml(input)}`,
  });
}
