import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../lib/sh.mjs";

export const CORRECTIONS_FILE = ".trellis/corrections.jsonl";
const CLASS_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Lints the content of `.trellis/corrections.jsonl`; an empty file is valid. A non-blank line equal
 * to an earlier one is a duplicate (a union merge of two branches that added the same line); the
 * product parser `packages/core/src/correction.ts` applies the same rule with the same message.
 */
export function lintCorrections(content) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const errors = [];
  const firstLine = new Map();
  lines.forEach((line, i) => {
    const where = `${CORRECTIONS_FILE}:${i + 1}`;
    if (line.trim() === "") {
      errors.push(`${where}: empty line; one JSON object per line`);
      return;
    }
    const first = firstLine.get(line);
    if (first !== undefined) {
      errors.push(`${where}: duplicate of line ${first}; delete one of them`);
      return;
    }
    firstLine.set(line, i + 1);
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (error) {
      errors.push(`${where}: invalid JSON (${error.message})`);
      return;
    }
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(`${where}: must be a JSON object`);
      return;
    }
    if (!isIsoDate(entry.date)) errors.push(`${where}: "date" must be a YYYY-MM-DD date`);
    if (typeof entry.class !== "string" || !CLASS_PATTERN.test(entry.class)) {
      errors.push(`${where}: "class" must be kebab-case (a-z, 0-9, -)`);
    }
    if (!isNonEmptyString(entry.source)) {
      errors.push(`${where}: "source" must be a non-empty PR, issue, or commit URL`);
    }
    if (!isNonEmptyString(entry.note)) errors.push(`${where}: "note" must be a non-empty string`);
    if (!Object.hasOwn(entry, "rule") || (entry.rule !== null && typeof entry.rule !== "string")) {
      errors.push(`${where}: "rule" must be null or the enforcer (for example "gate:lint")`);
    }
  });
  return errors;
}

export function check(root = ROOT) {
  const file = join(root, CORRECTIONS_FILE);
  if (!existsSync(file)) {
    return { status: "fail", output: `${CORRECTIONS_FILE} is missing; create it empty` };
  }
  const errors = lintCorrections(readFileSync(file, "utf8"));
  return errors.length === 0
    ? { status: "pass", output: `${CORRECTIONS_FILE} ok` }
    : { status: "fail", output: errors.join("\n") };
}
