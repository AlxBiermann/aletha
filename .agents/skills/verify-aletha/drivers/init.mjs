// Driver of features/init.md: `aletha init`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, sep } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  ROOT,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const REFERENCE = {
  "vite-react": "stack: vite-react (dependencies vite and react)",
  next: "stack: next (dependency next)",
  electron: "stack: electron (dependency electron)",
};
const VERIFY_SKILL = "verify-skill/verify-ok";
const HOOKS = "init/hooks/.claude/settings.json";
const CARGO = "init/detect/cargo";
const MIXED = "init/detect/mixed";

export const fixtures = [
  ...Object.keys(REFERENCE).map((name) => `reference/${name}/package.json`),
  "reference/angular/package.json",
  "reference/vue/package.json",
  "init/detect/nuxt/package.json",
  `${VERIFY_SKILL}/SKILL.md`,
  HOOKS,
  `${CARGO}/Cargo.toml`,
  `${MIXED}/pom.xml`,
];

/** What an install or a build leaves in a reference fixture; `init` needs none of it. */
const UNTRACKED = ["node_modules", "dist", ".next"];
/**
 * As `with-copy.mjs` sets it: no pnpm command in a temp repository starts an install. When this
 * drive is itself a proof, the temp repositories are not the one being proven: with the
 * marker of that run emptied their own `evidence` row judges them.
 */
const RUN_ENV = { ...ENV, pnpm_config_verify_deps_before_run: "false", ALETHA_EVIDENCE_RUN: "" };
const ALL_HARNESSES = "claude,codex,cursor,omp";
const { version } = JSON.parse(readFileSync(join(ROOT, "packages/cli/package.json"), "utf8"));
const PLUGIN = `eslint-plugin-aletha@${version}`;
const POLICY = ".aletha/policy.json";
const SETTINGS = ".claude/settings.json";
const WORKFLOW = ".github/workflows/aletha.yml";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
const MANIFEST = ".aletha/installed.json";
const PR_TEMPLATE = ".github/pull_request_template.md";
/** The skills `init` installs, in the order it reports them. */
const SKILLS = [".agents/skills/correct", ".agents/skills/create-verification-skill"];
const CREATED = [
  ...SKILLS,
  ".claude/skills",
  SETTINGS,
  ".codex/hooks.json",
  ".cursor/hooks.json",
  ".omp/hooks/pre/aletha.ts",
  POLICY,
  ".aletha/gate.json",
  ".aletha/corrections.jsonl",
  "eslint.config.ratchet.mjs",
  PR_TEMPLATE,
  "AGENTS.md",
  ".gitignore",
  MANIFEST,
];
const BOUNDARIES = ".aletha/ratchet/dependency-cruiser.cjs";
/** `CREATED`, for the Electron app with the config of its process boundaries after the ratchet's. */
function createdFor(name) {
  if (name !== "electron") return CREATED;
  return CREATED.toSpliced(CREATED.indexOf("eslint.config.ratchet.mjs") + 1, 0, BOUNDARIES);
}
/** The `hooks:` lines of a run over every harness, between the paths and the counts. */
const HOOK_LINES = [
  `hooks: claude: stop and edit hook in ${SETTINGS}`,
  "hooks: codex: stop and edit hook in .codex/hooks.json",
  "hooks: cursor: stop and edit hook in .cursor/hooks.json",
  "hooks: omp: stop and edit hook in .omp/hooks/pre/aletha.ts",
];
const OMP_HOOK = ".omp/hooks/pre/aletha.ts";

/** `word` as one word of a POSIX shell command. */
const quote = (word) => `'${word.replaceAll("'", "'\\''")}'`;
/**
 * How the temp repositories run this checkout's CLI: the line `init` writes into every file. The
 * path stays unquoted when the shell reads it as one word, so `masked` finds it wherever it is.
 */
const CLI = `node ${/^[\w./-]+$/.test(BIN) ? BIN : quote(BIN)}`;
/** `text` without this machine's path to the CLI, as the transcript shows it. */
const masked = (text) => text.replaceAll(BIN, "<BIN>");

/** Runs `aletha <args>` in `cwd`, prints the transcript and returns `{ code, out }`. */
function run(label, args, cwd) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: RUN_ENV,
  });
  if (result.error) throw result.error;
  const out = result.stdout + result.stderr;
  const shown = args.map((arg) => (arg.includes(" ") ? `"${arg}"` : arg)).join(" ");
  console.log(masked(`## ${label}\n$ aletha ${shown}   (cwd: temp repository)`));
  process.stdout.write(masked(out));
  console.log(`exit ${result.status}`);
  return { code: result.status ?? 1, out };
}

/** Fails the drive unless the run exits `exit` and its output holds every text of `includes`. */
function expect(label, args, cwd, { exit, includes }) {
  const { code, out } = run(label, args, cwd);
  const missing = includes.filter((text) => !out.includes(text));
  if (code !== exit || missing.length > 0) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and ${JSON.stringify(includes)}, got exit ${code}; missing ${JSON.stringify(missing)}`,
    );
  }
  console.log("ok\n");
  return out;
}

/** A temp git repository of a reference fixture: one commit on `main`, `origin/main` at it. */
function referenceRepo(name) {
  const dir = makeTempDir();
  cpSync(join(FIXTURES, "reference", name), dir, {
    recursive: true,
    filter: (source) => !UNTRACKED.includes(basename(source)),
  });
  initRepo(dir, [OWNER_MARKER]);
  commit(dir, "base");
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);
  return dir;
}

function commit(dir, message) {
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", message], dir);
}

const initArgs = (name, extra = []) => ["init", "--repo", `acme/${name}`, "--cli", CLI, ...extra];

/** The first run: the detection, one `created:` line per path, and readers that accept the files. */
function driveSetup(name, stack, dir) {
  const created = createdFor(name);
  const boundaries = name === "electron" ? ", dependency-cruiser" : "";
  const { packageManager } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  expect(
    `${name}: init sets the repository up`,
    initArgs(name, ["--harness", ALL_HARNESSES]),
    dir,
    {
      exit: 0,
      includes: [
        `${stack}\npackage manager: pnpm (packageManager ${packageManager})\ntypescript: no\nbuild tools: none\nharness: none\nci: none\n`,
        `${created.map((path) => `created: ${path}\n`).join("")}${HOOK_LINES.map((line) => `${line}\n`).join("")}init: ${created.length} created, 0 updated, 0 kept\nnext:\n1. Install eslint, ${PLUGIN}${boundaries} as dev dependencies`,
        " ratchet update --init --eslint-json .aletha/.cache/ratchet-eslint.json\n",
        " verify lint .agents/skills/verify-<app> --require-verified\n",
        " gate run\n",
      ],
    },
  );
  if (readlinkSync(join(dir, ".claude/skills")) !== "../.agents/skills") {
    throw new DriveFailure(`${name}: .claude/skills is no link to ../.agents/skills`);
  }
  if (existsSync(join(dir, WORKFLOW)) || existsSync(join(dir, "node_modules"))) {
    throw new DriveFailure(`${name}: init wrote a workflow without CI, or installed something`);
  }
  const ratchet = readFileSync(join(dir, "eslint.config.ratchet.mjs"), "utf8");
  if (!ratchet.startsWith('import aletha from "eslint-plugin-aletha";\n')) {
    throw new DriveFailure(`${name}: the ratchet config does not import eslint-plugin-aletha`);
  }
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  if (
    !agents.includes(" ratchet update --eslint-json .aletha/.cache/ratchet-eslint.json`\n") ||
    !agents.includes(
      " ratchet update --eslint-json .aletha/.cache/ratchet-eslint.json --admit-new-rules`\n",
    ) ||
    !agents.includes("only in a change to that config, the root `package.json` or its pnpm,\n")
  ) {
    throw new DriveFailure(
      `${name}: AGENTS.md does not name the update and admit commands and the paths admission needs`,
    );
  }
  expect(`${name}: the written policy is valid`, ["policy", "check", POLICY], dir, {
    exit: 0,
    includes: [`policy ok: ${POLICY}\n`],
  });
  expect(`${name}: the installed skills pass the skills lint`, ["skills", "lint"], dir, {
    exit: 0,
    includes: ["skills ok: 2 skill(s)\n"],
  });
  expectManifest(name, dir, {
    inputs: { cli: CLI, harnesses: ["claude", "omp", "cursor", "codex"], repo: `acme/${name}` },
    templated: [
      POLICY,
      ".aletha/gate.json",
      ...created.filter((path) => path === BOUNDARIES || path === "eslint.config.ratchet.mjs"),
      PR_TEMPLATE,
      "AGENTS.md",
    ],
  });
}

/** `sha256:` and the hex SHA-256 of the file's bytes, as `.aletha/installed.json` records it. */
const hashOnDisk = (dir, path) =>
  `sha256:${createHash("sha256")
    .update(readFileSync(join(dir, path)))
    .digest("hex")}`;

/**
 * Fails the drive unless `.aletha/installed.json` holds the run's `inputs` and an entry for each
 * file of the installed skills and each of `templated`, and nothing else, each entry's `written`
 * and `rendered` the SHA-256 of the file on disk.
 */
function expectManifest(label, dir, { inputs, templated }) {
  const { inputs: recorded, files } = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
  const skills = SKILLS.flatMap((skill) =>
    readdirSync(join(dir, skill), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/")),
  );
  const expected = [...skills, ...templated].sort();
  const paths = Object.keys(files).sort();
  const stale = paths.filter(
    (path) =>
      files[path].written !== hashOnDisk(dir, path) || files[path].rendered !== files[path].written,
  );
  console.log(
    `## ${label}: ${MANIFEST}\ninputs: ${masked(JSON.stringify(recorded))}\nfiles: ${paths.join(", ")}`,
  );
  if (
    JSON.stringify(recorded) !== JSON.stringify(inputs) ||
    paths.join() !== expected.join() ||
    stale.length > 0
  ) {
    throw new DriveFailure(
      `${label}: ${MANIFEST} records ${masked(JSON.stringify(recorded))} and ${paths.join()}; expected ${masked(JSON.stringify(inputs))} and ${expected.join()}, each with the file's hash; wrong hash: ${stale.join()}`,
    );
  }
  console.log("ok: each entry holds the SHA-256 of the file on disk\n");
}

/** The written gate config is accepted: two rows green at once, the map rows red until a skill exists. */
function driveGate(name, dir) {
  expect(
    `${name}: the gate accepts the config; skills, corrections and the rule table are green`,
    ["gate", "run", "--only", "skills,corrections,rule-table"],
    dir,
    {
      exit: 0,
      includes: ["✔ skills\n", "✔ corrections\n", "✔ rule-table\n", "gate: GREEN\n"],
    },
  );
  expect(
    `${name}: feature-map is red with its own fix until a verify skill exists`,
    ["gate", "run", "--only", "feature-map"],
    dir,
    {
      exit: 1,
      includes: [
        "✖ feature-map\n",
        "fix: a repository without a verify-<app> skill has no feature map yet: run the `create-verification-skill` skill in your harness",
        "gate: RED (feature-map)\n",
      ],
    },
  );
  cpSync(join(FIXTURES, VERIFY_SKILL), join(dir, ".agents/skills/verify-ok"), { recursive: true });
  commit(dir, "set up aletha, with a verify skill");
  expect(
    `${name}: with a committed verify skill the map rows are green`,
    ["gate", "run", "--only", "feature-map,map-drift"],
    dir,
    { exit: 0, includes: ["✔ feature-map\n", "✔ map-drift\n", "gate: GREEN\n"] },
  );
}

/** Runs the stop command `init` wrote for Claude Code through the shell, `{}` on stdin. */
function stopHook(label, dir) {
  const settings = JSON.parse(readFileSync(join(dir, SETTINGS), "utf8"));
  const { command } = settings.hooks.Stop.at(-1).hooks[0];
  const result = spawnSync(command, {
    shell: true,
    cwd: dir,
    input: "{}",
    encoding: "utf8",
    env: RUN_ENV,
  });
  if (result.error) throw result.error;
  console.log(masked(`## ${label}\n$ printf '{}' | ${command}`));
  console.log(masked(`${result.stdout}exit ${result.status}`));
  return result;
}

/** The written hook holds a session on a ticket branch while the gate is red, and only there. */
function driveHook(name, dir) {
  const onMain = stopHook(`${name}: on main the written stop hook lets the session end`, dir);
  if (onMain.status !== 0 || onMain.stdout !== "") {
    throw new DriveFailure(`${name}: the stop hook held a session on main`);
  }
  console.log("ok\n");
  const { branchPrefix } = JSON.parse(readFileSync(join(dir, POLICY), "utf8"));
  git(["switch", "-q", "-c", `${branchPrefix}1-probe`], dir);
  const held = stopHook(`${name}: on a ticket branch it holds the session on the red gate`, dir);
  let verdict;
  try {
    verdict = JSON.parse(held.stdout);
  } catch {
    throw new DriveFailure(`${name}: the stop hook printed no JSON verdict: ${held.stdout}`);
  }
  if (
    verdict.decision !== "block" ||
    !/^gate: RED \(.*ratchet.*, evidence\)$/m.test(verdict.reason)
  ) {
    throw new DriveFailure(
      `${name}: expected Claude Code's block verdict naming ratchet and evidence`,
    );
  }
  console.log("ok\n");
  git(["switch", "-q", "main"], dir);
}

/**
 * The written gate config gives exactly the `ratchet` row an `edit` command, and that command
 * judges the edited files with `ratchet check --files`.
 */
function driveEditRows(name, dir) {
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  const rows = checks.filter((check) => check.edit !== undefined);
  const ids = rows.map((check) => check.id);
  console.log(masked(`## ${name}: rows of .aletha/gate.json with an edit\n${ids.join("\n")}`));
  if (ids.join() !== "ratchet" || !rows[0].edit.includes(" ratchet check --files ")) {
    throw new DriveFailure(
      `${name}: expected exactly the ratchet row with an edit running ratchet check --files`,
    );
  }
  console.log("ok\n");
}

/**
 * Every static row of the written gate names the published check run it belongs to, each of the
 * three has a row, and no other row has a group: with a group left out its required check fails.
 */
function driveGroups(name, dir) {
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  const rows = checks
    .filter((check) => check.group !== undefined || check.use !== undefined)
    .map(({ id, group }) => `${id}: ${group}`);
  const expected = [
    "ratchet: guardrails",
    ...(name === "electron" ? ["boundaries: guardrails"] : []),
    "skills: guardrails",
    "corrections: guardrails",
    "rule-table: guardrails",
    "feature-map: feature-map",
    "map-drift: feature-map",
    "evidence: evidence",
  ];
  console.log(`## ${name}: the published check of each static row\n${rows.join("\n")}`);
  if (rows.join() !== expected.join()) {
    throw new DriveFailure(`${name}: expected the groups ${expected.join(", ")}`);
  }
  console.log("ok\n");
}

/**
 * The enforcement table of the written `AGENTS.md` names rows and hooks that exist, and its gate
 * row is red once one of them is gone.
 */
function driveRuleTable(name, dir) {
  const rows = readFileSync(join(dir, "AGENTS.md"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("| "));
  console.log(`## ${name}: the table of AGENTS.md\n${rows.join("\n")}\n`);
  const named = ["gate:ratchet", "gate:rule-table", "gate:evidence", "hook:stop"];
  const missing = named.filter((token) => !rows.some((row) => row.includes(`\`${token}\``)));
  if (missing.length > 0 || rows.some((row) => row.includes("**none**"))) {
    throw new DriveFailure(`${name}: the table lacks ${missing.join(", ")} or marks a rule`);
  }
  const path = join(dir, ".aletha/gate.json");
  const text = readFileSync(path, "utf8");
  const config = JSON.parse(text);
  const checks = config.checks.filter(({ id }) => id !== "evidence");
  writeFileSync(path, JSON.stringify({ ...config, checks }));
  expect(
    `${name}: rule-table is red once a rule's enforcer is gone`,
    ["gate", "run", "--only", "rule-table"],
    dir,
    { exit: 1, includes: ["**none** `gate:evidence`", " correct table --write"] },
  );
  writeFileSync(path, text);
}

/** A pull-request template of the repository's own, at another place GitHub reads, stays the only one. */
function driveOwnTemplate() {
  const dir = referenceRepo("next");
  const own = "docs/PULL_REQUEST_TEMPLATE.md";
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, own), "## Why\n");
  expect("a pull-request template of the repository's own is kept", initArgs("next"), dir, {
    exit: 0,
    includes: [`kept: ${own}\n`, "evidence summary"],
  });
  if (existsSync(join(dir, PR_TEMPLATE)) || readFileSync(join(dir, own), "utf8") !== "## Why\n") {
    throw new DriveFailure("init wrote a second pull-request template or changed the first");
  }
}

/**
 * Both hook files of the harnesses with an edit hook hold the stop and the edit command, and the
 * written Claude Code edit command runs: exit 0 and silent for `package.json`, which the `ratchet`
 * row's `edit` leaves out because the ratchet config judges no JSON file.
 */
function driveEditHooks(name, dir) {
  const { hooks } = JSON.parse(readFileSync(join(dir, SETTINGS), "utf8"));
  const group = hooks.PostToolUse?.at(-1);
  const command = group?.hooks?.[0]?.command;
  const module = readFileSync(join(dir, OMP_HOOK), "utf8");
  const lines = [
    `${SETTINGS} Stop: ${hooks.Stop?.at(-1)?.hooks?.[0]?.command}`,
    `${SETTINGS} PostToolUse (${group?.matcher}, timeout ${group?.hooks?.[0]?.timeout}): ${command}`,
    ...module.split("\n").filter((line) => /^const (STOP|EDIT)_COMMAND = /.test(line)),
  ];
  console.log(
    masked(`## ${name}: both hook files hold the stop and the edit hook\n${lines.join("\n")}`),
  );
  const expected = [
    `${SETTINGS} Stop: ${CLI} hook stop --harness claude`,
    `${SETTINGS} PostToolUse (Write|Edit|MultiEdit|NotebookEdit, timeout 30): ${CLI} hook edit --harness claude`,
    `const STOP_COMMAND = ${JSON.stringify(`${CLI} hook stop --harness omp`)};`,
    `const EDIT_COMMAND = ${JSON.stringify(`${CLI} hook edit --harness omp`)};`,
  ];
  if (lines.join("\n") !== expected.join("\n") || !module.includes('pi.on("tool_result"')) {
    throw new DriveFailure(`${name}: the hook files lack the stop or the edit hook`);
  }
  const payload = JSON.stringify({
    hook_event_name: "PostToolUse",
    tool_name: "Write",
    tool_input: { file_path: join(dir, "package.json") },
    tool_response: { success: true },
  });
  const ran = spawnSync(command, {
    shell: true,
    cwd: dir,
    input: payload,
    encoding: "utf8",
    env: RUN_ENV,
  });
  if (ran.error) throw ran.error;
  console.log(
    masked(
      `$ <PostToolUse payload for package.json> | ${command}\n${ran.stdout}${ran.stderr}exit ${ran.status}`,
    ),
  );
  if (ran.status !== 0 || ran.stdout !== "" || ran.stderr !== "") {
    throw new DriveFailure(
      `${name}: the edit hook did not exit 0 silently for a file the ratchet config does not judge`,
    );
  }
  console.log("ok\n");
  expectStartHooks(name, dir);
}

/**
 * Claude Code's file and the omp module hold the session-start hook, with or without an edit hook
 * (#733): a `SessionStart` group without a matcher (timeout 30) running `hook start --harness
 * claude`, and the omp module's `START_COMMAND` with its `session_start` and `session_switch`
 * handlers.
 */
function expectStartHooks(name, dir, cli = CLI) {
  const { hooks } = JSON.parse(readFileSync(join(dir, SETTINGS), "utf8"));
  const group = hooks.SessionStart?.at(-1);
  const handler = group?.hooks?.[0];
  const module = readFileSync(join(dir, OMP_HOOK), "utf8").split("\n");
  const lines = [
    `${SETTINGS} SessionStart (matcher ${group?.matcher ?? "none"}, timeout ${handler?.timeout}): ${handler?.command}`,
    ...module.filter((line) => line.startsWith("const START_COMMAND = ")),
    ...module.filter((line) => /^ {2}pi\.on\("session_(start|switch)"/.test(line)),
  ];
  console.log(masked(`## ${name}: both hook files hold the start hook\n${lines.join("\n")}`));
  const expected = [
    `${SETTINGS} SessionStart (matcher none, timeout 30): ${cli} hook start --harness claude`,
    `const START_COMMAND = ${JSON.stringify(`${cli} hook start --harness omp`)};`,
    '  pi.on("session_start", (_event, ctx) => {',
    '  pi.on("session_switch", (_event, ctx) => {',
  ];
  if (lines.join("\n") !== expected.join("\n")) {
    throw new DriveFailure(`${name}: the hook files lack the session-start hook`);
  }
  console.log("ok\n");
}

/** Add stacks to the actual Vite + React manifest; check both the CLI and the written rules. */
function driveStackPresets(extra, stacks, presets) {
  const dir = referenceRepo("vite-react");
  const path = join(dir, "package.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  Object.assign(manifest.dependencies, extra);
  writeFileSync(path, JSON.stringify(manifest));
  const line = `stack: ${stacks}\n`;
  expect("init detect names every matching stack", ["init", "detect"], dir, {
    exit: 0,
    includes: [line],
  });
  expect("init writes the union of matching presets", initArgs("mixed"), dir, {
    exit: 0,
    includes: [line, "created: eslint.config.ratchet.mjs\n"],
  });
  const config = readFileSync(join(dir, "eslint.config.ratchet.mjs"), "utf8");
  const actual = Array.from(config.matchAll(/aletha\.configs\.(\w+)\.rules/g), (match) => match[1]);
  console.log(`eslint.config.ratchet.mjs: ${actual.join(", ")}\n`);
  if (actual.join(", ") !== presets) throw new DriveFailure(`expected presets: ${presets}`);
}

function driveAngular() {
  const dir = makeTempDir();
  cpSync(join(FIXTURES, "reference/angular/package.json"), join(dir, "package.json"));
  expect(
    "Angular: install both template packages before creating the baseline",
    initArgs("angular"),
    dir,
    {
      exit: 0,
      includes: [
        "stack: angular (dependency @angular/core)",
        `Install eslint, ${PLUGIN}, typescript-eslint, @angular-eslint/template-parser, @angular-eslint/eslint-plugin-template as dev dependencies`,
      ],
    },
  );
  const config = readFileSync(join(dir, "eslint.config.ratchet.mjs"), "utf8");
  for (const part of ["aletha.configs.angular.rules", "extract-inline-html", "**/*.html"]) {
    if (!config.includes(part)) throw new DriveFailure(`Angular: missing ${part} in the config`);
  }
  if (!ratchetRow(dir).edit.includes("*.html")) {
    throw new DriveFailure("Angular: the edit command skips external templates");
  }
}

function driveVue(name, fixture, stack) {
  const dir = makeTempDir();
  cpSync(join(FIXTURES, fixture, "package.json"), join(dir, "package.json"));
  expect(
    `${name}: install the component parser before creating the baseline`,
    initArgs(name),
    dir,
    {
      exit: 0,
      includes: [
        `stack: ${stack}\n`,
        `Install eslint, ${PLUGIN}, vue-eslint-parser as dev dependencies`,
      ],
    },
  );
  const config = readFileSync(join(dir, "eslint.config.ratchet.mjs"), "utf8");
  for (const part of ["aletha.configs.vue.rules", 'from "vue-eslint-parser"', "**/*.vue"]) {
    if (!config.includes(part)) throw new DriveFailure(`${name}: missing ${part} in the config`);
  }
  if (!ratchetRow(dir).edit.includes("*.vue")) {
    throw new DriveFailure(`${name}: the edit command skips single-file components`);
  }
}

function driveReference(name, stack) {
  const dir = referenceRepo(name);
  driveSetup(name, stack, dir);
  driveGate(name, dir);
  driveHook(name, dir);
  driveEditHooks(name, dir);
  driveEditRows(name, dir);
  driveGroups(name, dir);
  driveRuleTable(name, dir);
  expect(
    `${name}: a second run changes nothing`,
    initArgs(name, ["--harness", ALL_HARNESSES]),
    dir,
    {
      exit: 0,
      includes: [
        `init: 0 created, 0 updated, ${createdFor(name).length} kept\nnext:\n`,
        " verify lint .agents/skills/verify-ok --require-verified\n",
      ],
    },
  );
  git(["diff", "--exit-code", "--quiet"], dir);
}

/** A repository that has an `AGENTS.md`, a Claude Code hook file and a workflow already. */
function driveExisting() {
  const dir = referenceRepo("next");
  const ours = "# Ours\n\nBe kind.\n";
  writeFileSync(join(dir, "AGENTS.md"), ours);
  mkdirSync(join(dir, ".claude"));
  cpSync(join(FIXTURES, HOOKS), join(dir, SETTINGS));
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, ".github/workflows/ci.yml"), "");
  expect(
    "existing files: AGENTS.md is kept, the hook file merged, the workflow written",
    initArgs("next"),
    dir,
    {
      exit: 0,
      includes: [
        "harness: claude (.claude)\nci: github-actions (.github/workflows/ci.yml)\n",
        `updated: ${SETTINGS}\n`,
        `created: ${WORKFLOW}\n`,
        "kept: AGENTS.md\n",
        "init: 11 created, 1 updated, 1 kept\n",
        "AGENTS.md is yours and was not touched. Add this to it:\n\n   ## The gate\n",
        `save this workflow as .github/workflows/aletha-metrics.yml:\n   ${CLI} metrics workflow --cli '${CLI}' --install '${INSTALL}'\n`,
      ],
    },
  );
  const { hooks } = JSON.parse(readFileSync(join(dir, SETTINGS), "utf8"));
  const commands = hooks.Stop.map((group) => group.hooks[0].command);
  const expected = ["node scripts/notify.mjs", `${CLI} hook stop --harness claude`];
  const edit = hooks.PostToolUse?.map((group) => group.hooks[0].command) ?? [];
  if (
    readFileSync(join(dir, "AGENTS.md"), "utf8") !== ours ||
    commands.join() !== expected.join() ||
    hooks.PreToolUse?.length !== 1 ||
    edit.join() !== `${CLI} hook edit --harness claude`
  ) {
    throw new DriveFailure(
      "existing files: AGENTS.md changed, the hook file lost a hook, or it has no edit hook",
    );
  }
  const rendered = run(
    "the written workflow is what gate workflow renders for the same command lines",
    ["gate", "workflow", "--cli", CLI, "--install", INSTALL],
    dir,
  );
  if (rendered.code !== 0 || rendered.out !== readFileSync(join(dir, WORKFLOW), "utf8")) {
    throw new DriveFailure(`${WORKFLOW} differs from the output of gate workflow`);
  }
  console.log("ok\n");
  driveManifestRuns(dir);
}

/**
 * On the repository of `driveExisting`: the manifest has no entry for the kept `AGENTS.md`; a run
 * that adds a harness reports it `updated` with the harness added and no new entry; a manifest
 * that is not JSON or holds an `md5:` hash stops the run with nothing written.
 */
function driveManifestRuns(dir) {
  const templated = [
    POLICY,
    ".aletha/gate.json",
    "eslint.config.ratchet.mjs",
    WORKFLOW,
    PR_TEMPLATE,
  ];
  const inputs = { cli: CLI, harnesses: ["claude"], repo: "acme/next" };
  expectManifest("existing files", dir, { inputs, templated });
  expect(
    "one more harness: its hook file created, the manifest updated",
    initArgs("next", ["--harness", "claude,cursor"]),
    dir,
    {
      exit: 0,
      includes: [
        "created: .cursor/hooks.json\n",
        `updated: ${MANIFEST}\n`,
        "init: 1 created, 1 updated, ",
      ],
    },
  );
  expectManifest("one more harness", dir, {
    inputs: { ...inputs, harnesses: ["claude", "cursor"] },
    templated,
  });
  const md5 = readFileSync(join(dir, MANIFEST), "utf8").replace(/"sha256:[0-9a-f]{64}"/, '"md5:0"');
  for (const [label, text, issue] of [
    ["is not JSON", "{ not json", "(root): not JSON: "],
    ["holds an md5: hash", md5, `files[".agents/skills/correct/SKILL.md"].`],
  ]) {
    writeFileSync(join(dir, MANIFEST), text);
    const before = listing(dir);
    const out = expect(`a manifest that ${label} stops the run`, initArgs("next"), dir, {
      exit: 1,
      includes: [`init: ${MANIFEST}: ${issue}`, "init: nothing was written\n"],
    });
    const line = out.split("\n").find((entry) => entry.startsWith(`init: ${MANIFEST}: `));
    if (
      !line?.endsWith("; correct the file or move it away, then run again") ||
      listing(dir) !== before ||
      readFileSync(join(dir, MANIFEST), "utf8") !== text
    ) {
      throw new DriveFailure(`a manifest that ${label}: no fix named, or something was written`);
    }
  }
}

/** Every path below `dir` but `.git`: what a refused run leaves as it was. */
const listing = (dir) =>
  readdirSync(dir, { recursive: true })
    .filter((path) => !path.startsWith(".git/"))
    .sort()
    .join("\n");

/** One refusal anywhere leaves everything unwritten, inside the repository and outside it. */
function driveRefusals() {
  const dir = referenceRepo("electron");
  const elsewhere = makeTempDir();
  symlinkSync(elsewhere, join(dir, ".claude"));
  mkdirSync(join(dir, ".cursor"));
  writeFileSync(join(dir, ".cursor/hooks.json"), "[]\n");
  const before = [listing(dir), listing(elsewhere)];
  expect(
    "a symlinked .claude and a hook file that is no object: every refusal, nothing written",
    initArgs("electron", ["--harness", "claude,cursor"]),
    dir,
    {
      exit: 1,
      includes: [
        "init: .claude/skills: .claude is a symlink: init writes only below real folders of the root",
        "init: .claude/settings.json: .claude is a symlink: ",
        "init: .cursor/hooks.json: holds an array, not a JSON object; make it an object such as {} or delete it, then run again\n",
        "init: nothing was written\n",
      ],
    },
  );
  if ([listing(dir), listing(elsewhere)].join("\n") !== before.join("\n")) {
    throw new DriveFailure("the refused run wrote something");
  }
  const bare = makeTempDir();
  expect(
    "a folder with no manifest is refused, naming every manifest init sets up",
    ["init", "--repo", "acme/x"],
    bare,
    {
      exit: 1,
      includes: [
        "init: no manifest init knows at the root: init reads package.json, pom.xml, ",
        "Cargo.toml, pyproject.toml, requirements.txt, composer.json, go.mod and go.work; run it in the folder that holds one\n",
      ],
    },
  );
  const noRemote = referenceRepo("vite-react");
  expect("without --repo and without a remote it names the flag", ["init"], noRemote, {
    exit: 1,
    includes: [`init: ${POLICY}: `, "pass --repo <owner>/<repo>\n", "init: nothing was written\n"],
  });
  git(["remote", "add", "origin", "git@github.com:acme/shop.git"], noRemote);
  expect("the remote origin names the repository", ["init"], noRemote, {
    exit: 0,
    includes: [`created: ${POLICY}\n`],
  });
  const { board } = JSON.parse(readFileSync(join(noRemote, POLICY), "utf8"));
  if (board.repo !== "acme/shop") throw new DriveFailure(`board.repo is ${board.repo}`);
}

const CARGO_DETECTION =
  "stack: none (no package.json)\npackage manager: none (no package.json)\ntypescript: no\nbuild tools: cargo (Cargo.toml)\nharness: none\n";
const CARGO_CREATED = [
  ...SKILLS,
  ".claude/skills",
  SETTINGS,
  ".codex/hooks.json",
  OMP_HOOK,
  POLICY,
  ".aletha/gate.json",
  ".aletha/corrections.jsonl",
  ".aletha/ratchet/clippy.toml",
  WORKFLOW,
  PR_TEMPLATE,
  "AGENTS.md",
  ".gitignore",
  MANIFEST,
];

/** What `init` writes as the CLI on a root without package.json: this checkout's npm release. */
const PINNED = `npx --yes aletha@${version}`;

/** Where the `aletha-rules` step of a root with a build tool writes its log. */
const OWN_RULES = ".aletha/.cache/ratchet-aletha-rules";

const CLIPPY_CONFIG = ".aletha/ratchet/clippy.toml";
const CLIPPY_REPORTS = ".aletha/.cache/ratchet-clippy";
/** The clippy step as the `ratchet-exec` row runs it, with `--locked` when the root has Cargo.lock. */
function clippyStep(locked) {
  return `rm -rf ${CLIPPY_REPORTS} && mkdir -p ${CLIPPY_REPORTS} && ( CLIPPY_CONF_DIR=.aletha/ratchet cargo clippy${locked ? " --locked" : ""} --workspace --all-targets --message-format=json -- --cap-lints warn --force-warn clippy::cognitive_complexity --force-warn clippy::too_many_arguments --force-warn clippy::too_many_lines --force-warn clippy::excessive_nesting > ${CLIPPY_REPORTS}/clippy.json && clippy-sarif --input ${CLIPPY_REPORTS}/clippy.json --output ${CLIPPY_REPORTS}/clippy.sarif )`;
}
/** What both ratchet rows of a Cargo root admit new rules on. */
const CARGO_ADMISSION =
  "--admit-new-rules-if-changed .aletha/ratchet ':(glob)**/Cargo.toml' .cargo/config.toml rust-toolchain.toml rust-toolchain .aletha/gate.json";
/** The `ratchet-exec` row of a Cargo root with the CLI `cli`: clippy, then its judgement. */
function clippyExecRow(cli, locked) {
  return `ratchet-exec=${clippyStep(locked)} && ${cli} ratchet check --sarif ${CLIPPY_REPORTS}/*.sarif --base refs/remotes/origin/main ${CARGO_ADMISSION}`;
}
const CLIPPY_INSTALL =
  'clippy with a `rust-toolchain.toml` that pins the toolchain with clippy (`channel = "<version>"`, `components = ["clippy"]`) and `cargo install --locked clippy-sarif@<version>` on every machine and runner that runs the gate (no file of the repository pins clippy-sarif)';
const CLIPPY_SETTINGS = [
  "cognitive-complexity-threshold = 10",
  "too-many-arguments-threshold = 4",
  "too-many-lines-threshold = 60",
  "excessive-nesting-threshold = 4",
];
const PHPMD_CONFIG = ".aletha/ratchet/phpmd.yml";
const PHPMD_REPORTS = ".aletha/.cache/ratchet-phpmd";
/** The folders the PHPMD step skips: node_modules anywhere, vendor/ and build output at the root. */
const PHPMD_EXCLUDES = [
  "node_modules/*",
  ...["vendor", "dist", "build", "out", ".next", ".angular", ".nuxt", ".output", ".vinxi"],
  ...["coverage", ".aletha"],
]
  .map((folder, index) => (index === 0 ? folder : `$root/${folder}/*`))
  .map((pattern) => `--exclude "${pattern}"`)
  .join(" ");
/** The PHPMD step as the `ratchet-exec` row of a Composer root runs it. */
const PHPMD_STEP = `rm -rf ${PHPMD_REPORTS} && mkdir -p ${PHPMD_REPORTS} && ( root=$(pwd -P) && if printf '%s' "$root" | grep -Eiq '/(\\.git|\\.svn|cvs|\\.bzr|\\.hg|sccs)'; then echo "phpmd would skip every file: a folder of $root starts with .git, .svn, CVS, .bzr, .hg or SCCS" >&2; exit 1; fi && set -- && if node -e 'process.exit("symfony/framework-bundle" in require("./composer.json").require ? 0 : 1)' 2> /dev/null; then set -- --exclude "$root/var/*" --exclude "$root/config/reference.php"; fi && cd .aletha/ratchet && { GITHUB_ACTIONS=false "$root/vendor/bin/phpmd" analyze --ruleset phpmd.yml --strict --quiet --ignore-violations-on-exit ${PHPMD_EXCLUDES} "$@" --reportfile-sarif "$root/${PHPMD_REPORTS}/phpmd.sarif" --reportfile-text "$root/${PHPMD_REPORTS}/phpmd.txt" "$root" || { status=$?; awk 'index($0, "\\t-\\t")' "$root/${PHPMD_REPORTS}/phpmd.txt" >&2; exit "$status"; }; } )`;
/** What both ratchet rows of a Composer root admit new rules on. */
const COMPOSER_ADMISSION =
  "--admit-new-rules-if-changed .aletha/ratchet composer.json composer.lock .aletha/gate.json";
/** The `ratchet-exec` row of a Composer root with the CLI `cli`: PHPMD, then its judgement. */
function phpmdExecRow(cli) {
  return `ratchet-exec=${PHPMD_STEP} && ${cli} ratchet check --sarif ${PHPMD_REPORTS}/*.sarif --base refs/remotes/origin/main ${COMPOSER_ADMISSION}`;
}
const PHPMD_INSTALL =
  "phpmd with `composer require --dev phpmd/phpmd:^3` (pinned in `composer.lock`)";
const PHPMD_SETTINGS = [
  "  - ref: rulesets/codesize.xml/CyclomaticComplexity",
  "      maximum: 10",
  "  - ref: rulesets/codesize.xml/ExcessiveParameterList",
  "      maximum: 4",
  "  - ref: rulesets/codesize.xml/ExcessiveMethodLength",
  "      maximum: 60",
  "  - ref: rulesets/codesize.xml/ExcessiveClassLength",
  "      maximum: 400",
  "      ignore-whitespace: true",
];

/**
 * Fails the drive unless the Cargo root `dir` has the rows of the clippy preset: the cargo row, a
 * `ratchet-exec` row that runs clippy into SARIF and judges it, a `ratchet` row that runs only
 * Aletha's own rules (`aletha-rules`, #821), both with the pinned CLI and admitting new rules on
 * clippy's paths and `.aletha/gate.json`, then the built-ins; and the clippy config with the
 * four thresholds.
 */
function expectCargoRows(dir) {
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  const rows = checks.map(({ id, run }) => (run === undefined ? id : `${id}=${run}`)).join(", ");
  console.log(`## Cargo root: rows of .aletha/gate.json\n${rows}`);
  const ratchet = `${ownRulesStep(PINNED)} && ${PINNED} ratchet check --sarif ${OWN_RULES}/*.sarif --base refs/remotes/origin/main ${CARGO_ADMISSION}`;
  const expected = `cargo-test=cargo test --locked, ${clippyExecRow(PINNED, true)}, ratchet=${ratchet}, skills, corrections, rule-table, feature-map, map-drift, evidence`;
  if (rows !== expected) throw new DriveFailure(`Cargo root: unexpected rows ${rows}`);
  const exec = checks.find((check) => check.id === "ratchet-exec");
  if ("phase" in exec || !exec.fix.includes(`install its tool (${CLIPPY_INSTALL})`)) {
    throw new DriveFailure(
      "the Cargo root's ratchet-exec row is not phase exec or lacks the install",
    );
  }
  const config = readFileSync(join(dir, CLIPPY_CONFIG), "utf8");
  console.log(`## ${CLIPPY_CONFIG}\n${config}`);
  const missing = CLIPPY_SETTINGS.filter((line) => !config.split("\n").includes(line));
  if (missing.length > 0) throw new DriveFailure(`${CLIPPY_CONFIG} lacks ${missing.join(", ")}`);
}

/**
 * Fails the drive unless `dir` holds no ESLint ratchet config and `text` (the next steps and
 * `AGENTS.md`) names no ESLint, but the clippy install before the baseline of clippy and Aletha's
 * own rules, and clippy and `aletha` with clippy's paths and `.aletha/gate.json` as what admits a
 * new rule.
 */
function expectClippyText(label, dir, text) {
  const named = text.match(/eslint/i);
  if (existsSync(join(dir, "eslint.config.ratchet.mjs")) || named !== null) {
    throw new DriveFailure(`${label}: expected no ESLint, found ${named?.[0] ?? "its config"}`);
  }
  const lines = [
    `1. Install ${CLIPPY_INSTALL} (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n`,
    `   ${clippyStep(true)} && ${ownRulesStep(PINNED)} && ${PINNED} ratchet update --init --sarif ${CLIPPY_REPORTS}/*.sarif ${OWN_RULES}/*.sarif\n`,
    `- After upgrading clippy or aletha or turning a rule on in \`${CLIPPY_CONFIG}\`,\n`,
    "`.cargo/config.toml`, `rust-toolchain.toml`, `rust-toolchain` or `.aletha/gate.json`;\n",
  ];
  for (const line of lines) {
    if (!text.includes(line)) throw new DriveFailure(`${label}: the text does not name ${line}`);
  }
}

/**
 * A Cargo root (with `Cargo.lock`) without package.json: a bad `--repo` is refused after its six
 * detection lines, nothing written. Without `--cli` it is set up with this aletha's npm release
 * pinned as the CLI: the cargo row, the clippy preset's config and `ratchet-exec` row, the ratchet
 * over Aletha's own rules and the built-ins, a workflow with the Rust toolchain and no npm
 * install; a second run keeps every path.
 */
function driveCargoRoot() {
  const dir = makeTempDir();
  cpSync(join(FIXTURES, CARGO), dir, { recursive: true });
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, ".github/workflows/ci.yml"), "");
  writeFileSync(join(dir, "Cargo.lock"), "version = 4\n");
  const before = listing(dir);
  const args = ["init", "--repo", "acme/crate", "--harness", "claude,codex,omp"];
  expect(
    "a --repo that is no <owner>/<repo>: the detection, the option's line, nothing written",
    ["init", "--repo", "crate", "--cli", CLI],
    dir,
    {
      exit: 1,
      includes: [
        CARGO_DETECTION,
        "init: --repo: must be <owner>/<repo>, the repository's name on GitHub\ninit: nothing was written\n",
      ],
    },
  );
  if (listing(dir) !== before) throw new DriveFailure("the refused --repo run wrote something");
  const out = expect("without --cli the Cargo root is set up, pinning this release", args, dir, {
    exit: 0,
    includes: [
      CARGO_DETECTION,
      `${CARGO_CREATED.map((path) => `created: ${path}`).join("\n")}\n`,
      "init: 15 created, 0 updated, 0 kept\n",
      "hooks: claude: stop hook in .claude/settings.json; no edit hook: no row of the gate takes edited files\n",
      "hooks: omp: stop hook in .omp/hooks/pre/aletha.ts; no edit hook: no row of the gate takes edited files\n",
    ],
  });
  expectCargoRows(dir);
  expectCargoWorkflow(dir, PINNED);
  const settings = readFileSync(join(dir, SETTINGS), "utf8");
  if (!settings.includes(`${PINNED} hook stop --harness claude`)) {
    throw new DriveFailure(`Claude Code's stop hook does not run ${PINNED}`);
  }
  console.log(`ok: ${SETTINGS} runs ${PINNED} hook stop --harness claude\n`);
  if (settings.includes("hook edit")) {
    throw new DriveFailure("Claude Code got an edit hook that runs no row");
  }
  if (/EDIT_COMMAND|hook edit|tool_result/.test(readFileSync(join(dir, OMP_HOOK), "utf8"))) {
    throw new DriveFailure("the omp module got an edit handler that runs no row");
  }
  expectStartHooks("Cargo root", dir, PINNED);
  expectManifest("Cargo root", dir, {
    inputs: { cli: PINNED, harnesses: ["claude", "omp", "codex"], repo: "acme/crate" },
    templated: [POLICY, ".aletha/gate.json", CLIPPY_CONFIG, WORKFLOW, PR_TEMPLATE, "AGENTS.md"],
  });
  expectClippyText(
    "Cargo root",
    dir,
    `${out.slice(out.indexOf("next:"))}${readFileSync(join(dir, "AGENTS.md"), "utf8")}`,
  );
  console.log(
    "ok: no ESLint config, no edit hook; the clippy install, the baseline of clippy and aletha-rules and their admission paths named\n",
  );
  expect(
    "the gate accepts the config; skills and corrections are green",
    ["gate", "run", "--only", "skills,corrections"],
    dir,
    {
      exit: 0,
      includes: ["gate: GREEN\n"],
    },
  );
  expect("a second run keeps every path", args, dir, {
    exit: 0,
    includes: ["init: 0 created, 0 updated, 15 kept\n"],
  });
}

/**
 * The workflow of the Cargo root: the Rust toolchain set up and `cargo fetch --locked` in `pr/`,
 * no npm install, and the same text as `gate workflow --root .` prints there.
 */
function expectCargoWorkflow(dir, cli) {
  const workflow = readFileSync(join(dir, WORKFLOW), "utf8");
  const fetch =
    "- name: Install pr/ (cargo)\n        working-directory: pr\n        run: cargo fetch --locked\n";
  if (
    !workflow.includes("uses: actions-rust-lang/setup-rust-toolchain@") ||
    !workflow.includes(fetch)
  ) {
    throw new DriveFailure("the Cargo root's workflow does not set up Rust or fetch its crates");
  }
  if (/Install base\/|npm (?:ci|install)|corepack/.test(workflow)) {
    throw new DriveFailure("the Cargo root's workflow installs npm dependencies");
  }
  const rendered = run(
    "the Cargo root's workflow is what gate workflow --root . renders there",
    ["gate", "workflow", "--cli", cli, "--root", "."],
    dir,
  );
  if (rendered.code !== 0 || rendered.out !== workflow) {
    throw new DriveFailure(`${WORKFLOW} differs from the output of gate workflow --root .`);
  }
  console.log("ok: Rust set up, crates fetched, no npm install\n");
}

const CHECKSTYLE_CONFIG = ".aletha/ratchet/checkstyle.xml";
const CHECKSTYLE_REPORTS = ".aletha/.cache/ratchet-checkstyle";
const SPOTBUGS_REPORTS = ".aletha/.cache/ratchet-spotbugs";
const JAVA_LOGS = `${CHECKSTYLE_REPORTS}/*.sarif ${SPOTBUGS_REPORTS}/*.sarif`;

/** The `ratchet-exec` row of a Java root holds every one of `required`; the static row no Java tool. */
function javaRow(dir, command, required) {
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  const exec = checks.find((check) => check.id === "ratchet-exec");
  const missing = required.filter((part) => !exec?.run.includes(part));
  if (!exec || "phase" in exec || missing.length > 0) {
    throw new DriveFailure(
      `the exec row with ${command} lacks ${missing.join(" and ")}: ${exec?.run}`,
    );
  }
  if (/checkstyle|spotbugs|mvn|gradle/.test(ratchetRow(dir).run)) {
    throw new DriveFailure("the static row runs a Java build tool or reads its logs");
  }
  return `ratchet-exec=${exec.run}`;
}

/** Check the exec row at Maven-only and mixed roots, including the wrapper and reactor paths. */
function mavenRow(dir, command) {
  return javaRow(dir, command, [
    `rm -rf ${CHECKSTYLE_REPORTS} && mkdir -p ${CHECKSTYLE_REPORTS} && ( cd -P . && trace=$(${command} -B -q -T1 `,
    "org.codehaus.mojo:build-helper-maven-plugin:3.9.0:add-source '-Dsources=${project.build.testSourceDirectory}'",
    "-Dorg.slf4j.simpleLogger.log.org.apache.maven.plugin.internal.DefaultMavenPluginManager=debug",
    "Checkstyle: incomplete reactor or POM override",
    "'-Dcheckstyle.includes=**/*.java'",
    "overridden source selection",
    "org.apache.maven.plugins:maven-checkstyle-plugin:3.6.0:check",
    "'-Dcheckstyle.config.location=${maven.multiModuleProjectDirectory}/.aletha/ratchet/checkstyle.xml'",
    "-Dcheckstyle.output.format=sarif -Dcheckstyle.failOnViolation=false",
    "-Dcheckstyle.consoleOutput=false",
    "'-Dcheckstyle.output.file=${maven.multiModuleProjectDirectory}/.aletha/.cache/ratchet-checkstyle/checkstyle-${project.groupId}@${project.artifactId}@${project.version}.sarif'",
    `) && rm -rf ${SPOTBUGS_REPORTS} && mkdir -p ${SPOTBUGS_REPORTS} && ( cd -P . && trace=$(${command} -B -q -T1 compile org.codehaus.mojo:build-helper-maven-plugin:3.9.0:add-source '-Dsources=\${project.build.sourceDirectory}' com.github.spotbugs:spotbugs-maven-plugin:4.10.5.0:spotbugs `,
    "-Dspotbugs.sarifOutput=true -Dspotbugs.addSourceDirs=true",
    `'-Dspotbugs.sarifOutputDirectory=\${maven.multiModuleProjectDirectory}/${SPOTBUGS_REPORTS}/'`,
    "SpotBugs: incomplete reactor or POM override",
    `) && ${CLI} ratchet check --sarif ${JAVA_LOGS} --base refs/remotes/origin/main `,
    ".aletha/ratchet .aletha/gate.json pom.xml",
  ]);
}

/**
 * A Gradle root: both init scripts beside the Checkstyle config, both steps with `gradle`, or with
 * `./gradlew` when the root has it, and the build script as it was.
 */
function driveGradleRoot(files, command) {
  const dir = makeTempDir();
  const build = "plugins { id 'java' }\n";
  writeFileSync(join(dir, "build.gradle"), build);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  const scripts = ["checkstyle", "spotbugs"].map((id) => `.aletha/ratchet/${id}.init.gradle`);
  expect(`Gradle with ${command}: two init scripts, nothing to install`, initArgs("gradle"), dir, {
    exit: 0,
    includes: [
      "build tools: gradle (build.gradle)\n",
      ...[CHECKSTYLE_CONFIG, ...scripts].map((path) => `created: ${path}\n`),
      "1. Create the baseline and commit .aletha/baseline.json:\n",
      `&& ${CLI} ratchet update --init --sarif ${JAVA_LOGS} ${OWN_RULES}/*.sarif`,
    ],
  });
  const step = (id, task, folder) =>
    `( cd -P . && ${command} -q --no-configuration-cache --no-configure-on-demand --init-script .aletha/ratchet/${id}.init.gradle -Daletha.reports=${folder}/ :${task} && awk `;
  expectGateRows(`Gradle with ${command}`, dir, [
    `gradle-check=${command} check`,
    javaRow(dir, command, [
      step("checkstyle", "alethaCheckstyle", CHECKSTYLE_REPORTS),
      "Checkstyle: incomplete Gradle run",
      step("spotbugs", "alethaSpotbugs", SPOTBUGS_REPORTS),
      "SpotBugs: incomplete Gradle run",
      `) && ${CLI} ratchet check --sarif ${JAVA_LOGS} --base refs/remotes/origin/main --admit-new-rules-if-changed .aletha/ratchet .aletha/gate.json`,
    ]),
    "ratchet (static)",
  ]);
  for (const path of scripts) {
    console.log(`## ${path}\n${readFileSync(join(dir, path), "utf8")}`);
  }
  if (readFileSync(join(dir, "build.gradle"), "utf8") !== build) {
    throw new DriveFailure("init changed build.gradle");
  }
}

/** Maven comes first in the table: a root with both runs Maven's steps and gets no init script. */
function driveMavenAndGradle() {
  const dir = mixedRepo({ "build.gradle": "", gradlew: "#!/bin/sh\n" });
  expect("Maven and Gradle: each step once, by Maven", initArgs("both"), dir, {
    exit: 0,
    includes: [
      "build tools: gradle, maven (build.gradle, pom.xml)",
      `created: ${CHECKSTYLE_CONFIG}\n`,
    ],
  });
  if (existsSync(join(dir, ".aletha/ratchet/checkstyle.init.gradle"))) {
    throw new DriveFailure("the root with Maven and Gradle got a Gradle init script");
  }
  expectGateRows("Maven and Gradle", dir, [
    "gradle-check=./gradlew check",
    "maven-verify=mvn -B verify",
    mavenRow(dir, "mvn"),
    "ratchet (static)",
  ]);
}

function driveMavenRoot() {
  const dir = makeTempDir();
  cpSync(join(FIXTURES, MIXED, "pom.xml"), join(dir, "pom.xml"));
  expect("Maven only: Checkstyle and SpotBugs with no separate install", initArgs("maven"), dir, {
    exit: 0,
    includes: [
      `created: ${CHECKSTYLE_CONFIG}\n`,
      "1. Create the baseline and commit .aletha/baseline.json:\n",
      `&& ${ownRulesStep(CLI)} && ${CLI} ratchet update --init --sarif ${JAVA_LOGS} ${OWN_RULES}/*.sarif`,
    ],
  });
  expectGateRows("Maven only", dir, [
    "maven-verify=mvn -B verify",
    mavenRow(dir, "mvn"),
    "ratchet (static)",
  ]);
  const staticRun = `${ownRulesStep(CLI)} && ${CLI} ratchet check --sarif ${OWN_RULES}/*.sarif --base refs/remotes/origin/main --admit-new-rules-if-changed .aletha/ratchet .aletha/gate.json pom.xml`;
  if (ratchetRow(dir).run !== staticRun) throw new DriveFailure("expected Aletha's rules alone");
  const config = readFileSync(join(dir, CHECKSTYLE_CONFIG), "utf8");
  console.log(`## ${CHECKSTYLE_CONFIG}\n${config}`);
  for (const name of [
    "FileLength",
    "CyclomaticComplexity",
    "NestedIfDepth",
    "NestedForDepth",
    "NestedTryDepth",
    "MethodLength",
    "ParameterNumber",
  ]) {
    if (!config.includes(`<module name="${name}">`)) throw new DriveFailure(`missing ${name}`);
  }
}

/** A copy of the mixed fixture (`package.json`, `package-lock.json`, `pom.xml`) plus `files`. */
function mixedRepo(files = {}) {
  const dir = makeTempDir();
  cpSync(join(FIXTURES, MIXED), dir, { recursive: true });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return dir;
}

/** Fails the drive unless the rows of the written gate config up to `ratchet` are `expected`. */
function expectGateRows(label, dir, expected) {
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  const end = checks.findIndex((check) => check.id === "ratchet");
  const rows = checks
    .slice(0, end + 1)
    .map(({ id, run, phase }) => (id === "ratchet" ? `${id} (${phase})` : `${id}=${run}`));
  console.log(masked(`## ${label}: rows of .aletha/gate.json up to ratchet\n${rows.join("\n")}`));
  if (end < 0 || rows.join("\n") !== expected.join("\n")) {
    throw new DriveFailure(`${label}: expected the rows ${JSON.stringify(expected)}`);
  }
  console.log("ok\n");
}

/**
 * A root with `package.json` and `pom.xml`: the build tool's row after the script rows and before
 * `ratchet`, `./mvnw` with the wrapper at the root. Rival Python lockfiles are set up without a
 * Python row, and a next step names both files.
 */
function driveMixedRoot() {
  const plain = mixedRepo();
  expect("a root with package.json and pom.xml is set up", initArgs("mixed"), plain, {
    exit: 0,
    includes: ["build tools: maven (pom.xml)\n", "created: .aletha/gate.json\n"],
  });
  expectGateRows("without mvnw", plain, [
    "maven-verify=mvn -B verify",
    mavenRow(plain, "mvn"),
    "ratchet (static)",
  ]);
  const manifest = JSON.parse(readFileSync(join(FIXTURES, MIXED, "package.json"), "utf8"));
  const older = JSON.stringify({
    ...manifest,
    scripts: { test: "node --test" },
    devDependencies: { "eslint-plugin-aletha": "^0.0.1" },
  });
  const wrapped = mixedRepo({ "package.json": older, mvnw: "#!/bin/sh\n" });
  expect("with mvnw, a test script and an older plugin", initArgs("mixed"), wrapped, {
    exit: 0,
    includes: [
      "created: .aletha/gate.json\n",
      `1. Update to ${PLUGIN} and install eslint as a dev dependency (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n`,
    ],
  });
  writeFileSync(join(wrapped, ".aletha/baseline.json"), "{}\n");
  expect("with an older plugin and an existing baseline", initArgs("mixed"), wrapped, {
    exit: 0,
    includes: [`1. Update to ${PLUGIN} (init changes no manifest).\n`],
  });
  if (readFileSync(join(wrapped, "package.json"), "utf8") !== older) {
    throw new DriveFailure("init changed the older plugin's declaration in package.json");
  }
  expectGateRows("with mvnw and a test script", wrapped, [
    "test=npm run test",
    "maven-verify=./mvnw -B verify",
    mavenRow(wrapped, "./mvnw"),
    "ratchet (static)",
  ]);
  const rivals = mixedRepo({ "pyproject.toml": "", "uv.lock": "", "poetry.lock": "" });
  expect("uv.lock and poetry.lock next to pom.xml: set up", initArgs("mixed"), rivals, {
    exit: 0,
    includes: [
      "build tools: maven, poetry, uv (pom.xml, poetry.lock, uv.lock)\n",
      "created: .aletha/gate.json\n",
      "uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one, then add the remaining tool's row to the checks of .aletha/gate.json, after the script rows (init wrote neither), one of:\n",
      '   {"id":"pytest","run":"poetry run pytest"}\n   {"id":"pytest","run":"uv run pytest"}\n',
    ],
  });
  expectGateRows("with rival Python lockfiles", rivals, [
    "maven-verify=mvn -B verify",
    mavenRow(rivals, "mvn"),
    "ratchet (static)",
  ]);
}

/**
 * The mixed root on GitHub Actions: its judge runs setup-node, setup-java, then the npm installs,
 * the same text as `gate workflow --install … --root .` prints there.
 */
function driveMixedWorkflow() {
  const dir = mixedRepo();
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, ".github/workflows/ci.yml"), "");
  expect("package.json and pom.xml on GitHub Actions: the workflow", initArgs("mixed"), dir, {
    exit: 0,
    includes: [`created: ${WORKFLOW}\n`],
  });
  const workflow = readFileSync(join(dir, WORKFLOW), "utf8");
  const judge = workflow.slice(workflow.indexOf("  judge:"), workflow.indexOf("  publish:"));
  const steps = [
    "uses: actions/setup-node@",
    "uses: actions/setup-java@",
    "- name: Install base/",
    "- name: Install pr/",
  ].map((needle) => judge.indexOf(needle));
  if (steps.some((at, index) => at < 0 || (index > 0 && at <= steps[index - 1]))) {
    throw new DriveFailure("the mixed root's judge does not run setup-node, setup-java, installs");
  }
  const rendered = run(
    "the mixed root's workflow is what gate workflow --install … --root . renders there",
    ["gate", "workflow", "--cli", CLI, "--install", "npm ci --ignore-scripts", "--root", "."],
    dir,
  );
  if (rendered.code !== 0 || rendered.out !== workflow) {
    throw new DriveFailure(`${WORKFLOW} of the mixed root differs from gate workflow --root .`);
  }
  console.log("ok: setup-node, setup-java, then the npm installs\n");
}

/** A Cargo root without GitHub Actions: no workflow, and the next step's command names `--root .`. */
function driveCargoWithoutCi() {
  const dir = makeTempDir();
  cpSync(join(FIXTURES, CARGO), dir, { recursive: true });
  writeFileSync(join(dir, "Cargo.lock"), "version = 4\n");
  const args = ["init", "--repo", "acme/crate", "--harness", "codex", "--cli", CLI];
  expect("a Cargo root without GitHub Actions: the gate workflow step", args, dir, {
    exit: 0,
    includes: [`   ${CLI} gate workflow --cli ${quote(CLI)} --root .\n`],
  });
  if (existsSync(join(dir, WORKFLOW))) throw new DriveFailure("a workflow was written without CI");
}

const RUFF_CONFIG = ".aletha/ratchet/ruff.toml";
/** The ruff step of a uv root as the `ratchet` row runs it, in its own report folder. */
const RUFF_STEP = `rm -rf .aletha/.cache/ratchet-ruff && mkdir -p .aletha/.cache/ratchet-ruff && ( uv run --no-sync ruff check --config ${RUFF_CONFIG} --ignore-noqa --output-format sarif --output-file .aletha/.cache/ratchet-ruff/ruff.sarif --exit-zero . )`;
const RUFF_SETTINGS = [
  "respect-gitignore = false",
  'exclude = [".bzr", ".direnv", ".eggs", ".git", ".git-rewrite", ".hg", ".ipynb_checkpoints", ".mypy_cache", ".nox", ".pants.d", ".pyenv", ".pytest_cache", ".pytype", ".ruff_cache", ".svn", ".tox", ".venv", ".vscode", "__pypackages__", "_build", "buck-out", "node_modules", "site-packages", "venv"]',
  'extend-exclude = ["./dist", "./build", "./out", "./.next", "./.angular", "./.nuxt", "./.output", "./.vinxi", "./coverage", "./.aletha"]',
  'select = ["C901", "PLR0913", "PLR0915", "PLR1702"]',
  "max-complexity = 10",
  "max-args = 4",
  "max-nested-blocks = 3",
  "max-statements = 60",
];

/** The `ratchet` row of the gate config in `dir`. */
function ratchetRow(dir) {
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  return checks.find((check) => check.id === "ratchet");
}

/** The `aletha-rules` step as a `ratchet` row runs it with the CLI `cli`, after the presets' steps. */
function ownRulesStep(cli) {
  return `rm -rf ${OWN_RULES} && mkdir -p ${OWN_RULES} && ( ${cli} rules --out ${OWN_RULES}/aletha-rules.sarif )`;
}

/**
 * A uv root without package.json: the ruff config with the four thresholds, the `pytest` row and
 * a `ratchet` row (no `edit`) that runs ruff, then Aletha's own rules, into SARIF, admits only on
 * ruff's paths and `.aletha/gate.json` and names ruff's install in its fix, the config in the
 * installed manifest, the ruff install before the baseline command over both steps, and
 * `AGENTS.md` naming the admission paths; a second run keeps every path.
 */
function drivePythonRoot() {
  const dir = makeTempDir();
  writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "app"\n');
  writeFileSync(join(dir, "uv.lock"), "version = 1\n");
  const args = ["init", "--repo", "acme/app", "--harness", "codex", "--cli", CLI];
  const out = expect("a uv root without package.json gets the ruff preset", args, dir, {
    exit: 0,
    includes: [
      "build tools: uv (uv.lock)\n",
      `created: .aletha/corrections.jsonl\ncreated: ${RUFF_CONFIG}\ncreated: ${PR_TEMPLATE}\ncreated: AGENTS.md\n`,
      "init: 11 created, 0 updated, 0 kept\n",
      "1. Install ruff with `uv add --dev ruff` (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n",
      `   ${RUFF_STEP} && ${ownRulesStep(CLI)} && ${CLI} ratchet update --init --sarif .aletha/.cache/ratchet-ruff/*.sarif ${OWN_RULES}/*.sarif\n`,
      "Until the baseline and the verify skill exist, ratchet, feature-map and map-drift are red",
    ],
  });
  const config = readFileSync(join(dir, RUFF_CONFIG), "utf8");
  console.log(`## ${RUFF_CONFIG}\n${config}`);
  const missing = RUFF_SETTINGS.filter((line) => !config.split("\n").includes(line));
  if (missing.length > 0) throw new DriveFailure(`${RUFF_CONFIG} lacks ${missing.join(", ")}`);
  expectGateRows("uv root", dir, ["pytest=uv run pytest", "ratchet (static)"]);
  const row = ratchetRow(dir);
  console.log(`## uv root: the ratchet row\n${masked(row.run)}`);
  if (!row.run.startsWith(`${RUFF_STEP} && ${ownRulesStep(CLI)} && `) || "edit" in row) {
    throw new DriveFailure(
      "the uv root's ratchet row does not run the ruff step, then aletha-rules, or has an edit",
    );
  }
  if (
    !row.run.includes(`--sarif .aletha/.cache/ratchet-ruff/*.sarif ${OWN_RULES}/*.sarif --base`)
  ) {
    throw new DriveFailure(
      "the uv root's ratchet row does not judge the logs of ruff and aletha-rules",
    );
  }
  const paths =
    " --admit-new-rules-if-changed .aletha/ratchet pyproject.toml uv.lock .aletha/gate.json";
  if (!row.run.endsWith(paths)) {
    throw new DriveFailure("the uv root's ratchet row admits on other paths than its steps'");
  }
  if (!row.fix.includes("install its tool (ruff with `uv add --dev ruff`)")) {
    throw new DriveFailure("the uv root's ratchet row's fix does not name ruff's install");
  }
  console.log(
    "ok: the row runs ruff and aletha-rules into their folders, judges their logs, admits on their paths, names ruff's install, no edit\n",
  );
  expectManifest("uv root", dir, {
    inputs: { cli: CLI, harnesses: ["codex"], repo: "acme/app" },
    templated: [POLICY, ".aletha/gate.json", RUFF_CONFIG, PR_TEMPLATE, "AGENTS.md"],
  });
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  const admission =
    "a change to a file under `.aletha/ratchet/`, `pyproject.toml`, `uv.lock` or `.aletha/gate.json`;";
  if (!agents.includes(admission) || /eslint/i.test(`${out}${agents}`)) {
    throw new DriveFailure("the uv root's AGENTS.md does not name ruff's admission paths alone");
  }
  console.log("ok: AGENTS.md names the admission paths, nothing names ESLint\n");
  expect("a second run keeps every path", args, dir, {
    exit: 0,
    includes: ["init: 0 created, 0 updated, 11 kept\n"],
  });
}

/** `package.json` and `uv.lock`: ESLint and ruff in the one `ratchet` row, both configs written. */
function driveMixedPython() {
  const dir = mixedRepo({ "pyproject.toml": '[project]\nname = "app"\n', "uv.lock": "" });
  expect("package.json, pom.xml and uv.lock: ESLint and ruff", initArgs("mixed"), dir, {
    exit: 0,
    includes: [
      "build tools: maven, uv (pom.xml, uv.lock)\n",
      `created: eslint.config.ratchet.mjs\ncreated: ${CHECKSTYLE_CONFIG}\ncreated: ${RUFF_CONFIG}\n`,
      `1. Install eslint, ${PLUGIN} as dev dependencies and ruff with \`uv add --dev ruff\``,
    ],
  });
  expectGateRows("package.json and uv.lock", dir, [
    "maven-verify=mvn -B verify",
    "pytest=uv run pytest",
    mavenRow(dir, "mvn"),
    "ratchet (static)",
  ]);
  const row = ratchetRow(dir);
  const eslintFirst = row.run.indexOf("eslint.config.ratchet.mjs") < row.run.indexOf(RUFF_STEP);
  if (!eslintFirst || !row.run.includes("--eslint-json") || !row.edit) {
    throw new DriveFailure("the ratchet row does not run ESLint, then ruff, with ESLint's edit");
  }
  console.log("ok: one ratchet row runs ESLint, then ruff; its edit stays ESLint's\n");
}

const LINT_IMPORTS_ARGS = "--config .importlinter --no-cache";
const LINT_IMPORTS = `lint-imports ${LINT_IMPORTS_ARGS}`;
/** pip's import-linter, run by the interpreter the requirements were installed into. */
const PIP_LINT_IMPORTS = `python -I -c "import sys; from importlinter.cli import lint_imports_command; sys.exit(lint_imports_command())" ${LINT_IMPORTS_ARGS}`;

/** The `depguard` row of a Go root: depguard alone, over the module's packages. */
const DEPGUARD = `packages=$(go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...) && go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --enable-only depguard --issues-exit-code 1 $packages`;

/**
 * Roots that configure tools by a file of their own (`mypy`, `import-linter`, `depguard`,
 * `cargo-deny`, `deptrac`), the rows their gate config starts with, and per configured row what
 * its fix names; a `[tool.mypy]` or `[tool.importlinter]` table in `pyproject.toml` is not seen by
 * names and gets no row, nor does a golangci-lint config without Go, nor a `.deny.toml`, nor a
 * `deptrac.yml` or `deptrac.php`.
 */
const CONFIGURED_ROOTS = [
  {
    label: "a uv root with .mypy.ini",
    files: { "pyproject.toml": '[project]\nname = "app"\n', "uv.lock": "", ".mypy.ini": "" },
    rows: ["pytest=uv run pytest", "mypy=uv run --no-sync mypy --no-incremental ."],
    installs: {
      mypy: "install mypy with `uv add --dev mypy` (pinned in `uv.lock`), then `uv sync`",
    },
  },
  {
    label: "a pip root with mypy.ini and .importlinter",
    files: { "requirements.txt": "", "mypy.ini": "[mypy]\n", ".importlinter": "" },
    rows: [
      "pytest=python -m pytest",
      "mypy=python -I -m mypy --no-incremental .",
      `import-linter=${PIP_LINT_IMPORTS}`,
    ],
    installs: {
      mypy: "install mypy with a line `mypy==<version>` in `requirements.txt`",
      "import-linter":
        "install import-linter with a line `import-linter==<version>` in `requirements.txt`",
    },
  },
  {
    label: "a poetry root with .importlinter",
    files: {
      "pyproject.toml": '[project]\nname = "app"\n',
      "poetry.lock": "",
      ".importlinter": "[importlinter]\nroot_package = app\n",
    },
    rows: ["pytest=poetry run pytest", `import-linter=poetry run ${LINT_IMPORTS}`],
    installs: {
      "import-linter":
        "install import-linter with `poetry add --group dev import-linter` (pinned in `poetry.lock`)",
    },
  },
  {
    label: "a uv root with [tool.mypy] and [tool.importlinter] in pyproject.toml",
    files: {
      "pyproject.toml": '[tool.mypy]\nstrict = true\n[tool.importlinter]\nroot_package = "app"\n',
      "uv.lock": "",
    },
    rows: ["pytest=uv run pytest"],
    installs: {},
  },
  {
    label: "a Go root with .golangci.yml",
    files: {
      "go.mod": "module example.com/app\n\ngo 1.26.0\n",
      ".golangci.yml": 'version: "2"\n',
    },
    rows: ["go-test=go test ./...", `depguard=${DEPGUARD}`],
    installs: {
      depguard:
        "install golangci-lint with `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>` (pinned in `go.mod` and `go.sum`)",
    },
  },
  {
    label: "a uv root with .golangci.yml",
    files: { "pyproject.toml": '[project]\nname = "app"\n', "uv.lock": "", ".golangci.yml": "" },
    rows: ["pytest=uv run pytest"],
    installs: {},
  },
  {
    label: "a Cargo root with deny.toml",
    files: { "Cargo.toml": '[package]\nname = "app"\n', "Cargo.lock": "", "deny.toml": "" },
    rows: [
      "cargo-test=cargo test --locked",
      "cargo-deny=cargo deny --locked --config deny.toml check",
      clippyExecRow(CLI, true),
    ],
    installs: {
      "cargo-deny":
        "install cargo-deny with `cargo install --locked cargo-deny@<version>` on every machine and runner that runs the gate (no file of the repository pins it)",
    },
  },
  {
    label: "a Cargo root with .deny.toml",
    files: { "Cargo.toml": '[package]\nname = "app"\n', ".deny.toml": "" },
    rows: ["cargo-test=cargo test", clippyExecRow(CLI, false)],
    installs: {},
  },
  {
    label: "a Composer root with deptrac.yaml",
    files: {
      "composer.json": '{ "name": "acme/app" }\n',
      "composer.lock": "{}\n",
      "deptrac.yaml": "",
    },
    rows: [
      "phpunit=vendor/bin/phpunit",
      "deptrac=vendor/bin/deptrac analyse --config-file=deptrac.yaml --no-cache --no-progress",
      phpmdExecRow(CLI),
    ],
    installs: {
      deptrac:
        "install deptrac with `composer require --dev deptrac/deptrac` (pinned in `composer.lock`)",
    },
  },
  {
    label: "a Composer root with deptrac.yml and deptrac.php",
    files: { "composer.json": '{ "name": "acme/app" }\n', "deptrac.yml": "", "deptrac.php": "" },
    rows: ["phpunit=vendor/bin/phpunit", phpmdExecRow(CLI)],
    installs: {},
  },
];

/**
 * Each of `CONFIGURED_ROOTS` set up: the configured tools' rows after the build tool's row, run
 * from the install's environment (Python's without the tool's cache), phase `exec`, each fix
 * naming the pinned install.
 */
function driveConfiguredTools() {
  for (const { label, files, rows, installs } of CONFIGURED_ROOTS) {
    const dir = makeTempDir();
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
    const args = ["init", "--repo", "acme/app", "--harness", "codex", "--cli", CLI];
    expect(`${label} is set up`, args, dir, {
      exit: 0,
      includes: ["created: .aletha/gate.json\n"],
    });
    expectGateRows(label, dir, [...rows, "ratchet (static)"]);
    const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
    for (const [id, install] of Object.entries(installs)) expectFix(label, checks, id, install);
  }
}

/** The `id` row among `checks` runs in phase `exec` and its fix names `install`. */
function expectFix(label, checks, id, install) {
  const row = checks.find((check) => check.id === id);
  console.log(`## ${label}: the ${id} row's fix\n${row.fix}`);
  if ("phase" in row || !row.fix.includes(install)) {
    throw new DriveFailure(
      `${label}: the ${id} row is not phase exec or its fix lacks the install`,
    );
  }
  console.log("ok: phase exec, the fix names the install\n");
}

const GOLANGCI_CONFIG = ".aletha/ratchet/.golangci.yml";
/** The golangci-lint step of a Go root as the `ratchet` row runs it, in its own report folder. */
const GOLANGCI_STEP = `rm -rf .aletha/.cache/ratchet-golangci-lint && mkdir -p .aletha/.cache/ratchet-golangci-lint && ( packages=$(go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...) && go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --config ${GOLANGCI_CONFIG} --output.text.path stderr --output.sarif.path .aletha/.cache/ratchet-golangci-lint/golangci-lint.sarif --issues-exit-code 0 $packages )`;
const GOLANGCI_INSTALL =
  "golangci-lint with `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>`";
const GOLANGCI_SETTINGS = [
  'version: "2"',
  "  relative-path-mode: wd",
  "  default: standard",
  "  enable: [cyclop, funlen, revive, godox, nolintlint]",
  "      max-complexity: 10",
  "      lines: 60",
  "          arguments: [4]",
  "          arguments: [3]",
  "          arguments: [{ max: 400, skipComments: true, skipBlankLines: true }]",
  '      keywords: ["nolint", "/nolint", "revive:disable", "Code generated", "// Code generated"]',
  "      require-specific: true",
  "    generated: disable",
  '      - "(^|/)node_modules/"',
  "      - '^(dist|build|out|\\.next|\\.angular|\\.nuxt|\\.output|\\.vinxi|coverage|\\.aletha)/'",
  "  max-issues-per-linter: 0",
  "  max-same-issues: 0",
  "  uniq-by-line: false",
];

/**
 * A Go root (`go.mod` or `go.work` alone): the golangci-lint config with the thresholds, the
 * `go-test` row and a `ratchet` row (no `edit`) that runs golangci-lint into SARIF, admits only on
 * `go.mod` and `go.sum` and names the tool directive install in its fix and in the baseline step.
 */
function driveGoRoot(manifest, text) {
  const dir = makeTempDir();
  writeFileSync(join(dir, manifest), text);
  const args = ["init", "--repo", "acme/app", "--harness", "codex", "--cli", CLI];
  expect(`a Go root with ${manifest} gets the golangci-lint preset`, args, dir, {
    exit: 0,
    includes: [
      `build tools: go (${manifest})\n`,
      `created: .aletha/corrections.jsonl\ncreated: ${GOLANGCI_CONFIG}\ncreated: ${PR_TEMPLATE}\ncreated: AGENTS.md\n`,
      `1. Install ${GOLANGCI_INSTALL} (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n`,
      `   ${GOLANGCI_STEP} && ${ownRulesStep(CLI)} && ${CLI} ratchet update --init --sarif .aletha/.cache/ratchet-golangci-lint/*.sarif ${OWN_RULES}/*.sarif\n`,
    ],
  });
  const config = readFileSync(join(dir, GOLANGCI_CONFIG), "utf8");
  console.log(`## ${GOLANGCI_CONFIG}\n${config}`);
  const missing = GOLANGCI_SETTINGS.filter((line) => !config.split("\n").includes(line));
  if (missing.length > 0) throw new DriveFailure(`${GOLANGCI_CONFIG} lacks ${missing.join(", ")}`);
  expectGateRows("Go root", dir, ["go-test=go test ./...", "ratchet (static)"]);
  const row = ratchetRow(dir);
  console.log(`## Go root: the ratchet row\n${masked(row.run)}`);
  const judged = row.run.includes(
    `--sarif .aletha/.cache/ratchet-golangci-lint/*.sarif ${OWN_RULES}/*.sarif --base`,
  );
  const steps = `${GOLANGCI_STEP} && ${ownRulesStep(CLI)} && `;
  if (!row.run.startsWith(steps) || !judged || "edit" in row) {
    throw new DriveFailure(
      "the Go root's ratchet row does not run and judge golangci-lint, then aletha-rules",
    );
  }
  if (
    !row.run.endsWith(
      " --admit-new-rules-if-changed .aletha/ratchet go.mod go.sum .aletha/gate.json",
    )
  ) {
    throw new DriveFailure(
      "the Go root's ratchet row admits on other paths than go.mod, go.sum and .aletha/gate.json",
    );
  }
  if (!row.fix.includes(`install its tool (${GOLANGCI_INSTALL})`)) {
    throw new DriveFailure("the Go root's ratchet row's fix does not name the tool directive");
  }
  console.log(
    "ok: the row runs golangci-lint and aletha-rules, judges their logs, admits on go.mod, go.sum and .aletha/gate.json\n",
  );
}

/**
 * A Composer root with `composer.lock`: the PHPMD ruleset with the four thresholds PHPMD has, the
 * `phpunit` row, a `ratchet-exec` row (phase `exec`) that runs PHPMD from `.aletha/ratchet` into
 * SARIF and judges it, admitting on `composer.json`, `composer.lock` and `.aletha/gate.json`, its
 * fix and the baseline step naming the Composer install, and the static `ratchet` row with
 * Aletha's own rules alone.
 */
function driveComposerRoot() {
  const dir = makeTempDir();
  writeFileSync(join(dir, "composer.json"), '{ "name": "acme/app" }\n');
  writeFileSync(join(dir, "composer.lock"), "{}\n");
  const args = ["init", "--repo", "acme/app", "--harness", "codex", "--cli", CLI];
  expect("a Composer root gets the PHPMD preset", args, dir, {
    exit: 0,
    includes: [
      "build tools: composer (composer.json)\n",
      `created: .aletha/corrections.jsonl\ncreated: ${PHPMD_CONFIG}\ncreated: ${PR_TEMPLATE}\ncreated: AGENTS.md\n`,
      `1. Install ${PHPMD_INSTALL} (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n`,
      `   ${PHPMD_STEP} && ${ownRulesStep(CLI)} && ${CLI} ratchet update --init --sarif ${PHPMD_REPORTS}/*.sarif ${OWN_RULES}/*.sarif\n`,
    ],
  });
  const config = readFileSync(join(dir, PHPMD_CONFIG), "utf8");
  console.log(`## ${PHPMD_CONFIG}\n${config}`);
  const missing = PHPMD_SETTINGS.filter((line) => !config.split("\n").includes(line));
  if (missing.length > 0) throw new DriveFailure(`${PHPMD_CONFIG} lacks ${missing.join(", ")}`);
  expectGateRows("Composer root", dir, [
    "phpunit=vendor/bin/phpunit",
    phpmdExecRow(CLI),
    "ratchet (static)",
  ]);
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  expectFix("Composer root", checks, "ratchet-exec", `install its tool (${PHPMD_INSTALL})`);
  const ratchet = ratchetRow(dir);
  if (ratchet.run.includes("phpmd") || !ratchet.run.endsWith(` ${COMPOSER_ADMISSION}`)) {
    throw new DriveFailure("the Composer root's ratchet row runs PHPMD or admits on other paths");
  }
  console.log(
    "ok: the static ratchet row runs Aletha's own rules alone, admitting on the same paths\n",
  );
}

const PSALM_REPORTS = ".aletha/.cache/ratchet-psalm";
/** The Psalm step after PHPMD's on a Composer root with a Psalm config. */
const PSALM_STEP = `rm -rf ${PSALM_REPORTS} && mkdir -p ${PSALM_REPORTS} && ( { vendor/bin/psalm --no-progress --no-cache --ignore-baseline --report-show-info=false --output-format=count --report=${PSALM_REPORTS}/psalm.sarif || [ "$?" -eq 2 ]; } )`;
const PSALM_ADMISSION =
  "--admit-new-rules-if-changed .aletha/ratchet composer.json composer.lock psalm.xml psalm.xml.dist .aletha/gate.json";
const PSALM_INSTALL = "psalm with `composer require --dev vimeo/psalm` (pinned in `composer.lock`)";

/**
 * A Composer root with `composer.lock` and the repository's own `psalm.xml.dist`: the
 * `ratchet-exec` row runs PHPMD, then Psalm with that config into SARIF, and judges both logs,
 * admitting also on the two Psalm configs; its fix and the baseline step name both installs; init
 * writes no Psalm config and leaves the repository's as it was.
 */
function driveComposerPsalmRoot() {
  const dir = makeTempDir();
  writeFileSync(join(dir, "composer.json"), '{ "name": "acme/app" }\n');
  writeFileSync(join(dir, "composer.lock"), "{}\n");
  const psalm = '<?xml version="1.0"?>\n<psalm errorLevel="3" />\n';
  writeFileSync(join(dir, "psalm.xml.dist"), psalm);
  const args = ["init", "--repo", "acme/app", "--harness", "codex", "--cli", CLI];
  expect("a Composer root with psalm.xml.dist gets the Psalm step", args, dir, {
    exit: 0,
    includes: [
      `created: .aletha/corrections.jsonl\ncreated: ${PHPMD_CONFIG}\ncreated: ${PR_TEMPLATE}\ncreated: AGENTS.md\n`,
      `1. Install ${PHPMD_INSTALL} and ${PSALM_INSTALL} (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n`,
      `   ${PHPMD_STEP} && ${PSALM_STEP} && ${ownRulesStep(CLI)} && ${CLI} ratchet update --init --sarif ${PHPMD_REPORTS}/*.sarif ${PSALM_REPORTS}/*.sarif ${OWN_RULES}/*.sarif\n`,
    ],
  });
  if (readFileSync(join(dir, "psalm.xml.dist"), "utf8") !== psalm) {
    throw new DriveFailure("init changed the repository's psalm.xml.dist");
  }
  expectGateRows("Composer root with psalm.xml.dist", dir, [
    "phpunit=vendor/bin/phpunit",
    `ratchet-exec=${PHPMD_STEP} && ${PSALM_STEP} && ${CLI} ratchet check --sarif ${PHPMD_REPORTS}/*.sarif ${PSALM_REPORTS}/*.sarif --base refs/remotes/origin/main ${PSALM_ADMISSION}`,
    "ratchet (static)",
  ]);
  const { checks } = JSON.parse(readFileSync(join(dir, ".aletha/gate.json"), "utf8"));
  const installs = `install its tool (${PHPMD_INSTALL}; ${PSALM_INSTALL})`;
  expectFix("Composer root with psalm.xml.dist", checks, "ratchet-exec", installs);
  const ratchet = ratchetRow(dir);
  if (ratchet.run.includes("vendor/bin/psalm") || !ratchet.run.endsWith(` ${PSALM_ADMISSION}`)) {
    throw new DriveFailure("the static ratchet row runs Psalm or admits on other paths");
  }
  console.log("ok: the static ratchet row runs Aletha's own rules alone\n");
}

export default function drive() {
  for (const [name, stack] of Object.entries(REFERENCE)) driveReference(name, stack);
  driveAngular();
  driveVue("vue", "reference/vue", "vue (dependency vue)");
  driveVue("nuxt", "init/detect/nuxt", "nuxt, vue (dependency nuxt, dependency vue)");
  driveStackPresets(
    { "solid-js": "1.9.20" },
    "solid, vite-react (dependency solid-js, dependencies vite and react)",
    "node, react, solid, test",
  );
  driveStackPresets(
    { "solid-js": "1.9.20", next: "16.4.6", electron: "45.4.1" },
    "electron, next, solid, vite-react (dependency electron, dependency next, dependency solid-js, dependencies vite and react)",
    "node, react, electron, solid, test",
  );
  driveExisting();
  driveOwnTemplate();
  driveRefusals();
  driveCargoRoot();
  driveMavenRoot();
  driveGradleRoot({}, "gradle");
  driveGradleRoot({ gradlew: "#!/bin/sh\n" }, "./gradlew");
  driveMavenAndGradle();
  driveMixedRoot();
  driveMixedWorkflow();
  driveCargoWithoutCi();
  drivePythonRoot();
  driveMixedPython();
  driveConfiguredTools();
  driveComposerRoot();
  driveComposerPsalmRoot();
  driveGoRoot("go.mod", "module example.com/app\n\ngo 1.26.0\n");
  driveGoRoot("go.work", "go 1.26.0\n\nuse ./app\n");
}
