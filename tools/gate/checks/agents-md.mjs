// Check `agents-md`: every row of the rule table in `AGENTS.md` names a real enforcer, and the
// file stays under its line limit. `node tools/gate/checks/agents-md.mjs --root <dir>` is the
// `agents-md` row of `.aletha/gate.json` (#395, before Stage 0's `run.mjs --row agents-md`):
// `check(<dir>)` with the gate config of the checkout this script runs from as the judge's,
// through `tool.mjs` (findings and exit 1, nothing and exit 0, a usage error exit 2).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { ROOT } from "../../lib/sh.mjs";
import { HARNESS_FILES, hookErrors } from "./agents-md-hooks.mjs";
import { checkRow, main } from "./tool.mjs";

const AGENTS_FILE = "AGENTS.md";
const RULES_HEADING = "## Rules and what enforces them";
const MAX_LINES = 120;
const WORKFLOWS_DIR = ".github/workflows";
const HOOKS_DIR = "tools/hooks";
// The gate config whose row ids `gate:<id>` tokens name: the judge's and the judged tree's, both
// read as data (see `configIds`).
export const GATE_CONFIG = ".aletha/gate.json";

function contentLines(content) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

/** Job ids (`  <job>:` lines inside the top-level `jobs:` block) of one workflow file. */
export function workflowJobIds(yaml) {
  const jobs = [];
  let inJobs = false;
  for (const line of yaml.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\S/.test(line) && !line.startsWith("#")) {
      inJobs = /^jobs:\s*(#.*)?$/.test(line);
      continue;
    }
    const match = inJobs ? /^ {2}([A-Za-z0-9_-]+):/.exec(line) : null;
    if (match) jobs.push(match[1]);
  }
  return jobs;
}

function ruleTableStart(lines, heading) {
  for (let i = heading + 1; i < lines.length; i++) {
    if (lines[i].trim().startsWith("|")) return i;
    if (/^#{1,2} /.test(lines[i])) break;
  }
  return -1;
}

/**
 * Lints AGENTS.md. Inputs are plain data so the check needs no repo state:
 * - `checkIds`: the gate row ids a `gate:<id>` token may name
 * - `workflowJobs`: job ids from `.github/workflows/*.yml`
 * - `hooks`: `{ files, contents }`: names of the existing `tools/hooks/<name>.mjs`, and each
 *   harness file (`HARNESS_FILES`) → its content, or null when missing (see `hookErrors`)
 * - `pathExists(path)`: whether a repo-relative path exists
 */
export function lintAgentsMd({ content, checkIds, workflowJobs, hooks, pathExists }) {
  const lines = contentLines(content);
  const errors = [];
  if (lines.length > MAX_LINES) {
    errors.push(
      `${AGENTS_FILE}: ${lines.length} lines, at most ${MAX_LINES} allowed; move detail into skills`,
    );
  }

  const heading = lines.findIndex((line) => line.trim() === RULES_HEADING);
  if (heading === -1) {
    errors.push(`${AGENTS_FILE}: missing heading "${RULES_HEADING}" with the rule table`);
    return errors;
  }
  const start = ruleTableStart(lines, heading);
  if (start === -1) {
    errors.push(`${AGENTS_FILE}:${heading + 1}: no table under "${RULES_HEADING}"`);
    return errors;
  }
  let end = start;
  while (end < lines.length && lines[end].trim().startsWith("|")) end++;
  const separator = lines[start + 1];
  if (separator === undefined || !/^\|?[\s:|-]+\|?$/.test(separator.trim())) {
    errors.push(`${AGENTS_FILE}:${start + 2}: rule table needs a header separator row`);
    return errors;
  }
  if (end - start < 3) {
    errors.push(`${AGENTS_FILE}:${start + 1}: rule table has no rows`);
  }

  const context = { checkIds, workflowJobs, hooks, pathExists };
  for (let i = start + 2; i < end; i++) {
    lintRule(lines[i], `${AGENTS_FILE}:${i + 1}`, context, errors);
  }
  return errors;
}

function lintRule(line, where, context, errors) {
  const [rule, enforcers = ""] = splitRow(line);
  let hasToken = false;
  for (const [, token] of enforcers.matchAll(/`([^`]+)`/g)) {
    hasToken = true;
    for (const error of tokenErrors(token, context)) errors.push(`${where}: ${error}`);
  }
  if (!hasToken) {
    errors.push(`${where}: column 2 needs at least one \`enforcer\` token (rule "${rule}")`);
  }
}

function tokenErrors(token, context) {
  if (token.startsWith("hook:")) return hookErrors(token.slice(5), context.hooks);
  const error = tokenError(token, context);
  return error === null ? [] : [error];
}

function tokenError(token, { checkIds, workflowJobs, pathExists }) {
  if (token.startsWith("gate:")) {
    const id = token.slice(5);
    return checkIds.includes(id)
      ? null
      : `unknown gate check "${token}"; known: ${checkIds.map((c) => `gate:${c}`).join(", ")}`;
  }
  if (token.startsWith("ci:")) {
    const job = token.slice(3);
    return workflowJobs.includes(job)
      ? null
      : `unknown CI job "${token}"; no \`  ${job}:\` job in ${WORKFLOWS_DIR}/*.yml`;
  }
  return pathExists(token)
    ? null
    : `enforcer \`${token}\` is neither gate:<id>, ci:<job>, hook:<name>, nor an existing repo path`;
}

/**
 * Row ids of a gate config's `text`, read as data: `{ ids }`, or `{ error }` naming `file` when
 * the text is no JSON object with a non-empty `checks` list whose entries each carry a non-empty
 * string `id`. Nothing else of the config is judged here (the gate that reads it refuses a bad
 * one).
 * Pure.
 */
export function configIds(text, file) {
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    return { error: `${file}: not JSON (${error.message})` };
  }
  const checks = config?.checks;
  if (!Array.isArray(checks)) return { error: `${file}: no "checks" list` };
  if (checks.length === 0) return { error: `${file}: "checks" lists no row` };
  const bad = checks.findIndex((row) => typeof row?.id !== "string" || row.id === "");
  if (bad !== -1) return { error: `${file}: checks[${bad}] has no "id"` };
  return { ids: checks.map((row) => row.id) };
}

/** `configIds` of the gate config in `dir`, named `label` in an error; an unreadable one too. */
function readConfigIds(dir, label) {
  let text;
  try {
    text = readFileSync(join(dir, GATE_CONFIG), "utf8");
  } catch (error) {
    return { error: `${label}: cannot read it (${error.code ?? error.message})` };
  }
  return configIds(text, label);
}

/**
 * The `gate:<id>` vocabulary: the row ids of the judge's gate config and of the judged tree's,
 * `{ ids, errors }`; an error per config that is missing, unreadable or without row ids.
 */
function gateIds(root, judge) {
  const judged = readConfigIds(root, GATE_CONFIG);
  const own =
    resolve(judge) === resolve(root)
      ? judged
      : readConfigIds(judge, `the judge's ${GATE_CONFIG} (${join(judge, GATE_CONFIG)})`);
  const results = own === judged ? [judged] : [own, judged];
  return {
    ids: [...new Set(results.flatMap((result) => result.ids ?? []))],
    errors: results.flatMap((result) => (result.error === undefined ? [] : [result.error])),
  };
}

function listFiles(dir, suffix) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => entry.name);
}

/**
 * Lints `AGENTS.md` of the tree at `root`. `gate:<id>` tokens resolve against the row ids of the
 * judge's `.aletha/gate.json` (`judge`, the checkout this script runs from) and of the judged
 * tree's, so a PR that adds a row can add its rule row in the same PR while the default branch's
 * gate judges it. A config that is missing, unreadable or has no row ids is red, naming the file.
 */
export function check(root = ROOT, judge = ROOT) {
  const agentsFile = join(root, AGENTS_FILE);
  if (!existsSync(agentsFile)) return { status: "fail", output: `${AGENTS_FILE} is missing` };
  const workflowJobs = listFiles(join(root, WORKFLOWS_DIR), ".yml").flatMap((name) =>
    workflowJobIds(readFileSync(join(root, WORKFLOWS_DIR, name), "utf8")),
  );
  const hooks = {
    files: listFiles(join(root, HOOKS_DIR), ".mjs").map((name) => name.slice(0, -4)),
    contents: Object.fromEntries(
      HARNESS_FILES.map((file) => {
        const path = join(root, file);
        return [file, existsSync(path) ? readFileSync(path, "utf8") : null];
      }),
    ),
  };
  const pathExists = (path) => {
    const absolute = resolve(root, path);
    return (absolute === root || absolute.startsWith(root + sep)) && existsSync(absolute);
  };
  const vocabulary = gateIds(root, judge);
  if (vocabulary.errors.length > 0) {
    return { status: "fail", output: vocabulary.errors.join("\n") };
  }
  const errors = lintAgentsMd({
    content: readFileSync(agentsFile, "utf8"),
    checkIds: vocabulary.ids,
    workflowJobs,
    hooks,
    pathExists,
  });
  return errors.length === 0
    ? { status: "pass", output: `${AGENTS_FILE} ok` }
    : { status: "fail", output: errors.join("\n") };
}

if (import.meta.main) main("agents-md.mjs", checkRow(check));
