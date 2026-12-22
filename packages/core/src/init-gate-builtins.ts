import { CORRECTIONS_PATH } from "./correction.ts";
import type { GateGroup } from "./gate-group.ts";

/** One row of the planned gate config, in the form `.aletha/gate.json` holds it. */
export interface InitialGateCheck {
  readonly id: string;
  readonly run?: string;
  readonly edit?: string;
  readonly use?: string;
  readonly fix?: string;
  readonly phase?: "static";
  /** The published check run a static row belongs to; `parseGateConfig` refuses it on an `exec` row. */
  readonly group?: GateGroup;
}

const NO_VERIFY_SKILL =
  "a repository without a verify-<app> skill has no feature map yet: run the `create-verification-skill` skill in your harness";

/** The row that keeps the enforcement table of an `AGENTS.md` that has the block. */
export function ruleTableRow(cli: string): InitialGateCheck {
  return {
    id: "rule-table",
    use: "aletha/rule-table",
    group: "guardrails",
    fix: `run \`${cli} correct table --write\` and commit AGENTS.md and ${CORRECTIONS_PATH}; a rule it marks **none** needs a check that enforces it, or has to go`,
  };
}

/**
 * The built-in rows, each with a `fix` an adopting repository can follow where the default cannot;
 * `ruleTable`: the repository's `AGENTS.md` holds the enforcement table.
 */
export function builtinChecks(cli: string, ruleTable: boolean): InitialGateCheck[] {
  return [
    { id: "skills", use: "aletha/skills", group: "guardrails" },
    {
      id: "corrections",
      use: "aletha/corrections",
      group: "guardrails",
      fix: `${CORRECTIONS_PATH} is missing: create it empty; a line that is refused: each line is one JSON object, written with \`${cli} correct add --class <class> --source <url> --note <sentence>\`, not by hand`,
    },
    ...(ruleTable ? [ruleTableRow(cli)] : []),
    {
      id: "feature-map",
      use: "aletha/map-lint",
      group: "feature-map",
      fix: `${NO_VERIFY_SKILL}; otherwise repair what each finding names in the map file: frontmatter (covers, last_verified, status), the four H2 sections in order, no placeholders`,
    },
    {
      id: "map-drift",
      use: "aletha/map-drift",
      group: "feature-map",
      fix: `${NO_VERIFY_SKILL}; otherwise update each named map file, drive its feature again with \`${cli} verify drive <feature> --record\`, and commit the map with the change`,
    },
    {
      id: "evidence",
      use: "aletha/evidence",
      group: "evidence",
      fix: `capture each proof on the final code with \`${cli} evidence run <P-id> "<claim>" -- <command>\`, or run the recorded ones again with \`${cli} evidence rerun\`, and commit .aletha/evidence/ with the change`,
    },
  ];
}
