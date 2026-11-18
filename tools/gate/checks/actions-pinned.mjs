// Every `uses:` in a workflow names an immutable commit: a tag or branch can be moved to other
// code after review, a commit SHA cannot. The tag stays readable in a trailing comment
// (`uses: actions/checkout@<40-hex sha> # v7.0.1`), which is what update tools and reviewers read.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../lib/sh.mjs";

const WORKFLOWS_DIR = ".github/workflows";
const USES = /^\s*(?:-\s+)?uses:\s*(.*)$/;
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

/** Problems in one workflow file's text, as `<path>:<line>: <problem>`. Pure. */
export function workflowProblems(path, text) {
  const problems = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const match = USES.exec(lines[i].replace(/\r$/, ""));
    if (!match) continue;
    const problem = usesProblem(match[1]);
    if (problem) problems.push(`${path}:${i + 1}: ${problem}`);
  }
  return problems;
}

export function check(root = ROOT) {
  const dir = join(root, WORKFLOWS_DIR);
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => /\.ya?ml$/.test(name))
        .sort()
    : [];
  if (files.length === 0) return { status: "skip", reason: `no ${WORKFLOWS_DIR}/*.yml` };
  const problems = files.flatMap((name) => {
    const path = `${WORKFLOWS_DIR}/${name}`;
    return workflowProblems(path, readFileSync(join(root, path), "utf8"));
  });
  return problems.length === 0
    ? { status: "pass", output: `${files.length} workflow files ok` }
    : { status: "fail", output: problems.join("\n") };
}
