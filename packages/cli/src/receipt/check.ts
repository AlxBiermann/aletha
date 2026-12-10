import {
  DELOS_FILE_CAPS,
  DELOS_RECEIPTS_ROOT,
  checkReceipt,
  keysUnprotected,
  printable,
  receiptReport,
} from "@aletha/core";
import type { DelosFile, Isolation, ReceiptInput } from "@aletha/core";
import {
  EVIDENCE_RUN_ENV,
  EvidenceFailure,
  branchChangeKey,
  judgeRoot,
  ticketBranch,
} from "../evidence/index.ts";
import { nodeReceiptCrypto } from "./crypto.ts";
import { readBase, workTreeFile } from "./read.ts";
import type { Base } from "./read.ts";

/** Prints `line` and returns `code`. */
function verdict(code: number, line: string): number {
  console.log(line);
  return code;
}

/** CI's own repository: `GITHUB_REPOSITORY` inside GitHub Actions, else undefined. */
function ciRepoOf(env: NodeJS.ProcessEnv): string | undefined {
  const repo = env.GITHUB_REPOSITORY;
  return env.GITHUB_ACTIONS === "true" && repo !== undefined && repo !== "" ? repo : undefined;
}

/**
 * The input of `checkReceipt` for `issue` in the checkout at `root`, but `minIsolation`; files are
 * read only past a base.
 */
function inputOf(
  root: string,
  env: NodeJS.ProcessEnv,
  base: Base | null,
  issue: number,
): Omit<ReceiptInput, "minIsolation"> {
  const ciRepo = ciRepoOf(env);
  const file = (name: string, cap: number): DelosFile =>
    base === null ? "missing" : workTreeFile(root, `${DELOS_RECEIPTS_ROOT}${name}`, cap);
  return {
    issue,
    repo: base?.repo ?? null,
    ...(ciRepo === undefined ? {} : { ciRepo }),
    receipt: file(`${String(issue)}.json`, DELOS_FILE_CAPS.receipt),
    bundle: file(`${String(issue)}.bundle.json`, DELOS_FILE_CAPS.bundle),
    key: (keyId) => base?.key(keyId) ?? "missing",
    currentChangeHash: () => branchChangeKey(root),
  };
}

/**
 * `receipt check`: judges the Delos receipt of the ticket branch checked out at `cwd`
 * (`checkReceipt`) and prints its line (`receiptReport`): exit 0 when it is current, 1 when a rule
 * is broken. The receipt and bundle come from the working tree, `board.repo`, `protectedPaths` and
 * the pinned keys from `DEFAULT_BASE`, never from the branch: a base whose policy leaves
 * `.delos/keys/**` unprotected is refused (`keysUnprotected`, an `EvidenceFailure`) before any
 * receipt is read. Passes
 * with the reason inside a proof run and off a ticket branch, as `evidence check` does; under the
 * gate (`ALETHA_GATE_JUDGE`) the branch prefix is the judge's.
 */
export function checkReceiptOf(
  cwd: string,
  env: NodeJS.ProcessEnv,
  minIsolation: Isolation,
): number {
  if (env[EVIDENCE_RUN_ENV]) return verdict(0, "receipt ok: inside an evidence run");
  const { root, branch, issue, pattern } = ticketBranch(cwd, env, judgeRoot(env));
  if (issue === null)
    return verdict(0, printable(`receipt ok: branch "${branch}" is not ${pattern}`));
  const base = readBase(root, env);
  const unprotected = base === null ? null : keysUnprotected(base.protectedPaths);
  if (unprotected !== null) throw new EvidenceFailure(unprotected);
  const input = { ...inputOf(root, env, base, issue), minIsolation };
  const result = checkReceipt(input, nodeReceiptCrypto);
  return verdict(result.ok ? 0 : 1, receiptReport(result));
}
