import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { ROOT } from "../../lib/sh.mjs";

export const AGENTS_FILE = "AGENTS.md";
export const RULES_HEADING = "## Rules and what enforces them";
export const MAX_LINES = 120;
export const CLAUDE_SETTINGS = ".claude/settings.json";
export const OMP_HOOK = ".omp/hooks/pre/trellis.ts";
const WORKFLOWS_DIR = ".github/workflows";
const HOOKS_DIR = "tools/hooks";
// The judged tree's gate registry: read as text, never imported (see `declaredCheckIds`).
export const GATE_RUNNER = "tools/gate/run.mjs";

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

/**
 * Lints AGENTS.md. Inputs are plain data so the check needs no repo state:
 * - `checkIds`: ids of the gate CHECKS
 * - `workflowJobs`: job ids from `.github/workflows/*.yml`
 * - `hooks`: `{ files: string[] }` names of existing `tools/hooks/<name>.mjs`,
 *   `claudeSettings` and `ompHook` file contents ("" when missing)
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
  let start = heading + 1;
  while (start < lines.length && !lines[start].trim().startsWith("|")) {
    if (/^#{1,2} /.test(lines[start])) break;
    start++;
  }
  if (start >= lines.length || !lines[start].trim().startsWith("|")) {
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

  for (let i = start + 2; i < end; i++) {
    const where = `${AGENTS_FILE}:${i + 1}`;
    const cells = splitRow(lines[i]);
    const tokens = [...(cells[1] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1]);
    if (tokens.length === 0) {
      errors.push(`${where}: column 2 needs at least one \`enforcer\` token (rule "${cells[0]}")`);
      continue;
    }
    for (const token of tokens) {
      const error = tokenError(token, { checkIds, workflowJobs, hooks, pathExists });
      if (error) errors.push(`${where}: ${error}`);
    }
  }
  return errors;
}

function tokenError(token, { checkIds, workflowJobs, hooks, pathExists }) {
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
  if (token.startsWith("hook:")) {
    const name = token.slice(5);
    const problems = [];
    if (!hooks.files.includes(name)) problems.push(`${HOOKS_DIR}/${name}.mjs does not exist`);
    if (!hooks.claudeSettings.includes(`${name}.mjs`)) {
      problems.push(`${CLAUDE_SETTINGS} does not reference ${name}.mjs`);
    }
    if (!hooks.ompHook.includes(`${name}.mjs`)) {
      problems.push(`${OMP_HOOK} does not reference ${name}.mjs`);
    }
    return problems.length === 0 ? null : `hook "${token}": ${problems.join("; ")}`;
  }
  return pathExists(token)
    ? null
    : `enforcer \`${token}\` is neither gate:<id>, ci:<job>, hook:<name>, nor an existing repo path`;
}

function readOrEmpty(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function listFiles(dir, suffix) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => entry.name);
}

/**
 * Check ids a gate runner's source declares: inside the `export const CHECKS = [` … `];` block
 * (the closing `];` at the start of a line), every line that opens an entry with
 * `id: "<kebab-id>"`. The source is only read as text, so a judged tree's runner adds ids to the
 * rule table's vocabulary without its code running. No such block: no ids. Pure.
 */
export function declaredCheckIds(source) {
  const block = /^export const CHECKS = \[\n([\s\S]*?)^\];/m.exec(source.replace(/\r\n/g, "\n"));
  if (!block) return [];
  const ids = [...block[1].matchAll(/^\s*(?:\{\s*)?id: "([a-z0-9]+(?:-[a-z0-9]+)*)"/gm)];
  return [...new Set(ids.map((match) => match[1]))];
}

/**
 * Lints `AGENTS.md` of the tree at `root`. `checkIds` are the ids of the gate that judges; ids the
 * judged tree's own `tools/gate/run.mjs` declares are accepted too, so a PR that adds a check can
 * add its rule row in the same PR while an older gate judges it.
 */
export function check(checkIds, root = ROOT) {
  const agentsFile = join(root, AGENTS_FILE);
  if (!existsSync(agentsFile)) return { status: "fail", output: `${AGENTS_FILE} is missing` };
  const workflowJobs = listFiles(join(root, WORKFLOWS_DIR), ".yml").flatMap((name) =>
    workflowJobIds(readFileSync(join(root, WORKFLOWS_DIR, name), "utf8")),
  );
  const hooks = {
    files: listFiles(join(root, HOOKS_DIR), ".mjs").map((name) => name.slice(0, -4)),
    claudeSettings: readOrEmpty(join(root, CLAUDE_SETTINGS)),
    ompHook: readOrEmpty(join(root, OMP_HOOK)),
  };
  const pathExists = (path) => {
    const absolute = resolve(root, path);
    return (absolute === root || absolute.startsWith(root + sep)) && existsSync(absolute);
  };
  const declared = declaredCheckIds(readOrEmpty(join(root, GATE_RUNNER)));
  const errors = lintAgentsMd({
    content: readFileSync(agentsFile, "utf8"),
    checkIds: [...new Set([...checkIds, ...declared])],
    workflowJobs,
    hooks,
    pathExists,
  });
  return errors.length === 0
    ? { status: "pass", output: `${AGENTS_FILE} ok` }
    : { status: "fail", output: errors.join("\n") };
}
