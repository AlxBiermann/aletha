// What a pair of drives shows (#1091). `detected` needs the unchanged app to pass and the changed
// one to fail at exactly the observation its fault aims at. A changed app that passes is `missed`.
// Everything else says nothing about the driver and is `inconclusive`: a red control, a failed
// build or launch, a timeout, another failing step, a failed cleanup. Pure.

/** The blocks the runner prints after the driver ended. */
const AFTER_DRIVE = /^## (stop .*|close the browser session)$/;

/**
 * The side as `aletha verify drive` reported it: only the runner writes `✖ ` and `## ` at a line's
 * start. `step` is the label of the driver's last call, where a failed driver stopped: two checks
 * of one driver can fail with the same words.
 */
export function driveSide(build, { code, stdout }) {
  const lines = stdout.trimEnd().split("\n");
  const failures = lines.filter((line) => line.startsWith("✖ "));
  const last = lines.findLast((line) => line.startsWith("## ") && !AFTER_DRIVE.test(line));
  return { build, exit: code, step: last?.slice(3) ?? null, verdict: lines.at(-1), failures };
}

function passed(side, feature) {
  return side.exit === 0 && side.verdict === `verify drive ${feature}: ok`;
}

/** Why a side is no verdict on the driver, in one line. */
function describe(side) {
  if (side === undefined || side === null) return "it did not run";
  if (side.build !== 0 && side.build !== null) return `its build exited ${side.build}`;
  if (side.failures?.length > 0) return `${side.failures.join(" | ")} (after "${side.step}")`;
  return `its drive gave no verdict (exit ${side.exit})`;
}

const inconclusive = (reason) => ({ result: "inconclusive", reason });

/** Whether the changed app failed at the fault's step, in its words and nowhere else. */
function failedAtTarget(changed, { feature, step, failure }) {
  return (
    changed.exit === 1 &&
    changed.verdict === `verify drive ${feature}: failed` &&
    changed.step === step &&
    changed.failures?.length === 1 &&
    changed.failures[0] === failure
  );
}

/** `{ result, reason }` of the sides `control` and `changed` of `fault`. */
export function judge({ control, changed }, fault) {
  if (!control || !passed(control, fault.feature)) {
    return inconclusive(`the unchanged app did not pass: ${describe(control)}`);
  }
  if (!changed) return inconclusive("the changed app did not run");
  if (passed(changed, fault.feature)) {
    return { result: "missed", reason: "the driver passed the changed app" };
  }
  return failedAtTarget(changed, fault)
    ? { result: "detected", reason: describe(changed) }
    : inconclusive(`the changed app failed elsewhere: ${describe(changed)}`);
}
