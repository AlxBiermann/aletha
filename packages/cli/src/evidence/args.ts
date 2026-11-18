import { isProofId, outputPatternError } from "@trellis/core";

/** Wrong command-line arguments; the command prints the message with its usage and exits 1. */
export class UsageError extends Error {}

/** The arguments of `evidence run`. */
export interface RunArgs {
  id: string;
  claim: string;
  command: string;
  expectExit: number;
  expectOutput: string | undefined;
}

/** One argument is a shell script as written; several are quoted where needed and joined. */
function shellJoin(args: readonly string[]): string {
  if (args.length === 1) return args[0] ?? "";
  return args
    .map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}

/**
 * Parses `<P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>` as
 * `tools/evidence.mjs run` does: the argument after the id is always the claim, flags sit between
 * the claim and `--`, and everything after `--` is the command.
 */
export function parseRunArgs(argv: readonly string[]): RunArgs {
  const [id, claim, ...rest] = argv;
  if (id === undefined || claim === undefined || claim === "--") {
    throw new UsageError('expected <P-id> and "<claim>" before `--`');
  }
  if (!isProofId(id)) throw new UsageError(`proof id must look like P1, got "${id}"`);
  if (!claim.trim()) throw new UsageError("claim must not be empty");
  const sep = rest.indexOf("--");
  if (sep === -1) throw new UsageError("missing `--` before the command");
  const flags = rest.slice(0, sep);
  const command = shellJoin(rest.slice(sep + 1)).trim();
  let expectExit = 0;
  let expectOutput: string | undefined;
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i] ?? "";
    if (flag === "--expect-exit") {
      const value = flags[++i];
      if (value === undefined || !/^\d+$/.test(value) || Number(value) > 255) {
        throw new UsageError("--expect-exit needs an exit code 0-255");
      }
      expectExit = Number(value);
    } else if (flag === "--expect-output") {
      const value = flags[++i];
      const error = value === undefined ? "missing" : outputPatternError(value);
      if (error !== null) {
        throw new UsageError(`--expect-output needs a regular expression: ${error}`);
      }
      expectOutput = value;
    } else if (flag.startsWith("--")) {
      throw new UsageError(`unknown flag ${flag}`);
    } else {
      throw new UsageError(`unexpected argument "${flag}"; the command goes after \`--\``);
    }
  }
  if (!command) throw new UsageError("command after `--` must not be empty");
  return { id, claim: claim.trim(), command, expectExit, expectOutput };
}
