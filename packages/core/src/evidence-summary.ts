import { runFailure } from "./evidence.ts";
import type { ControlStripper, EvidenceRun } from "./evidence.ts";

/** Transcript lines per run that the summary shows. */
const SUMMARY_LINES = 60;

function lines(text: string): string[] {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
}

function cell(text: string): string {
  return text.replace(/\r?\n/g, " ").replaceAll("|", "\\|");
}

function codeSpan(text: string): string {
  const t = cell(text);
  return t.includes("`") ? `\`\` ${t} \`\`` : `\`${t}\``;
}

/** A code fence longer than any backtick run inside `text`. */
function fence(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** Summary result cell: mark, exit code, and the output regex when the run asserts one. */
function resultText(run: EvidenceRun, transcript: string | null, strip: ControlStripper): string {
  const failure = transcript === null ? "transcript missing" : runFailure(run, transcript, strip);
  const mark = failure === null ? "✔" : "✖";
  const exit =
    run.exitCode === run.expectExit
      ? `exit ${String(run.exitCode)}`
      : `exit ${String(run.exitCode)}, expected ${String(run.expectExit)}`;
  if (run.expectOutput === undefined) return `${mark} ${exit}`;
  const verb = failure !== null && run.exitCode === run.expectExit ? "does not match" : "matches";
  return `${mark} ${exit}, output ${verb} ${codeSpan(`/${run.expectOutput}/`)}`;
}

/**
 * Markdown for a PR body, as `tools/evidence.mjs summary` prints it: one table row per run, then
 * the first `SUMMARY_LINES` transcript lines per run. `transcriptOf(run)` returns the transcript
 * text, or null when the file is missing.
 */
export function renderEvidenceSummary(
  runs: readonly EvidenceRun[],
  transcriptOf: (run: EvidenceRun) => string | null,
  strip: ControlStripper,
): string {
  const transcripts = runs.map((r) => transcriptOf(r));
  const out = ["| id | claim | command | result |", "| --- | --- | --- | --- |"];
  runs.forEach((r, i) => {
    const result = resultText(r, transcripts[i] ?? null, strip);
    out.push(`| ${cell(r.id)} | ${cell(r.claim)} | ${codeSpan(r.command)} | ${result} |`);
  });
  runs.forEach((r, i) => {
    const text = transcripts[i] ?? null;
    const all = text === null ? ["(transcript missing)"] : lines(text);
    const shown = all.length === 0 ? ["(no output)"] : all.slice(0, SUMMARY_LINES);
    const body = shown.join("\n");
    const f = fence(body);
    out.push(
      "",
      `<details><summary><code>${r.id}</code> transcript</summary>`,
      "",
      `${f}text`,
      body,
      f,
    );
    if (all.length > SUMMARY_LINES) {
      out.push("", `… ${String(all.length - SUMMARY_LINES)} more lines in \`${r.transcript}\``);
    }
    out.push("", "</details>");
  });
  return `${out.join("\n")}\n`;
}
