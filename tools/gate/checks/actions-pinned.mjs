// Every `uses:` in a workflow or action definition names an immutable commit: a tag or branch can
// be moved to other code after review, a commit SHA cannot. The tag stays readable in a trailing
// comment (`uses: actions/checkout@<40-hex sha> # v7.0.1`), which update tools and reviewers read.
// The check reads lines, not YAML, so it fails closed: a `uses` key it cannot read as one block
// `uses: <ref>` line (flow mapping, quoted key, space before the colon) is a finding too.
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { committablePaths } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const ACTION_FILES = new Set(["action.yml", "action.yaml"]);
const USES_BLOCK = /^\s*(?:-\s+)?uses:\s*(.*)$/;
const USES_ANY = /(?:^|[\s{,-])["']?uses["']?\s*:/;
const PINNED = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^@\s]+)?@[0-9a-f]{40}$/;
const DOCKER_DIGEST = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;
const FIX = "pin <owner>/<repo>@<40-hex commit sha> # <tag>";

/** Splits a `uses:` value into the reference (quotes removed) and its trailing comment. */
function splitValue(value) {
  const quoted = /^(["'])(.*?)\1\s*(.*)$/.exec(value);
  const [ref, rest] = quoted ? [quoted[2], quoted[3]] : /^(\S*)\s*(.*)$/.exec(value).slice(1);
  const comment = /^#\s*(\S.*)?$/.exec(rest.trim());
  return { ref, comment: comment?.[1]?.trim() ?? null, extra: comment ? "" : rest.trim() };
}

/** Problems of one `uses:` value, or null when it is pinned. Pure. */
export function usesProblem(value) {
  const { ref, comment, extra } = splitValue(value.trim());
  if (ref.startsWith("./")) return null;
  if (DOCKER_DIGEST.test(ref)) return null;
  if (extra !== "") return `${ref} is followed by "${extra}", not a comment; ${FIX}`;
  if (!PINNED.test(ref)) return `${ref} is not pinned to a commit SHA; ${FIX}`;
  if (comment === null) return `${ref} has no trailing "# <tag>" comment; ${FIX}`;
  return null;
}

/** Problems in one workflow or action file's text, as `<path>:<line>: <problem>`. Pure. */
export function workflowProblems(path, text) {
  const problems = [];
  // YAML ends a line at CRLF, LF or a lone CR.
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trimStart().startsWith("#")) continue;
    const block = USES_BLOCK.exec(line);
    const problem = block
      ? usesProblem(block[1])
      : USES_ANY.test(line)
        ? `a "uses" key this check cannot read; write it as one block line: uses: <ref> # <tag>`
        : null;
    if (problem) problems.push(`${path}:${i + 1}: ${problem}`);
  }
  return problems;
}

/** Workflow files and action definitions (`action.yml`/`action.yaml`) git would commit. */
export function pinnedFiles(paths) {
  return paths.filter((path) => WORKFLOW.test(path) || ACTION_FILES.has(posix.basename(path)));
}

export function check(root = ROOT) {
  const files = pinnedFiles(committablePaths(root)).filter((path) => existsSync(join(root, path)));
  if (files.length === 0) return { status: "skip", reason: "no workflow or action.yml files" };
  const problems = files.flatMap((path) =>
    workflowProblems(path, readFileSync(join(root, path), "utf8")),
  );
  return problems.length === 0
    ? { status: "pass", output: `${files.length} workflow and action files ok` }
    : { status: "fail", output: problems.join("\n") };
}
