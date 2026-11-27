import { spawnSync } from "node:child_process";

/**
 * Set for every proof command, so a gate run inside a proof skips its own evidence check
 * (`evidence check` passes there without reading anything).
 */
export const EVIDENCE_RUN_ENV = "ALETHA_EVIDENCE_RUN";

/**
 * Credentials a proof command never sees, as the agent-session launcher withholds them
 * (`sessionEnv` in `tools/identity/agent-session.mjs`): every GitHub token variable (`TOKEN_VAR`
 * in `tools/identity/session-check.mjs`), git config from the environment (it can carry an
 * `http.extraheader` with a token) and the owner's SSH agent. Proofs are re-run in CI and must not
 * reach GitHub.
 */
const TOKEN_VAR = /^(GH|GITHUB)_\w*TOKEN$/;
const WITHHELD_VARS = ["GIT_CONFIG_PARAMETERS", "SSH_AUTH_SOCK"];

/** `gh`'s config dir in every proof: below `/dev/null`, so `gh` finds no stored login (#414). */
const NO_GH_CONFIG = "/dev/null/aletha-gh-config";

/** The variable naming the GitHub App's config file, read by `tools/identity/app-token.mjs`. */
const APP_CONFIG_ENV = "ALETHA_APP_CONFIG";

/**
 * The App config of every proof command: a path below `/dev/null`, which can never hold a file.
 * Dropping the variable is not enough: `tools/identity/app-token.mjs` would fall back to the
 * default config under `HOME` and mint an installation token.
 */
export const NO_APP_CONFIG = "/dev/null/aletha-agent-app.json";

/**
 * The exact environment of a proof command: `parentEnv` without the withheld credentials (exact,
 * case-sensitive names), with a `gh` config dir and an App config that cannot exist, with colour
 * off and `CI=1`, so a proof prints the same locally and in CI and reaches neither a token, a
 * stored `gh` login nor the App. Pure; same as `proofEnv` of `tools/evidence.mjs`, both pinned to
 * `fixtures/evidence/proof-env-cases.json`.
 */
export function proofEnv(parentEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(parentEnv).filter(
    ([name]) => !TOKEN_VAR.test(name) && !WITHHELD_VARS.includes(name),
  );
  return {
    ...Object.fromEntries(kept),
    GH_CONFIG_DIR: NO_GH_CONFIG,
    [APP_CONFIG_ENV]: NO_APP_CONFIG,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CI: "1",
    [EVIDENCE_RUN_ENV]: "1",
  };
}

/**
 * Runs `command` with bash in `root`, stderr interleaved into stdout, in `proofEnv`. Never throws:
 * a spawn error or a signal is exit code 1 with the reason appended to the output.
 */
export function executeProof(root: string, command: string): { exitCode: number; output: string } {
  const result = spawnSync("bash", ["-c", `exec 2>&1\n${command}`], {
    cwd: root,
    env: proofEnv(process.env),
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  // @types/node types both as strings, but they are null when bash could not be spawned at all.
  const streams: { stdout: string | null; stderr: string | null } = result;
  const output = (streams.stdout ?? "") + (streams.stderr ?? "");
  const sep = output === "" ? "" : "\n";
  if (result.error) return { exitCode: 1, output: `${output}${sep}bash: ${result.error.message}` };
  if (result.status === null) {
    return { exitCode: 1, output: `${output}${sep}bash: killed by ${String(result.signal)}` };
  }
  return { exitCode: result.status, output };
}
