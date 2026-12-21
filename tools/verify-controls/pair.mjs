// One pair of drives (#1091): the same generated driver on an unchanged copy of its app and on a
// copy with one planted fault. Both copies, their builds and the drives' output live in one temp
// folder that is removed whatever happens; the app, its install and the skill are only read.
import {
  constants,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { ROOT } from "../lib/sh.mjs";
import { inputsOf, plant } from "./faults.mjs";
import { driveSide, judge } from "./verdict.mjs";

const BIN = join(ROOT, "packages/cli/src/bin.ts");
/** Build output and drive output of the original, which a copy must not start with. */
const LEFT_OUT = new Set(["dist", ".aletha"]);
const BUILD_MS = 300_000;
/** Above `verify drive`'s own budget of 300 s, so that it ends itself and names the step. */
const DRIVE_MS = 360_000;
const ENV = {
  NEXT_TELEMETRY_DISABLED: "1",
  // The copy has the original's install; pnpm must not start another one in it.
  pnpm_config_verify_deps_before_run: "false",
};

/** A signal ended a step: the caller cleans up and ends by it. */
export class Interrupted extends Error {
  constructor(signal) {
    super(`interrupted by ${signal}`);
    this.signal = signal;
  }
}

function copyApp(from, to) {
  cpSync(from, to, {
    recursive: true,
    // pnpm's links are relative: kept as they are, they stay inside the copy.
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (path) => !LEFT_OUT.has(relative(from, path)),
  });
}

async function step(exec, command, args, options) {
  const result = await exec(command, args, options);
  if (result.signal !== undefined) throw new Interrupted(result.signal);
  return result;
}

/** Builds the app in `dir`, when it has a build, and drives it. */
async function drive(root, fault, dir, exec) {
  let build = null;
  if (fault.build !== null) {
    build = (await step(exec, "pnpm", fault.build, { cwd: dir, env: ENV, timeout: BUILD_MS })).code;
    if (build !== 0) return { build, exit: null, verdict: null, failures: [] };
  }
  const skill = join(root, fault.skill);
  const args = [BIN, "verify", "drive", fault.feature, "--skill", skill, "--root", dir];
  return driveSide(
    build,
    await step(exec, process.execPath, args, { cwd: dir, timeout: DRIVE_MS }),
  );
}

async function sides(root, fault, { dir, edited, exec }) {
  const app = join(root, fault.app);
  const [plain, broken] = ["control", "changed"].map((name) => join(dir, name));
  copyApp(app, plain);
  const control = await drive(root, fault, plain, exec);
  // Without a passing control the other half could show nothing.
  if (control.exit !== 0) return { control };
  copyApp(app, broken);
  writeFileSync(join(broken, fault.file), edited);
  return { control, changed: await drive(root, fault, broken, exec) };
}

/** Removes the temp folder; what kept it there, or null. */
function removeCopies(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    return null;
  } catch (error) {
    if (error.code === undefined) throw error;
    return error.message;
  }
}

/**
 * Runs `fault`'s pair with `exec` (`runForwarding`'s contract): `{ result, reason, inputs, control,
 * changed }`. A target that is missing or ambiguous, a missing install, originals that differ
 * afterwards and a temp folder that cannot be removed are inconclusive.
 */
export async function runPair(root, fault, exec) {
  let pair;
  let dir;
  let leftover;
  try {
    const edited = plant(readFileSync(join(root, fault.app, fault.file), "utf8"), fault);
    if (!existsSync(join(root, fault.app, "node_modules"))) {
      throw new Error(`${fault.app} is not installed (docs/architecture/reference-fixtures.md)`);
    }
    const inputs = inputsOf(root, fault);
    dir = mkdtempSync(join(tmpdir(), "aletha-controls-"));
    const seen = await sides(root, fault, { dir, edited, exec });
    pair = { ...judge(seen, fault), inputs, ...seen };
    if (JSON.stringify(inputsOf(root, fault)) !== JSON.stringify(inputs)) {
      pair = { result: "inconclusive", reason: "the app or the skill changed during the run" };
    }
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    pair = { result: "inconclusive", reason: error.message };
  } finally {
    leftover = dir === undefined ? null : removeCopies(dir);
  }
  if (leftover !== null) {
    return { result: "inconclusive", reason: `cleanup failed: ${leftover}` };
  }
  return pair;
}
