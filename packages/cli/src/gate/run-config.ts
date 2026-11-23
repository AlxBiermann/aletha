import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GateConfigError, parseGateConfig } from "@trellis/core";
import type { GateConfig } from "@trellis/core";

/**
 * The gate ran nothing: no config, an invalid one, an `--only` list naming no known check, an
 * unknown `--phase` or one that selects no check, a bad `--budget`, a `--root` that is not a
 * directory, a `--changed` run whose changed files cannot be listed, or a built-in check without a
 * known CLI entry script.
 */
export class GateRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GateRefusal";
  }
}

function invalidConfig(configPath: string, problems: readonly string[]): GateRefusal {
  return new GateRefusal(
    [`gate config invalid: ${configPath}`, ...problems.map((problem) => `  ${problem}`)].join("\n"),
  );
}

/**
 * Reads and validates the gate config at `configPath`, resolved against `judge`: the caller's
 * working directory, never the tree a `--root` run judges. The one reader of the config, for
 * `gate run` and `hook stop` alike. Refuses (`GateRefusal`) a missing, unreadable, non-JSON or
 * invalid file.
 */
export function readGateConfig(configPath: string, judge: string): GateConfig {
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(resolve(judge, configPath), "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new GateRefusal(`gate: no config at ${configPath}; create it or pass --config`);
    }
    throw invalidConfig(configPath, [error instanceof Error ? error.message : String(error)]);
  }
  try {
    return parseGateConfig(input);
  } catch (error) {
    if (!(error instanceof GateConfigError)) throw error;
    throw invalidConfig(configPath, error.issues);
  }
}
