// Driver of features/init-local.md: `aletha init --local`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const REFERENCES = ["vite-react", "next", "electron"];

export const fixtures = REFERENCES.map((name) => `reference/${name}/package.json`);

/** What an install or a build leaves in a reference fixture; `init --local` needs none of it. */
const UNTRACKED = ["node_modules", "dist", ".next"];
const CREATED = [
  ".agents/skills/create-verification-skill",
  ".aletha/policy.json",
  ".aletha/gate.json",
  ".aletha/corrections.jsonl",
];
/** The start of the `feature-map` row's fix in the gate config `init --local` writes. */
const FEATURE_MAP_FIX =
  "fix: a repository without a verify-<app> skill has no feature map yet: run the `create-verification-skill` skill in your harness";
/** How the temp repositories run this checkout's CLI; the transcript shows it as `<BIN>`. */
const CLI = `node ${BIN}`;
const masked = (text, home) => text.replaceAll(BIN, "<BIN>").replaceAll(home, "<ALETHA_HOME>");

/** Runs `aletha <args>` in `cwd` with `ALETHA_HOME=home`, prints the transcript, asserts it. */
function expect({ label, args, cwd, home, exit, includes }) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...ENV, ALETHA_HOME: home },
  });
  if (result.error) throw result.error;
  const code = result.status ?? 1;
  const out = result.stdout + result.stderr;
  const shown = args.map((arg) => (arg.includes(" ") ? `"${arg}"` : arg)).join(" ");
  console.log(masked(`## ${label}\n$ aletha ${shown}   (cwd: temp repository)`, home));
  process.stdout.write(masked(out, home));
  console.log(`exit ${code}`);
  const missing = includes.filter((text) => !out.includes(text));
  if (code !== exit || missing.length > 0) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and ${JSON.stringify(includes)}, got exit ${code}; missing ${JSON.stringify(missing)}`,
    );
  }
  console.log("ok\n");
}

/** Fails the drive unless the repository's `git status --porcelain` is empty and its config as it was. */
function expectUntouched(name, tree, config) {
  const status = spawnSync("git", ["status", "--porcelain"], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  });
  if (status.status !== 0 || status.stdout !== "") {
    throw new DriveFailure(`${name}: git status --porcelain is not empty: ${status.stdout}`);
  }
  if (readFileSync(join(tree, ".git/config"), "utf8") !== config) {
    throw new DriveFailure(`${name}: .git/config changed`);
  }
  console.log(`${name}: git status --porcelain empty, .git/config unchanged\n`);
}

/** A temp git repository of a reference fixture without its install: one commit on `main`, no remote. */
function referenceRepo(name) {
  const tree = join(makeTempDir(), "app");
  cpSync(join(FIXTURES, "reference", name), tree, {
    recursive: true,
    filter: (source) => !UNTRACKED.includes(basename(source)),
  });
  initRepo(tree, [OWNER_MARKER]);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  return tree;
}

function driveReference(name) {
  const tree = referenceRepo(name);
  const config = readFileSync(join(tree, ".git/config"), "utf8");
  const home = join(makeTempDir(), "home");
  // The rule: `<ALETHA_HOME>/app-<first 8 hex of sha256(real path of the common dir)>`.
  const hash = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${hash.slice(0, 8)}`);
  const run = { cwd: tree, home };
  expect({
    label: `${name}: before init --local, local path names no local folder`,
    args: ["local", "path"],
    ...run,
    exit: 1,
    includes: [
      `local: this repository has no local folder (${folder}); create it with aletha init --local\n`,
    ],
  });
  expect({
    label: `${name}: init --local sets the local folder up`,
    args: ["init", "--local", "--cli", CLI],
    ...run,
    exit: 0,
    includes: [
      `ci: none\nlocal folder: ${folder}\n${CREATED.map((path) => `created: ${path}\n`).join("")}init: 4 created, 0 updated, 0 kept\nnext:\n`,
      `   claude: ${CLI} hook stop --harness claude --local\n`,
      `   codex: ${CLI} hook stop --harness codex --local\n`,
      `   ${CLI} gate run\n`,
    ],
  });
  expectUntouched(name, tree, config);
  const policy = JSON.parse(readFileSync(join(folder, ".aletha/policy.json"), "utf8"));
  if (
    policy.base !== "refs/heads/main" ||
    policy.tracker?.adapter !== "local" ||
    "board" in policy
  ) {
    throw new DriveFailure(`${name}: the local policy is not the local tracker on refs/heads/main`);
  }
  expect({
    label: `${name}: after init --local, local path prints the local folder`,
    args: ["local", "path"],
    ...run,
    exit: 0,
    includes: [`${folder}\n`],
  });
  expect({
    label: `${name}: the gate's skills and corrections rows are green in the work tree`,
    args: ["gate", "run", "--only", "skills,corrections"],
    ...run,
    exit: 0,
    includes: ["✔ skills\n", "✔ corrections\n", "gate: GREEN\n"],
  });
  expect({
    label: `${name}: feature-map is red with its fix until the verify skill exists`,
    args: ["gate", "run", "--only", "feature-map"],
    ...run,
    exit: 1,
    includes: ["✖ feature-map\n", FEATURE_MAP_FIX, "gate: RED (feature-map)\n"],
  });
  expectUntouched(name, tree, config);
  expect({
    label: `${name}: a second run keeps every path`,
    args: ["init", "--local", "--cli", CLI],
    ...run,
    exit: 0,
    includes: [
      `${CREATED.map((path) => `kept: ${path}\n`).join("")}init: 0 created, 0 updated, 4 kept\n`,
    ],
  });
  expectUntouched(name, tree, config);
}

export default function drive() {
  for (const name of REFERENCES) driveReference(name);
}
