import { spawnSync } from "node:child_process";

/** Set for every proof command, so a gate run inside a proof skips its own evidence check. */
const EVIDENCE_RUN_ENV = "TRELLIS_EVIDENCE_RUN";

/** Credentials a proof command never sees: proofs are re-run in CI and must not reach GitHub. */
const TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

/**
 * The exact environment of a proof command: `parentEnv` without credentials, with colour off and
 * `CI=1`, so a proof prints the same locally and in CI. Same as `proofEnv` of `tools/evidence.mjs`.
 */
export function proofEnv(parentEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(parentEnv).filter(([name]) => !TOKEN_VARS.includes(name))),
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
