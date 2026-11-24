// CLI of the job `evidence-link` (.github/workflows/gate.yml), which runs it from the default
// branch's tip, never from the PR:
//   node tools/ci/evidence-comment.mjs body
//   node tools/ci/evidence-comment.mjs find < comments.json
// `body` prints the PR comment that links the evidence page `gate-exec` uploaded. Its inputs:
// PAGE_URL (the upload's `artifact-url`, empty when nothing was uploaded), GITHUB_REPOSITORY,
// GITHUB_RUN_ID and the head SHA from the event payload at GITHUB_EVENT_PATH. PAGE_URL comes out
// of a job that ran PR code, so it is refused unless it is exactly an artifact of this run in this
// repository; the comment is built from the run id, the artifact id and the head SHA only, never
// from text the PR produced. `find` reads the PR's comments as `gh api --paginate --slurp` prints
// them (a JSON array of pages) and prints the id of the first comment that starts with MARKER and
// is authored by github-actions[bot], or nothing. Exit 1 with one line on any refusal.
import { readFileSync } from "node:fs";

export const MARKER = "<!-- trellis:evidence-page -->";
export const BOT = "github-actions[bot]";
/** `retention-days` of the upload step in gate.yml. */
export const RETENTION_DAYS = 30;

const USAGE = "usage: node tools/ci/evidence-comment.mjs body|find";
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DIGITS = /^[0-9]+$/;
const SHA = /^[0-9a-f]{40}$/;

/** The artifact id in `url` when it names an artifact of run `runId` in `repo`; throws otherwise. */
export function artifactId(url, repo, runId) {
  if (!REPO.test(repo))
    throw new Error(`GITHUB_REPOSITORY is not <owner>/<repo>: ${JSON.stringify(repo)}`);
  if (!DIGITS.test(runId))
    throw new Error(`GITHUB_RUN_ID is not a number: ${JSON.stringify(runId)}`);
  const prefix = `https://github.com/${repo}/actions/runs/${runId}/artifacts/`;
  const id = url.startsWith(prefix) ? url.slice(prefix.length) : "";
  if (!DIGITS.test(id)) {
    throw new Error(
      `the page URL is not an artifact of run ${runId} (${prefix}<id>): ${JSON.stringify(url)}`,
    );
  }
  return id;
}

/** The comment for `headSha`: a link to the artifact when `pageUrl` is set, else that there is none. */
export function commentBody({ pageUrl, repo, runId, headSha }) {
  if (!SHA.test(headSha))
    throw new Error(`the head SHA is not 40 hex digits: ${JSON.stringify(headSha)}`);
  const short = headSha.slice(0, 7);
  if (pageUrl === "") {
    return [
      MARKER,
      "### Evidence page",
      "",
      `\`gate-exec\` uploaded no evidence page for \`${short}\`: this head registered no media, or the job stopped before the upload.`,
      "",
    ].join("\n");
  }
  const id = artifactId(pageUrl, repo, runId);
  const url = `https://github.com/${repo}/actions/runs/${runId}/artifacts/${id}`;
  return [
    MARKER,
    "### Evidence page",
    "",
    `[Open the evidence page](${url}) of \`${short}\`: the videos, chapters and screenshots of this head's proofs, uploaded by \`gate-exec\` as an Actions artifact and kept ${String(RETENTION_DAYS)} days.`,
    "",
  ].join("\n");
}

/** Whether `comment` is the evidence comment: authored by github-actions[bot], starting with MARKER. */
function isEvidenceComment(comment) {
  return (
    comment?.user?.login === BOT &&
    comment.user.type === "Bot" &&
    typeof comment.body === "string" &&
    comment.body.startsWith(MARKER) &&
    Number.isSafeInteger(comment.id)
  );
}

/** The id of the first evidence comment in `pages` (`gh api --paginate --slurp`), or null. */
export function evidenceCommentId(pages) {
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    throw new Error("the comments are not a JSON array of pages (gh api --paginate --slurp)");
  }
  const found = pages.flat().find(isEvidenceComment);
  return found === undefined ? null : found.id;
}

/** The head SHA of the pull request in the event payload at `path`. */
function eventHeadSha(path) {
  if (!path) throw new Error("GITHUB_EVENT_PATH is not set");
  const sha = JSON.parse(readFileSync(path, "utf8"))?.pull_request?.head?.sha;
  return typeof sha === "string" ? sha : "";
}

/** The output of `mode` for the process environment and stdin. */
function main(mode, env) {
  if (mode === "body") {
    return commentBody({
      pageUrl: env.PAGE_URL ?? "",
      repo: env.GITHUB_REPOSITORY ?? "",
      runId: env.GITHUB_RUN_ID ?? "",
      headSha: eventHeadSha(env.GITHUB_EVENT_PATH),
    });
  }
  const id = evidenceCommentId(JSON.parse(readFileSync(0, "utf8")));
  return id === null ? "" : `${String(id)}\n`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !["body", "find"].includes(args[0])) {
    console.error(USAGE);
    process.exitCode = 1;
  } else {
    try {
      process.stdout.write(main(args[0], process.env));
    } catch (error) {
      console.error(`evidence comment: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
