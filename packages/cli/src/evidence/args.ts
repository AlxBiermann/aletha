import { isProofId, outputPatternError } from "@aletha/core";

/** Wrong command-line arguments; the command prints the message with its usage and exits 1. */
export class UsageError extends Error {}

/** The arguments of `evidence run`. */
interface RunArgs {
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

const FIRST_FLAG = 2; // The proof id and claim always come first.

function exitCode(value: string | undefined): number {
  const code = Number(value);
  if (value === undefined || !/^\d+$/.test(value) || code > 255) {
    throw new UsageError("--expect-exit needs an exit code 0-255");
  }
  return code;
}

/** Each flag takes one value, never the `--` that starts the command. */
function parseRunFlags(argv: readonly string[], sep: number) {
  let expectExit = 0;
  let expectOutput: string | undefined;
  for (let i = FIRST_FLAG; i < sep; i += 2) {
    const flag = argv[i] ?? "";
    const value = i + 1 < sep ? argv[i + 1] : undefined;
    if (flag === "--expect-exit") {
      expectExit = exitCode(value);
    } else if (flag === "--expect-output") {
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
  return { expectExit, expectOutput };
}

/**
 * Parses `<P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>` as
 * `tools/evidence.mjs run` does: the argument after the id is always the claim, flags sit between
 * the claim and `--`, and everything after `--` is the command.
 */
export function parseRunArgs(argv: readonly string[]): RunArgs {
  const [id, claim] = argv;
  if (id === undefined || claim === undefined || claim === "--") {
    throw new UsageError('expected <P-id> and "<claim>" before `--`');
  }
  if (!isProofId(id)) throw new UsageError(`proof id must look like P1, got "${id}"`);
  const trimmed = claim.trim();
  if (!trimmed) throw new UsageError("claim must not be empty");
  const sep = argv.indexOf("--", FIRST_FLAG);
  if (sep === -1) throw new UsageError("missing `--` before the command");
  const { expectExit, expectOutput } = parseRunFlags(argv, sep);
  const command = shellJoin(argv.slice(sep + 1)).trim();
  if (!command) throw new UsageError("command after `--` must not be empty");
  return { id, claim: trimmed, command, expectExit, expectOutput };
}
