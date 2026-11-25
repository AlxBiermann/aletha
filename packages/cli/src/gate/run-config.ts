import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GateConfigError, parseGateConfig } from "@aletha/core";
import type { GateConfig } from "@aletha/core";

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

/** A gate config as read: the parsed config and the sha256, in hex, of the bytes it was parsed from. */
export interface GateConfigFile {
  readonly config: GateConfig;
  readonly sha256: string;
}

/**
 * Reads and validates the gate config at `configPath`, resolved against `judge`: the caller's
 * working directory, never the tree a `--root` run judges. The one reader of the config, for
 * `gate run` and `hook stop` alike. Refuses (`GateRefusal`) a missing, unreadable, non-JSON or
 * invalid file. The digest is of the bytes this call parsed, so it names the config a run was
 * judged with also when the file changes afterwards.
 */
export function readGateConfigFile(configPath: string, judge: string): GateConfigFile {
  let input: unknown;
  let sha256: string;
  try {
    const bytes = readFileSync(resolve(judge, configPath));
    sha256 = createHash("sha256").update(bytes).digest("hex");
    input = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new GateRefusal(`gate: no config at ${configPath}; create it or pass --config`);
    }
    throw invalidConfig(configPath, [error instanceof Error ? error.message : String(error)]);
  }
  try {
    return { config: parseGateConfig(input), sha256 };
  } catch (error) {
    if (!(error instanceof GateConfigError)) throw error;
    throw invalidConfig(configPath, error.issues);
  }
}

/** The parsed config of `readGateConfigFile`, for a caller that needs no digest (`hook stop`). */
export function readGateConfig(configPath: string, judge: string): GateConfig {
  return readGateConfigFile(configPath, judge).config;
}
