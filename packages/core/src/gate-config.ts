import { z } from "zod";
import { matchingFiles } from "./policy-paths.ts";

/** Where `trellis gate run` looks for its config, relative to the working directory. */
export const GATE_CONFIG_PATH = ".trellis/gate.json";

/** The whole run's time budget when the config sets no `budgetSeconds` (PRD: stop gate ≤ 2 min). */
export const DEFAULT_BUDGET_SECONDS = 120;

/** The placeholder in a check's `changed` command that receives the matching changed files. */
const FILES_PLACEHOLDER = "{files}";

/** Non-blank text without a NUL byte, which no shell command or report line can carry. */
const text = z
  .string()
  .regex(/\S/, "must not be blank")
  .regex(/^[^\0]*$/, "must not contain a NUL byte");

/** A path glob with the grammar of `agentPaths` (`policy.ts`): only `*`, `?` and `**`. */
const glob = z
  .string()
  .min(1)
  .regex(
    /^[^{}[\]!]*$/,
    "unsupported glob syntax ({, }, [, ] or !); only *, ? and ** are supported",
  );

const checkSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "expected a kebab-case id (a-z, 0-9, -)"),
    run: text,
    fix: text.optional(),
    // Repo-relative globs of the files the check applies to; `--changed` skips it when none changed.
    files: z.array(glob).min(1, "must list at least one glob").optional(),
    // What `--changed` runs instead of `run` when files match; `{files}` receives them.
    changed: text
      .refine((command) => command.includes(FILES_PLACEHOLDER), {
        message: `must contain the placeholder ${FILES_PLACEHOLDER}`,
      })
      .optional(),
  })
  .superRefine((check, ctx) => {
    if (check.changed !== undefined && check.files === undefined) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "required with changed" });
    }
  });

/** Schema of `.trellis/gate.json`, schema version 1: the checks `trellis gate run` runs. */
const gateConfigSchema = z
  .strictObject({
    schema: z.literal(1),
    budgetSeconds: z
      .number()
      .int("must be a whole number of seconds")
      .positive("must be at least 1")
      .optional(),
    checks: z.array(checkSchema).min(1, "must list at least one check"),
  })
  .superRefine((config, ctx) => {
    const firstIndex = new Map<string, number>();
    config.checks.forEach(({ id }, index) => {
      const earlier = firstIndex.get(id);
      if (earlier === undefined) {
        firstIndex.set(id, index);
        return;
      }
      const message = `duplicate id "${id}", also checks.${String(earlier)}.id`;
      ctx.addIssue({ code: "custom", path: ["checks", index, "id"], message });
    });
  });

export type GateConfig = z.infer<typeof gateConfigSchema>;
export type GateCheck = GateConfig["checks"][number];

/** Invalid gate config; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class GateConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "GateConfigError";
    this.issues = issues;
  }
}

/** Validates parsed JSON against the gate config schema; throws a `GateConfigError` naming each key path. */
export function parseGateConfig(input: unknown): GateConfig {
  const result = gateConfigSchema.safeParse(input);
  if (result.success) return result.data;
  throw new GateConfigError(
    result.error.issues.map(
      (issue) =>
        `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`,
    ),
  );
}

/** What the runner does with a check: run a shell command, or skip it for `reason`. */
export type CheckPlan = { readonly command: string } | { readonly skip: string };

/**
 * A file name as one `/bin/sh` word: single-quoted (a `'` inside written `'\''`), prefixed `./`
 * when it starts with `-`, so no name injects shell text or reads as an option.
 */
function shellQuoteFile(file: string): string {
  const safe = file.startsWith("-") ? `./${file}` : file;
  return `'${safe.replaceAll("'", "'\\''")}'`;
}

/**
 * Longest `changed` command in UTF-8 bytes: the runner hands it to `/bin/sh -c` as one argument,
 * and Linux refuses an argument over 128 KiB (`E2BIG`). A longer one falls back to `run`.
 */
const MAX_CHANGED_COMMAND_BYTES = 64 * 1024;

/**
 * The command for `check`. Without `changedFiles` (no `--changed`), or for a check without
 * `files`: its `run`. Otherwise the changed files its `files` globs match decide: none → skip;
 * some → `changed` with every `{files}` replaced by them, sorted and shell-quoted, or `run` when
 * the check has no `changed` or the result would exceed 64 KiB.
 */
export function planCheck(
  check: GateCheck,
  changedFiles: readonly string[] | undefined,
): CheckPlan {
  if (changedFiles === undefined || check.files === undefined) return { command: check.run };
  const files = matchingFiles(changedFiles, check.files).sort();
  if (files.length === 0) return { skip: "no changed files" };
  if (check.changed === undefined) return { command: check.run };
  const words = files.map(shellQuoteFile).join(" ");
  // A replacer function, so `$&` or `$'` in a file name stays literal.
  const command = check.changed.replaceAll(FILES_PLACEHOLDER, () => words);
  const bytes = new TextEncoder().encode(command).length;
  return { command: bytes > MAX_CHANGED_COMMAND_BYTES ? check.run : command };
}
