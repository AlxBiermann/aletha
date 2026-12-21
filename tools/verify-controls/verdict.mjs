// What a pair of drives shows (#1091). `detected` needs the unchanged app to pass and the changed
// one to fail at exactly the observation its fault aims at. A changed app that passes is `missed`.
// Everything else says nothing about the driver and is `inconclusive`: a red control, a failed
// build or launch, a timeout, another failing step, a failed cleanup. Pure.

/** The side as `aletha verify drive` reported it: only the runner writes `✖ ` at a line's start. */
export function driveSide(build, { code, stdout }) {
  const lines = stdout.trimEnd().split("\n");
  const failures = lines.filter((line) => line.startsWith("✖ "));
  return { build, exit: code, verdict: lines.at(-1), failures };
}

function passed(side, feature) {
  return side.exit === 0 && side.verdict === `verify drive ${feature}: ok`;
}

/** Why a side is no verdict on the driver, in one line. */
function describe(side) {
  if (side === undefined || side === null) return "it did not run";
  if (side.build !== 0 && side.build !== null) return `its build exited ${side.build}`;
  if (side.failures?.length > 0) return side.failures.join(" | ");
  return `its drive gave no verdict (exit ${side.exit})`;
}

const inconclusive = (reason) => ({ result: "inconclusive", reason });

/** `{ result, reason }` of the sides `control` and `changed` of `fault`. */
export function judge({ control, changed }, { feature, failure }) {
  if (!control || !passed(control, feature)) {
    return inconclusive(`the unchanged app did not pass: ${describe(control)}`);
  }
  if (!changed) return inconclusive("the changed app did not run");
  if (passed(changed, feature)) {
    return { result: "missed", reason: "the driver passed the changed app" };
  }
  const targeted = changed.failures?.length === 1 && changed.failures[0] === failure;
  const failed = changed.exit === 1 && changed.verdict === `verify drive ${feature}: failed`;
  return targeted && failed
    ? { result: "detected", reason: failure }
    : inconclusive(`the changed app failed elsewhere: ${describe(changed)}`);
}
