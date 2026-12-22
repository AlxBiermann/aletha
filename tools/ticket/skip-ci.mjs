// GitHub starts no `push` or `pull_request` workflow for a commit whose message holds one of its
// skip instructions (#1251), wherever they stand. The squash commit of a PR takes the PR's title and
// body (`.github/repo-settings.json`), so a quoted instruction in a summary, a review finding or a
// criterion would switch off the CI of `main`. `aletha task pr` holds the same rule
// (`packages/core/src/task-pr.ts`). Pure; no IO. The list:
// https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs

const BRACKETED =
  /\[(?:skip[ \t]+ci|ci[ \t]+skip|no[ \t]+ci|skip[ \t]+actions|actions[ \t]+skip)\]/gi;
const TRAILER = /\b(skip-checks)[ \t]*:([ \t]*true)\b/gi;

/** `text` with every skip instruction still readable but none: `[skip-ci]`, `skip-checks= true`. */
export function withoutSkips(text) {
  const hyphened = text.replace(BRACKETED, (form) => form.replace(/[ \t]+/, "-"));
  return hyphened.replace(TRAILER, "$1=$2");
}

/**
 * Why `ship` must not push a branch whose HEAD commit has the message `message`: `{ cause, next }`,
 * or null. GitHub reads only the HEAD commit of a PR; the messages before it start nothing and do
 * not reach the squash commit.
 */
export function headSkipProblem(message) {
  const found = message.match(BRACKETED)?.[0] ?? message.match(TRAILER)?.[0];
  if (found === undefined) return null;
  return {
    cause: `the message of the HEAD commit holds "${found}", so GitHub would start no workflow for the PR`,
    next: 'add a commit without it (git commit --allow-empty -m "chore: run the checks"), then ship again',
  };
}
