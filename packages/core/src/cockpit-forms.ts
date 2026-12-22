import type { HeadJudgement } from "./cockpit-head.ts";
import { cockpitPage, html, link, points } from "./cockpit-html.ts";
import type { CockpitLinks, Html } from "./cockpit-html.ts";
import { plural } from "./cockpit-queue-page.ts";
import type { OpenSample } from "./cockpit-queue-page.ts";
import type { Decision } from "./cockpit-review.ts";
import type { QueueItem } from "./review-queue.ts";

// What only the running cockpit has (`aletha cockpit serve`): its forms and the page that says what
// one of them did. No script: the browser opens a dialog by the button that names it (`commandfor`,
// in every browser since the end of 2025) and moves the focus into it and back. docs/architecture/cockpit.md.

/** Where a form goes, and the token of the session it carries. */
export interface FormTarget {
  readonly action: string;
  readonly token: string;
}

/** The field of a form that holds the session's token. */
export const FORM_TOKEN_FIELD = "form";
/** Characters of a sentence a reviewer writes into a form. */
export const NOTE_MAX = 1000;

function hidden(fields: Readonly<Record<string, string>>): Html {
  const inputs = Object.entries(fields).map(
    ([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`,
  );
  return html`${inputs}`;
}

/** The button that runs a fetch again; `what` tells the server which snapshot. */
export function refreshForm({ action, token }: FormTarget, what: string, label: string): Html {
  return html`<form method="post" action="${action}">
    ${hidden({ [FORM_TOKEN_FIELD]: token, what })}
    <button type="submit" class="plain">${label}</button>
  </form>`;
}

interface Dialog {
  readonly id: string;
  readonly title: string;
  readonly body: Html;
}

/** A button that opens the dialog `id`. */
const opener = (id: string, label: string, plain: boolean): Html =>
  html`<button
    type="button"
    class="${plain ? "plain" : "solid"}"
    commandfor="${id}"
    command="show-modal"
  >
    ${label}
  </button>`;

const canceller = (id: string): Html =>
  html`<button type="button" class="plain" commandfor="${id}" command="close">Cancel</button>`;

const dialogHtml = ({ id, title, body }: Dialog): Html =>
  html`<dialog id="${id}" aria-labelledby="${id}-title">
    <div class="stack">
      <h3 id="${id}-title" tabindex="-1" autofocus>${title}</h3>
      ${body}
    </div>
  </dialog>`;

export interface DecisionInput {
  readonly review: FormTarget;
  readonly item: QueueItem;
  /** The base branch that was shown. */
  readonly base: string;
  readonly head: HeadJudgement;
  /** sha256 of the evidence record at this head. */
  readonly digest: string;
}

/** Approve or send back, each behind a dialog that says what will be sent. */
export function decisionForms({ review, item, base, head, digest }: DecisionInput): Decision {
  const { number, headSha } = item;
  const name = `#${String(number)}`;
  const fields = (decision: string) =>
    hidden({ [FORM_TOKEN_FIELD]: review.token, decision, head: headSha, base });
  const what = html`<p>
    GitHub gets one review in your name, for the head <code>${headSha.slice(0, 10)}</code> and no
    other. It names ${plural(head.criteria.length, "criterion", "criteria")} and the evidence record
    with the sha256 <code>${digest.slice(0, 10)}…</code>.
  </p>`;
  const approve = dialogHtml({
    id: "approve",
    title: `Approve ${name} on its evidence?`,
    body: html`${what}
      <p>This does not merge. GitHub's rules or the merge decision do that.</p>
      <form method="post" action="${review.action}" class="buttons">
        ${fields("approve")}
        <button type="submit" class="solid">Approve</button>
        ${canceller("approve")}
      </form>`,
  });
  const request = dialogHtml({
    id: "request",
    title: `Request changes on ${name}?`,
    body: html`${what}
      <form method="post" action="${review.action}" class="stack">
        ${fields("request-changes")}
        <p>
          <label for="note">What has to change, in one sentence</label>
          <input
            id="note"
            name="note"
            type="text"
            required
            maxlength="${NOTE_MAX}"
            autocomplete="off"
          />
        </p>
        <div class="buttons">
          <button type="submit" class="solid">Request changes</button>
          ${canceller("request")}
        </div>
      </form>`,
  });
  const markup = html`<p>
      Every proof passed on this head, every check is green and no path needs a look at the diff.
    </p>
    <div class="buttons">
      ${opener("approve", "Approve", false)} ${opener("request", "Request changes", true)}
    </div>
    ${approve} ${request}`;
  return { markup, forms: true };
}

/** How to decide when the cockpit has no token to send anything with. */
export function unsignedDecision({ url }: Pick<QueueItem, "url">): Decision {
  const markup = html`<p>
    To decide here, start the cockpit with your own token in <code>GITHUB_TOKEN</code>. Until then,
    ${link(url, "approve it on GitHub")}.
  </p>`;
  return { markup, forms: false };
}

/** Records what a second look at the merged `sample` of the day `on` found. */
export function sampleForm({ action, token }: FormTarget, sample: OpenSample, on: string): Html {
  const { commit } = sample;
  const field = `note-${commit.slice(0, 10)}`;
  return html`<form method="post" action="${action}" class="stack">
    ${hidden({ [FORM_TOKEN_FIELD]: token, commit, on })}
    <p>
      <label for="${field}">What is wrong, in one sentence (only for a finding)</label>
      <input id="${field}" name="note" type="text" maxlength="${NOTE_MAX}" autocomplete="off" />
    </p>
    <div class="buttons">
      <button type="submit" class="plain" name="outcome" value="ok">Nothing wrong</button>
      <button type="submit" class="plain" name="outcome" value="finding">Record a finding</button>
    </div>
  </form>`;
}

/** What a form did, or why it did nothing. */
export interface Outcome {
  readonly good: boolean;
  /** The word before the first line, when it is neither `Done` nor `Not done`. */
  readonly label?: string;
  /** What came of it, in a few words; also the page's title, which a browser announces. */
  readonly heading: string;
  /** What happened, or each reason; the first one is announced. */
  readonly lines: readonly string[];
  readonly code: { readonly about: string; readonly text: string } | null;
  /** Where to go on: addresses the cockpit made, with their labels. */
  readonly next: readonly { readonly href: string; readonly label: string }[];
}

/** The lines after the first one and the command to copy; nothing when there is neither. */
function detailsHtml({ good, lines: [, ...more], code }: Outcome): Html | null {
  if (more.length === 0 && code === null) return null;
  return html`<section aria-labelledby="what">
    <h2 id="what">${good ? "What else" : "What else is in the way"}</h2>
    ${more.length === 0 ? null : points(more, !good)}
    ${
      code === null
        ? null
        : html`<p>${code.about}</p>
            <pre><code>${code.text}</code></pre>`
    }
  </section>`;
}

/**
 * The page after a form was sent. What came of it is a live region, and the focus starts on it,
 * since a live region a page loads with is not announced everywhere.
 */
export function renderOutcome(outcome: Outcome, links: CockpitLinks, action: Html | null): string {
  const { good, heading, lines, next, label = good ? "Done" : "Not done" } = outcome;
  return cockpitPage({
    title: heading,
    heading,
    longHeading: true,
    current: null,
    links,
    forms: action !== null,
    verdict: html`<p role="${good ? "status" : "alert"}" tabindex="-1" autofocus>
      <span class="state ${good ? "go" : "hold"}">${label}</span>. ${lines[0] ?? heading}
    </p>`,
    main: html`${detailsHtml(outcome)}
      <section aria-labelledby="next">
        <h2 id="next">Go on</h2>
        ${points(next.map(({ href, label }) => link(href, label)))} ${action}
      </section>`,
  });
}
