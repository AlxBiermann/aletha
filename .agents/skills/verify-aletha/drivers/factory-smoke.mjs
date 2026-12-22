// Driver of features/factory-smoke.md: `aletha factory smoke` on a scratch app with a gate and a
// verify skill of one recorded feature, which needs no browser. Contract: ../SKILL.md.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  FIXTURES,
  OWNER_MARKER,
  expectRun,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = [
  "verify-skill/app/index.html",
  "verify-skill/app/serve.mjs",
  "verify-skill/verify-ok/SKILL.md",
];

const RESULT = "result.json";
const SMOKE = ["factory", "smoke", "--results", RESULT];
const SKILL = ".agents/skills/verify-ok";
/** What the doctor below needs; ignored by git, as a browser on the runner would be. */
const TOOL = "tool-of-the-runner";
const DOCTOR = "export function doctor(ctx) {";

/** The fixture skill's driver without a browser: it reads the page as a user's client would. */
const DRIVER = `export default async function drive(ctx, app) {
  const page = "fetch(process.argv[1]).then((r) => r.text()).then(console.log)";
  await ctx.run("node", ["-e", page, app.url], { label: "read the page", includes: ["Count: 0"] });
}
`;
/** Fails on its first run after \`flaky\` was written, then passes. */
const TEST = `import { existsSync, rmSync } from "node:fs";
if (existsSync("flaky")) {
  rmSync("flaky");
  process.exit(1);
}
`;
const GATE = {
  schema: 1,
  checks: [{ id: "test", phase: "exec", run: "node test.mjs" }],
};

function commit(cwd, message) {
  git(["add", "-A"], cwd);
  git(["commit", "-q", "--allow-empty", "-m", message], cwd);
}

/** The steps the result file holds, compared with \`expected\`. */
function expectSteps(cwd, expected) {
  const { steps, redSince } = JSON.parse(readFileSync(join(cwd, RESULT), "utf8"));
  console.log(`${RESULT}: ${JSON.stringify(steps)}, red since ${redSince}\n`);
  if (JSON.stringify(steps) !== JSON.stringify(expected)) {
    throw new DriveFailure(`expected the steps ${JSON.stringify(expected)}`);
  }
  if ((redSince !== null) !== steps.some(({ runs }) => runs[0] === "fail")) {
    throw new DriveFailure("redSince does not fit the steps");
  }
}

export default function drive() {
  const cwd = makeTempDir();
  initRepo(cwd, [OWNER_MARKER, RESULT, "flaky", TOOL]);
  writeFileSync(join(cwd, "README.md"), "Counter\n");
  commit(cwd, "start");
  expectRun({
    label: "without a gate and a verified feature nothing guards the main line: not measured",
    args: SMOKE,
    cwd,
    exit: 1,
    includes: ["no verified feature: only the checks guard the main line", ": unmeasured"],
  });
  expectSteps(cwd, []);

  cpSync(join(FIXTURES, "verify-skill/app"), cwd, { recursive: true });
  cpSync(join(FIXTURES, "verify-skill/verify-ok"), join(cwd, SKILL), { recursive: true });
  writeFileSync(join(cwd, SKILL, "drivers/counter.mjs"), DRIVER);
  const app = readFileSync(join(cwd, SKILL, "app.mjs"), "utf8");
  const needsTool = `${DOCTOR}\n  if (!existsSync("${TOOL}")) ctx.fail("${TOOL} is missing");`;
  writeFileSync(join(cwd, SKILL, "app.mjs"), app.replace(DOCTOR, needsTool));
  writeFileSync(join(cwd, TOOL), "");
  writeFileSync(join(cwd, "test.mjs"), TEST);
  mkdirSync(join(cwd, ".aletha"));
  writeFileSync(join(cwd, ".aletha/gate.json"), JSON.stringify(GATE));
  expectRun({
    label: "the feature is driven and recorded",
    args: ["verify", "drive", "counter", "--record"],
    cwd,
    exit: 0,
    includes: ["verify drive counter: ok"],
  });
  commit(cwd, "the app");
  const gate = (...runs) => ({ id: "gate:exec", runs });
  const counter = (...runs) => ({ id: "drive:counter", runs });
  expectRun({
    label: "a green main line: the gate's exec phase and the verified feature",
    args: SMOKE,
    cwd,
    exit: 0,
    includes: ["verify drive counter: ok", "gate:exec: pass", "drive:counter: pass", ": green"],
  });
  expectSteps(cwd, [gate("pass"), counter("pass")]);

  writeFileSync(join(cwd, "flaky"), "");
  expectRun({
    label: "a test that fails once and passes again is a flake, not red",
    args: SMOKE,
    cwd,
    exit: 0,
    includes: ["gate:exec: fail, then pass", ": flaky"],
  });
  expectSteps(cwd, [gate("fail", "pass"), counter("pass")]);

  const page = readFileSync(join(cwd, "index.html"), "utf8");
  writeFileSync(join(cwd, "index.html"), page.replace("Count: 0", "Oops"));
  commit(cwd, "break the page");
  expectRun({
    label: "a broken feature is driven twice and red",
    args: SMOKE,
    cwd,
    exit: 1,
    includes: ["drive:counter: fail, then fail", ": red"],
  });
  expectSteps(cwd, [gate("pass"), counter("fail", "fail")]);

  // The runner's fault, not the change's: the tool the doctor asks for and the gate's program are gone.
  rmSync(join(cwd, TOOL));
  const checks = [{ ...GATE.checks[0], run: "no-such-program" }];
  writeFileSync(join(cwd, ".aletha/gate.json"), JSON.stringify({ ...GATE, checks }));
  expectRun({
    label: "a missing program and a failed doctor are not measured, never red",
    args: SMOKE,
    cwd,
    exit: 1,
    includes: ["gate:exec: unmeasured", "drive:counter: unmeasured", ": unmeasured"],
  });
  expectSteps(cwd, [gate("unmeasured"), counter("unmeasured")]);
}
