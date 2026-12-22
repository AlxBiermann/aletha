import { COCKPIT_STYLE, COCKPIT_STYLE_HASH } from "./cockpit-style.ts";
import { escapeHtml } from "./evidence-page.ts";
import { printable } from "./policy.ts";

// The frame of every cockpit page and the one way to put text into it (K-1, K-3). Pages show what
// strangers' pull requests wrote, so `html` escapes every value that is not `Html` already, and
// nothing else makes `Html` of a string but `trusted`. A page is one document without script, and
// its policy admits the style sheet by its hash. What `aletha cockpit serve` (#1237) may rely on is
// in docs/architecture/cockpit-pages.md, "What the server builds on".

/** Markup that is safe to put into a page. */
export class Html {
  readonly markup: string;

  constructor(markup: string) {
    this.markup = markup;
  }
}

type Value = Html | string | number | null | readonly Html[];

/** `text` with control and direction characters shown as `\u{…}`; line breaks and tabs stay. */
export function shownText(text: string): string {
  return text.replace(/[^\n\t]+/g, printable);
}

function markupOf(value: Value): string {
  if (value === null) return "";
  if (value instanceof Html) return value.markup;
  if (typeof value === "string") return escapeHtml(shownText(value));
  if (typeof value === "number") return String(value);
  return value.map(({ markup }) => markup).join("\n");
}

/** A template of markup; every value in it is escaped unless it is `Html`. */
export function html(parts: TemplateStringsArray, ...values: readonly Value[]): Html {
  return new Html(parts.map((part, i) => part + markupOf(values[i] ?? null)).join(""));
}

/** Markup another renderer of core made and escaped (`mediaHtml`). Never for a text. */
export const trusted = (markup: string): Html => new Html(markup);

/** An https address, a file next to the page, or a path of the same server. */
const LINK = /^(?:https:\/\/[^\s"<>]+|[\w-]+\.html|\/(?!\/)[\w./-]*)$/;

/** A link to `href`, which the cockpit made; its label alone when it is no address of `LINK`. */
export function link(href: string | null, label: string | Html): Html {
  return href !== null && LINK.test(href) ? html`<a href="${href}">${label}</a>` : html`${label}`;
}

/** Where the pages find each other: files next to each other, or routes; null: not there. */
export interface CockpitLinks {
  readonly overview: string | null;
  readonly queue: string | null;
  readonly pull: (number: number) => string | null;
}

/** What a page loads and does beyond text, for its policy. */
export interface PageNeeds {
  /** `embedded`: `data:` URLs in the page; `served`: from the page's own origin. */
  readonly media?: "embedded" | "served";
  /** Whether it holds a form, which may only be sent to its own origin. */
  readonly forms?: boolean;
}

/**
 * The Content Security Policy of a page: nothing but the one style sheet, and media and forms only
 * where the page has them. A server sends it as a header too, with `frame-ancestors 'none'`, which
 * a `meta` element cannot carry.
 */
export function cockpitCsp({ media, forms = false }: PageNeeds = {}): string {
  const from = media === "served" ? "'self'" : "data:";
  return [
    "default-src 'none'",
    `style-src '${COCKPIT_STYLE_HASH}'`,
    // The empty icon below is a `data:` URL too: without it a browser asks for /favicon.ico.
    `img-src data:${media === "served" ? " 'self'" : ""}`,
    ...(media === undefined ? [] : [`media-src ${from}`]),
    `form-action ${forms ? "'self'" : "'none'"}`,
    "base-uri 'none'",
  ].join("; ");
}

/**
 * The policy `aletha cockpit serve` sends with every response: what any of its pages needs, and no
 * frame around them. A page's own `meta` policy narrows it, since a browser enforces both.
 */
export const SERVED_CSP = `${cockpitCsp({ media: "served", forms: true })}; frame-ancestors 'none'`;

/** One page of the cockpit; `heading` is its only `h1`. */
export interface CockpitPage extends PageNeeds {
  readonly title: string;
  readonly heading: string;
  /** Whether the heading is a text of its own length, set smaller. */
  readonly longHeading?: boolean;
  readonly current: "overview" | "queue" | null;
  readonly links: CockpitLinks;
  /** What stands under the heading in the band. */
  readonly verdict: Html;
  readonly main: Html;
}

function navigation({ links, current }: Pick<CockpitPage, "links" | "current">): Html {
  const entries = [
    { id: "overview", label: "Overview", href: links.overview },
    { id: "queue", label: "Review queue", href: links.queue },
  ].flatMap(({ id, label, href }) => {
    if (href === null) return [];
    const marked = id === current ? html` aria-current="page"` : null;
    return [html`<li><a href="${href}" ${marked}>${label}</a></li>`];
  });
  return entries.length === 0
    ? html``
    : html`<nav aria-label="Cockpit">
        <ul>
          ${entries}
        </ul>
      </nav>`;
}

/** The whole document of `page`; the same input gives the same bytes. */
export function cockpitPage(page: CockpitPage): string {
  const size = page.longHeading === true ? html` class="long"` : null;
  const document = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${cockpitCsp(page)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<link rel="icon" href="data:,">
<title>${page.title} - Aletha cockpit</title>
<style>${trusted(COCKPIT_STYLE)}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="band">
<div class="in">
<div class="top"><p>Aletha cockpit</p>${navigation(page)}</div>
<h1${size}>${page.heading}</h1>
${page.verdict}
</div>
</header>
<main id="main" class="in" tabindex="-1">
${page.main}
</main>
</body>
</html>
`;
  return document.markup;
}

/** What a lamp says: `go` proven or passed, `hold` broken, `off` open or not known. */
export type Lamp = "go" | "hold" | "off";

/**
 * Rows of square lamps, one lamp per criterion or proof. For sighted readers only: the text next
 * to it says the same, so assistive technology skips it.
 */
export function lamps(rows: readonly (readonly Lamp[])[]): Html {
  const step = 18;
  const width = Math.max(1, ...rows.map((row) => row.length)) * step;
  const squares = rows.flatMap((row, y) =>
    row.map(
      (lamp, x) =>
        html`<rect
          class="lamp ${lamp}"
          x="${x * step + 2}"
          y="${y * step + 2}"
          width="12"
          height="12"
        />`,
    ),
  );
  const height = rows.length * step;
  return html`<svg
    class="lamps"
    aria-hidden="true"
    width="${width}"
    height="${height}"
    viewBox="0 0 ${width} ${height}"
  >
    ${squares}
  </svg>`;
}

/** A table that scrolls on its own on a narrow screen, reachable by keyboard. */
export function table(
  label: string,
  heads: readonly string[],
  rows: readonly (readonly (Html | string)[])[],
): Html {
  const head = heads.map((text) => html`<th scope="col">${text}</th>`);
  const body = rows.map(([first = "", ...cells]) => {
    const rest = cells.map((value) => html`<td>${value}</td>`);
    return html`<tr>
      <th scope="row">${first}</th>
      ${rest}
    </tr>`;
  });
  return html`<div class="scroll" role="region" aria-label="${label}" tabindex="0">
    <table>
      <thead>
        <tr>
          ${head}
        </tr>
      </thead>
      <tbody>
        ${body}
      </tbody>
    </table>
  </div>`;
}

/** A list of texts, each a point with a rule at its side; `hold` colours the rule red. */
export function points(items: readonly (Html | string)[], hold = false): Html {
  const rows = items.map((item) => html`<li>${item}</li>`);
  return html`<ul class="points${hold ? " hold-line" : ""}">
    ${rows}
  </ul>`;
}
