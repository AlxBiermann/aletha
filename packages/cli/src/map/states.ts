import { readFileSync } from "node:fs";
import { readFeatureMapStates, stateMapMermaid } from "@aletha/core";

function refuse(...lines: string[]): number {
  for (const line of lines) console.error(line);
  return 1;
}

/**
 * `aletha map states <map.md> [--mermaid]`: checks the state machine of the feature map `file` and
 * prints its counts or its Mermaid diagram. A map without a machine is refused here, unlike in
 * `map lint`. Reads that one file; returns the exit code.
 */
export function mapStates(file: string, mermaid: boolean): number {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return refuse(
      `map states: cannot read ${file}`,
      `  ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const { present, model, findings } = readFeatureMapStates(text);
  if (!present) {
    return refuse(
      `map states: no state machine in ${file}`,
      "fix: add one ```aletha-states JSON block under `## Sub-features`",
    );
  }
  if (findings.length > 0 || model === null) {
    return refuse(
      ...findings.map(({ line, message }) => `${file}:${String(line)} ${message}`),
      `map states: ${String(findings.length)} finding(s) in ${file}`,
    );
  }
  const { states, transitions, rules } = model;
  console.log(
    mermaid
      ? stateMapMermaid(model)
      : `map states ok: ${file}: ${String(states.length)} state(s), ${String(transitions.length)} transition(s), ${String(rules.length)} rule(s)`,
  );
  return 0;
}
