// The pull-request comment that links a ticket's evidence page (V-5; `aletha evidence comment`,
// docs/architecture/gate-workflow.md). The URL comes from a job that ran the pull request's code,
// so the comment is built from ids alone: the repository, the run, the artifact and the head
// commit, each checked here. No text the pull request produced reaches it. Pure.

/** The comment's first line, by which the next run finds it. */
const MARKER = "<!-- aletha:evidence-page -->";
/** The author of a comment made with a workflow's token; nobody else's comment is ever edited. */
const BOT = "github-actions[bot]";
/** How long the workflow keeps the page: `retention-days` of its upload. */
export const EVIDENCE_PAGE_DAYS = 30;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DIGITS = /^[0-9]+$/;
const SHA = /^[0-9a-f]{40}$/;
/** An https origin: GitHub's, or a GitHub Enterprise Server's (`GITHUB_SERVER_URL`). */
const SERVER = /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?$/;

/** What the comment is built from. */
export interface EvidenceCommentInput {
  /** The upload's `artifact-url`; empty when nothing was uploaded. Untrusted. */
  readonly pageUrl: string;
  /** The web address of GitHub, without a path. */
  readonly server: string;
  /** `<owner>/<name>`. */
  readonly repo: string;
  readonly runId: string;
  readonly headSha: string;
}

/** An input the comment cannot be built from. */
export class EvidenceCommentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvidenceCommentError";
  }
}

function required(value: string, form: RegExp, what: string): void {
  if (!form.test(value)) throw new EvidenceCommentError(`${what}, got ${JSON.stringify(value)}`);
}

/** The URL of the artifact `pageUrl` names, when it is one of this run in this repository. */
function artifactUrl({ pageUrl, server, repo, runId }: EvidenceCommentInput): string {
  const prefix = `${server}/${repo}/actions/runs/${runId}/artifacts/`;
  const id = pageUrl.startsWith(prefix) ? pageUrl.slice(prefix.length) : "";
  required(id === "" ? pageUrl : id, DIGITS, `the page URL must be ${prefix}<id>`);
  return `${prefix}${id}`;
}

/**
 * The comment for the head commit: a link to the page, or with an empty `pageUrl` that there is
 * none. Throws an `EvidenceCommentError` for an input of another form, and for any URL that is not
 * exactly an artifact of this run in this repository.
 */
export function evidenceCommentBody(input: EvidenceCommentInput): string {
  required(input.server, SERVER, "the server must be an https origin");
  required(input.repo, REPO, "the repository must be <owner>/<name>");
  required(input.runId, DIGITS, "the run id must be a number");
  required(input.headSha, SHA, "the head commit must be 40 hex digits");
  const head = `\`${input.headSha.slice(0, 7)}\``;
  const text =
    input.pageUrl === ""
      ? `No evidence page for ${head}: its proofs registered no media, or did not pass.`
      : `[Open the evidence page](${artifactUrl(input)}) of ${head}: the videos, chapters and screenshots of this head's proofs, kept ${String(EVIDENCE_PAGE_DAYS)} days.`;
  return [MARKER, "### Evidence page", "", text, ""].join("\n");
}

function objectOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/**
 * The id of the first evidence comment in `comments` (a page of `GET …/issues/<n>/comments`), or
 * null: written by the workflow's own bot and starting with the marker. A person's comment that
 * quotes the marker is not it.
 */
export function evidenceCommentId(comments: readonly unknown[]): number | null {
  for (const comment of comments) {
    const { id, body, user } = objectOf(comment);
    const { login, type } = objectOf(user);
    const ours = login === BOT && type === "Bot";
    if (!ours || typeof body !== "string" || !body.startsWith(MARKER)) continue;
    if (typeof id === "number" && Number.isSafeInteger(id)) return id;
  }
  return null;
}
