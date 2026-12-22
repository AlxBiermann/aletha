// Driver of features/update.md: `aletha update` and `aletha update --check`. Contract: ../SKILL.md.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  DriveFailure,
  FIXTURES,
  ROOT,
  aletha,
  expectRun,
  makeTempDir,
  withFixtures,
} from "../scripts/drive.mjs";
import { TRACKED_SKILL_FILES } from "../../../../packages/cli/src/testing/index.ts";

const CARGO = "init/detect/cargo";
const RELEASE = "init/release-0.1.0.json";
export const fixtures = [`${CARGO}/Cargo.toml`, RELEASE];

/** The CLI line `init` writes into the files; `update` only renders it, never runs it. */
const CLI = "npx --yes aletha@0.0.0";
const MANIFEST = ".aletha/installed.json";
const WORKFLOW = ".github/workflows/aletha.yml";
const SETTINGS = ".claude/settings.json";
const PR_TEMPLATE = ".github/pull_request_template.md";
const PATHS = [
  ...TRACKED_SKILL_FILES,
  SETTINGS,
  ".aletha/policy.json",
  ".aletha/gate.json",
  ".aletha/ratchet/clippy.toml",
  WORKFLOW,
  PR_TEMPLATE,
  "AGENTS.md",
];
const VERIFY_LINE =
  "not updated: .agents/skills/verify-crate: written by the create-verification-skill skill for this repository, not copied from a template; to regenerate it run that skill, then npx --yes aletha@0.0.0 verify lint .agents/skills/verify-crate --require-verified\n";

/** Every path below `dir` with its mtime and bytes: what `update` may not change. */
function snapshot(dir) {
  return JSON.stringify(
    readdirSync(dir, { recursive: true })
      .sort()
      .map((path) => {
        const stat = lstatSync(join(dir, path));
        const bytes = stat.isFile() ? readFileSync(join(dir, path), "base64") : null;
        return [path, stat.mtimeMs, bytes];
      }),
  );
}

/** `expectRun` of an `update` that writes nothing, failing the drive when it changed any path below `dir`. */
function expectCheck(label, dir, { exit, includes, args = ["update", "--check"] }) {
  const before = snapshot(dir);
  expectRun({ label, args, cwd: dir, exit, includes });
  if (snapshot(dir) !== before) throw new DriveFailure(`${label}: the run changed the tree`);
}

const hashOf = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** Writes the workflow an older Aletha rendered (no build tools) and records it as written. */
function olderWorkflow(dir) {
  const { code, out } = aletha(["gate", "workflow", "--cli", CLI], dir);
  if (code !== 0) throw new DriveFailure(`gate workflow: exit ${code}: ${out}`);
  writeFileSync(join(dir, WORKFLOW), out);
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
  manifest.files[WORKFLOW] = { written: hashOf(out), rendered: hashOf(out) };
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** The checkout's release, which `update` moves an older pinned `npx --yes aletha@<release>` to. */
const VERSION = JSON.parse(readFileSync(join(ROOT, "packages/cli/package.json"), "utf8")).version;
const MOVED = [SETTINGS, ".aletha/gate.json", WORKFLOW, PR_TEMPLATE, "AGENTS.md"];

/** Sets the Cargo copy `dir` up for claude with the CLI line `cli`. */
function initWith(dir, cli) {
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, ".github/workflows/ci.yml"), "");
  expectRun({
    label: `init sets the Cargo repository up with --cli "${cli}"`,
    args: ["init", "--cli", cli, "--repo", "acme/crate", "--harness", "claude"],
    cwd: dir,
    exit: 0,
    includes: [`created: ${MANIFEST}\n`],
  });
}

/** A Cargo copy pinned to `npx --yes aletha@0.0.1`: `update` moves the pin to the checkout's release. */
function drivePinned() {
  withFixtures([CARGO], (dir) => {
    initWith(dir, "npx --yes aletha@0.0.1");
    expectCheck("every file holding the older pinned release is behind", dir, {
      exit: 1,
      includes: [
        ...MOVED.map((path) => `will be replaced: ${path}\n`),
        `update: behind: ${MOVED.join(", ")}\n`,
      ],
    });
    expectRun({
      label: `update moves the pin to aletha ${VERSION}`,
      args: ["update"],
      cwd: dir,
      exit: 0,
      includes: [...MOVED.map((path) => `replaced: ${path}\n`), `updated: ${MANIFEST}\n`],
    });
    const { cli } = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")).inputs;
    if (cli !== `npx --yes aletha@${VERSION}`) {
      throw new DriveFailure(`update recorded ${cli}, not npx --yes aletha@${VERSION}`);
    }
    console.log(`${MANIFEST} records inputs.cli: ${cli}\nok\n`);
    expectCheck("after update nothing is behind", dir, {
      exit: 0,
      includes: ["update: nothing is behind\n"],
    });
  });
}

/** A Cargo copy with a line of another form: `update` keeps it, nothing is behind. */
function driveKept() {
  withFixtures([CARGO], (dir) => {
    initWith(dir, "pnpm dlx aletha@0.0.1");
    expectCheck("a line of another form stays: nothing is behind", dir, {
      exit: 0,
      includes: [...MOVED.map((path) => `current: ${path}\n`), "update: nothing is behind\n"],
    });
  });
}

/** Configs added one by one to a uv root after `init`, each with the row it brings, in order. */
const ADDED_CONFIGS = [
  { path: "mypy.ini", text: "[mypy]\n", row: "mypy=uv run --no-sync mypy --no-incremental ." },
  {
    path: ".importlinter",
    text: "[importlinter]\nroot_package = app\n",
    row: "import-linter=uv run --no-sync lint-imports --config .importlinter --no-cache",
  },
];

/**
 * A uv root set up before it had `mypy.ini` or `.importlinter`: each config added makes the
 * rendered gate config gain its row, so `.aletha/gate.json` is behind, which it was not before;
 * `update` replaces it with the row after the ones before it, and the table of `AGENTS.md` with it.
 */
function driveConfiguredTools() {
  const dir = makeTempDir();
  writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "app"\n');
  writeFileSync(join(dir, "uv.lock"), "version = 1\n");
  expectRun({
    label: "init sets a uv repository up without a mypy config or contracts",
    args: ["init", "--cli", CLI, "--repo", "acme/app", "--harness", "codex"],
    cwd: dir,
    exit: 0,
    includes: ["created: .aletha/gate.json\n"],
  });
  const expected = ["pytest=uv run pytest"];
  for (const { path, text, row } of ADDED_CONFIGS) {
    expectCheck(`without ${path}, nothing is behind`, dir, {
      exit: 0,
      includes: ["current: .aletha/gate.json\n", "update: nothing is behind\n"],
    });
    writeFileSync(join(dir, path), text);
    expectCheck(`with ${path} added the gate config and the table of AGENTS.md are behind`, dir, {
      exit: 1,
      includes: [
        "will be replaced: .aletha/gate.json\n",
        "update: behind: .aletha/gate.json, AGENTS.md\n",
      ],
    });
    expectRun({
      label: `update writes the gate config with the row of ${path}`,
      args: ["update"],
      cwd: dir,
      exit: 0,
      includes: ["replaced: .aletha/gate.json\n", "replaced: AGENTS.md\n"],
    });
    expected.push(row);
    expectFirstRows(dir, expected);
    const token = `\`gate:${row.slice(0, row.indexOf("="))}\``;
    if (!readFileSync(join(dir, "AGENTS.md"), "utf8").includes(token)) {
      throw new DriveFailure(`the table of AGENTS.md does not name ${token}`);
    }
  }
}

/** Adding a lower-priority stack changes the ratchet even when the primary stays the same. */
function driveAddedStack() {
  const dir = makeTempDir();
  const path = join(dir, "package.json");
  const dependencies = { "solid-js": "1", react: "19" };
  writeFileSync(path, JSON.stringify({ dependencies }));
  expectRun({
    label: "React without Vite adds no stack to Solid",
    args: ["init", "--repo", "acme/app", "--harness", "codex"],
    cwd: dir,
    exit: 0,
    includes: ["stack: solid (dependency solid-js)\n", "created: eslint.config.ratchet.mjs\n"],
  });
  const config = () => readFileSync(join(dir, "eslint.config.ratchet.mjs"), "utf8");
  if (config().includes("aletha.configs.react.rules")) {
    throw new DriveFailure("React alone enabled the Vite + React preset");
  }
  writeFileSync(path, JSON.stringify({ dependencies, devDependencies: { vite: "8" } }));
  expectCheck("adding Vite changes the presets even though Solid stays first", dir, {
    exit: 1,
    includes: ["update: behind: eslint.config.ratchet.mjs\n"],
  });
  expectRun({
    label: "update adds React ahead of Solid",
    args: ["update"],
    cwd: dir,
    exit: 0,
    includes: ["replaced: eslint.config.ratchet.mjs\n"],
  });
  if (!config().includes("...aletha.configs.react.rules,\n      ...aletha.configs.solid.rules,")) {
    throw new DriveFailure("update did not write React and Solid in preset order");
  }
}

/** The first rows of the gate config in `dir`, as `id=run`, are `expected`. */
function expectFirstRows(dir, expected) {
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  const rows = checks.slice(0, expected.length).map(({ id, run }) => `${id}=${run}`);
  console.log(`## rows of .aletha/gate.json after update\n${rows.join("\n")}`);
  if (rows.join("\n") !== expected.join("\n")) {
    throw new DriveFailure(`update did not write the rows ${expected.join(", ")}`);
  }
  console.log("ok\n");
}

/** The `missing:` line of a published group without a check. */
const missingLine = (group) =>
  `missing: .aletha/gate.json: no check is in the group ${group}, so aletha/${group} fails on every pull request: `;
const MISSING = ["guardrails", "evidence", "feature-map"].map(missingLine);

/** What the published 0.1.0 wrote, no manifest among it: kept, named, and red until repaired. */
function driveFirstRelease() {
  const dir = makeTempDir();
  const { files } = JSON.parse(readFileSync(join(FIXTURES, RELEASE), "utf8"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const at = ["--cli", "npx aletha", "--repo", "acme/app"];
  const { out } = aletha(["update", ...at], dir);
  const lines = out.split("\n").filter((line) => /^(unrecorded|missing): /.test(line));
  console.log(`## update on the files 0.1.0 wrote: what it leaves open\n${lines.join("\n")}`);
  const kept = readFileSync(join(dir, ".aletha/gate.json"), "utf8") === files[".aletha/gate.json"];
  if (!kept || lines.length !== 5 || MISSING.some((line) => !out.includes(line))) {
    throw new DriveFailure("update changed the 0.1.0 gate config or did not name its open steps");
  }
  console.log("ok\n");
  expectCheck("the kept gate config stays behind, though the manifest records it", dir, {
    exit: 1,
    includes: [...MISSING, "update: behind: .aletha/gate.json\n"],
  });
  const named = /^unrecorded: (.+): no \.aletha\/installed\.json /m.exec(out)[1].split(", ");
  for (const path of named) rmSync(join(dir, path), { recursive: true });
  expectRun({
    label: "with the files it names moved away, init writes today's text",
    args: ["init", ...at],
    cwd: dir,
    exit: 0,
    includes: named.map((path) => `created: ${path}\n`),
  });
  expectCheck("then nothing is behind", dir, {
    exit: 0,
    includes: ["update: nothing is behind\n"],
  });
}

export default function drive() {
  withFixtures([CARGO], (dir) => {
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(join(dir, ".github/workflows/ci.yml"), "");
    expectRun({
      label: "init sets the Cargo repository up for claude",
      args: ["init", "--cli", CLI, "--repo", "acme/crate", "--harness", "claude"],
      cwd: dir,
      exit: 0,
      includes: [`created: ${MANIFEST}\n`],
    });
    mkdirSync(join(dir, ".agents/skills/verify-crate"));
    expectCheck("right after init every path is current", dir, {
      exit: 0,
      includes: [
        ...PATHS.map((path) => `current: ${path}\n`),
        VERIFY_LINE,
        `update: ${PATHS.length} current, 0 will be replaced, 0 changed locally, 0 deleted locally, 0 will be created\n`,
        "update: nothing is behind\n",
      ],
    });
    appendFileSync(join(dir, "AGENTS.md"), "\nOur own rule.\n");
    expectCheck("an AGENTS.md edited after init is changed locally, not behind", dir, {
      exit: 0,
      includes: ["changed locally: AGENTS.md\n", "update: nothing is behind\n"],
    });
    olderWorkflow(dir);
    expectCheck("a workflow of an older aletha is behind", dir, {
      exit: 1,
      includes: [`will be replaced: ${WORKFLOW}\n`, `update: behind: ${WORKFLOW}\n`],
    });
    expectRun({
      label: "update replaces the workflow and shows the difference for AGENTS.md",
      args: ["update"],
      cwd: dir,
      exit: 0,
      includes: [
        `replaced: ${WORKFLOW}\n`,
        "changed locally: AGENTS.md\n--- AGENTS.md (this repository)\n+++ AGENTS.md (aletha ",
        "-Our own rule.\n",
        `updated: ${MANIFEST}\n`,
        `protected: ${WORKFLOW}: commit them on a branch; the pull request waits for a human merge\n`,
        "update: 1 replaced, 0 created, 1 changed locally, 0 deleted locally\n",
        `git add ${WORKFLOW} ${MANIFEST} && git commit -m "chore: update aletha files"\n`,
      ],
    });
    expectCheck("after update nothing is behind", dir, {
      exit: 0,
      includes: [`current: ${WORKFLOW}\n`, "update: nothing is behind\n"],
    });
    expectCheck("a second update writes nothing", dir, {
      args: ["update"],
      exit: 0,
      includes: [
        `current: ${WORKFLOW}\n`,
        `kept: ${MANIFEST}\n`,
        "update: 0 replaced, 0 created, 1 changed locally, 0 deleted locally\n",
      ],
    });
    writeFileSync(join(dir, MANIFEST), "{");
    expectCheck("a manifest that is not JSON is refused", dir, {
      exit: 1,
      includes: [`update: ${MANIFEST}: (root): not JSON: `],
    });
  });
  drivePinned();
  driveKept();
  driveConfiguredTools();
  driveAddedStack();
  driveFirstRelease();
}
