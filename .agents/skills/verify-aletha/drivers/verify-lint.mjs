// Driver of features/verify-lint.md: `aletha verify lint <skill-dir>`. Contract: ../SKILL.md.
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DriveFailure, FIXTURES, expectExact, expectRun, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = [
  "verify-skill/verify-ok/SKILL.md",
  "verify-skill/verify-ok/app.mjs",
  "verify-skill/verify-ok/features/README.md",
  "verify-skill/verify-ok/features/counter.md",
  "verify-skill/verify-ok/drivers/counter.mjs",
  "verify-skill/app/index.html",
  "verify-skill/app/serve.mjs",
];

const SKILL = "verify-skill/verify-ok";
const PROTECTED =
  "not allowed in a generated skill (a protected name, so its PR would wait for a human)";
const MODULE_OUTSIDE =
  "a module that is neither app.mjs nor a driver: no run record binds it, so an edit would not make a recorded run stale; move it into app.mjs or a driver";

/** A temp dir holding a copy of the fixture skill as `<name>/`, after `change(skillDir)`. */
function skillCopy(change, name = "verify-ok") {
  const parent = makeTempDir();
  const skill = join(parent, name);
  cpSync(join(FIXTURES, SKILL), skill, { recursive: true });
  change(skill);
  return parent;
}

/** Replaces `from` by `to` in `file`; a `from` the fixture lacks fails the drive. */
function replace(file, from, to) {
  const text = readFileSync(file, "utf8");
  if (!text.includes(from)) throw new DriveFailure(`fixture ${file} no longer holds "${from}"`);
  writeFileSync(file, text.replace(from, to));
}

/** `aletha verify lint <name>` on a changed copy: exit 1 and every line of `includes`. */
function refuses(label, change, includes, name = "verify-ok") {
  expectRun({
    label,
    args: ["verify", "lint", name],
    cwd: skillCopy(change, name),
    exit: 1,
    includes,
  });
}

/** The cases of each check, in the order `verify lint` reports them. */
const CASES = [
  [
    "structure: a symlink out of the skill folder is refused, not followed",
    (s) => {
      rmSync(join(s, "features/README.md"));
      symlinkSync("../../README.md", join(s, "features/README.md"));
    },
    [
      "verify-ok/features/README.md: symlink to ../../README.md points out of the skill folder and is not followed",
    ],
  ],
  [
    "required files: app.mjs is missing",
    (s) => rmSync(join(s, "app.mjs")),
    ["verify-ok/app.mjs: missing; it exports doctor(ctx) and launch(ctx)"],
  ],
  [
    "required files: features/README.md is missing",
    (s) => rmSync(join(s, "features/README.md")),
    [
      'verify-ok/features/README.md: missing; it holds the feature-map format and "Adding a feature"',
    ],
  ],
  [
    "required files: no feature map",
    (s) => {
      rmSync(join(s, "features/counter.md"));
      rmSync(join(s, "drivers/counter.mjs"));
    },
    ["verify-ok/features/: no feature map; add features/<id>.md and its driver drivers/<id>.mjs"],
  ],
  [
    "SKILL.md: a description without Use when",
    (s) => replace(join(s, "SKILL.md"), "Use when", "Handy for"),
    ['verify-ok/SKILL.md:3 `description` must say when to use the skill ("Use when …")'],
  ],
  [
    "SKILL.md: a missing section",
    (s) => replace(join(s, "SKILL.md"), "## Cleanup\n", ""),
    ['verify-ok/SKILL.md:34 missing section "## Cleanup"'],
  ],
  [
    "SKILL.md: a placeholder",
    (s) => appendFileSync(join(s, "SKILL.md"), "\nStart it with <command>.\n"),
    ['verify-ok/SKILL.md:39 placeholder "<command>"'],
  ],
  [
    "feature map: the map lint's finding, at its line",
    (s) => replace(join(s, "features/counter.md"), "## Gotchas\n", ""),
    ['verify-ok/features/counter.md:23 missing section "## Gotchas"'],
  ],
  [
    "pairs: a map without a driver",
    (s) => rmSync(join(s, "drivers/counter.mjs")),
    [
      "verify-ok/features/counter.md: no driver drivers/counter.mjs; add the driver or remove the map",
    ],
  ],
  [
    "pairs: a driver without a map, and a file that is no driver",
    (s) => {
      cpSync(join(s, "drivers/counter.mjs"), join(s, "drivers/extra.mjs"));
      writeFileSync(join(s, "drivers/notes.txt"), "notes\n");
    },
    [
      "verify-ok/drivers/extra.mjs: no feature map features/extra.md; add the map (format in features/README.md) or remove the driver",
      "verify-ok/drivers/notes.txt: not a driver; drivers/ holds one <id>.mjs per feature map and nothing else",
    ],
  ],
  [
    "README: a table line and a line naming a map file list the features",
    (s) =>
      appendFileSync(join(s, "features/README.md"), "\n| counter | draft |\n\nSee counter.md.\n"),
    [
      'verify-ok/features/README.md:29 lists the features; the folder is the list (keep the format and "Adding a feature")',
      "verify-ok/features/README.md:31 lists the features",
    ],
  ],
  [
    "modules: one outside app.mjs and drivers/, also as a dotfile in drivers/",
    (s) => {
      mkdirSync(join(s, "lib"));
      writeFileSync(join(s, "lib/helpers.mjs"), "export const helper = 1;\n");
      writeFileSync(join(s, "drivers/.shared.mjs"), "export {};\n");
    },
    [
      `verify-ok/drivers/.shared.mjs: ${MODULE_OUTSIDE}`,
      `verify-ok/lib/helpers.mjs: ${MODULE_OUTSIDE}`,
    ],
  ],
  [
    "protected names: scripts/, AGENTS.md, package.json, tsconfig.json",
    (s) => {
      mkdirSync(join(s, "scripts"));
      writeFileSync(join(s, "scripts/helper.mjs"), "export {};\n");
      writeFileSync(join(s, "AGENTS.md"), "# Agents\n");
      writeFileSync(join(s, "package.json"), "{}\n");
      writeFileSync(join(s, "drivers/tsconfig.json"), "{}\n");
    },
    [
      `verify-ok/AGENTS.md: ${PROTECTED}; instructions belong in SKILL.md`,
      `verify-ok/package.json: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      `verify-ok/scripts/: ${PROTECTED}; helpers belong in app.mjs or a driver`,
      `verify-ok/drivers/tsconfig.json: ${PROTECTED}; the skill is plain .mjs`,
    ],
  ],
  [
    "protected names of other ecosystems: pyproject.toml, uv.toml, poetry.toml, Cargo.lock, .golangci.yml",
    (s) => {
      writeFileSync(join(s, "pyproject.toml"), "[project]\n");
      writeFileSync(join(s, "uv.toml"), 'required-version = ">=0.9"\n');
      mkdirSync(join(s, "references"));
      writeFileSync(join(s, "references/poetry.toml"), "[virtualenvs]\nin-project = true\n");
      writeFileSync(join(s, "references/Cargo.lock"), "version = 3\n");
      writeFileSync(join(s, "references/.golangci.yml"), "linters: {}\n");
    },
    [
      `verify-ok/pyproject.toml: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      `verify-ok/references/.golangci.yml: ${PROTECTED}; the skill is plain .mjs under the repo's own config`,
      `verify-ok/references/Cargo.lock: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      `verify-ok/references/poetry.toml: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      `verify-ok/uv.toml: ${PROTECTED}; the skill runs with the repo's own dependencies`,
    ],
  ],
];

export default function drive() {
  expectExact({
    label: "the fixture skill keeps the contract",
    args: ["verify", "lint", "verify-ok/"],
    cwd: skillCopy(() => {}),
    exit: 0,
    out: "verify lint ok: verify-ok (1 feature(s), 0 verified)\n",
  });
  expectExact({
    label: "a path that is no folder is refused with one line",
    args: ["verify", "lint", "nope"],
    cwd: skillCopy(() => {}),
    exit: 1,
    out: "verify lint: cannot read nope: no such folder\n",
  });
  expectExact({
    label: "a folder without SKILL.md is refused with one line",
    args: ["verify", "lint", "verify-ok"],
    cwd: skillCopy((s) => rmSync(join(s, "SKILL.md"))),
    exit: 1,
    out: "verify lint: cannot read verify-ok: no SKILL.md, so it is no skill folder\n",
  });
  refuses(
    "SKILL.md: a name that differs from the folder",
    () => {},
    ['verify-renamed/SKILL.md:2 `name` "verify-ok" must equal the folder name "verify-renamed"'],
    "verify-renamed",
  );
  for (const [label, change, includes] of CASES) refuses(label, change, includes);
  expectExact({
    label:
      "toolchain version files are refused, one line each; .nvmrc and .node-version stay allowed",
    args: ["verify", "lint", "verify-ok"],
    cwd: skillCopy((s) => {
      writeFileSync(join(s, ".tool-versions"), "java temurin-21\n");
      writeFileSync(join(s, ".nvmrc"), "24\n");
      mkdirSync(join(s, "references"));
      writeFileSync(join(s, "references/.python-version"), "3.12\n");
      writeFileSync(join(s, "references/.node-version"), "24\n");
    }),
    exit: 1,
    out: [
      `verify-ok/.tool-versions: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      `verify-ok/references/.python-version: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      "verify lint: 2 finding(s) in verify-ok",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "several problems: one line each, grouped in report order, then the count",
    args: ["verify", "lint", "verify-ok"],
    cwd: skillCopy((s) => {
      writeFileSync(join(s, "package.json"), "{}\n");
      rmSync(join(s, "drivers/counter.mjs"));
      appendFileSync(join(s, "SKILL.md"), "\nTBD\n");
      rmSync(join(s, "app.mjs"));
    }),
    exit: 1,
    out: [
      "verify-ok/app.mjs: missing; it exports doctor(ctx) and launch(ctx)",
      'verify-ok/SKILL.md:39 placeholder "TBD"',
      "verify-ok/features/counter.md: no driver drivers/counter.mjs; add the driver or remove the map",
      `verify-ok/package.json: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      "verify lint: 4 finding(s) in verify-ok",
      "",
    ].join("\n"),
  });
  driveRecords();
}

/** A driver without a browser whose one expectation holds, so a record needs no Playwright. */
const PASSING_DRIVER = [
  "export default async function drive(ctx) {",
  "  await ctx.run(process.execPath, ['-e', 'process.exit(0)'], { label: 'the app is up' });",
  "}",
  "",
].join("\n");

const RECORD = "features/counter.run.json";

/** The finding of a verified map whose record does not back it, for `reason`. */
const unbacked = (reason) =>
  `verify-ok/features/counter.md:5 status verified without a recorded passing run of these files (${reason}); run aletha verify drive counter --record`;

/**
 * A temp dir holding `app/` and `verify-ok/` with the browserless driver, recorded once by a
 * passing `aletha verify drive counter --record`; each case copies its skill folder.
 */
function recordedSkill() {
  const parent = skillCopy((s) => writeFileSync(join(s, "drivers/counter.mjs"), PASSING_DRIVER));
  cpSync(join(FIXTURES, "verify-skill/app"), join(parent, "app"), { recursive: true });
  expectRun({
    label: "records: a passing drive with --record writes the record and marks the map verified",
    args: ["verify", "drive", "counter", "--record", "--skill", "verify-ok", "--root", "app"],
    cwd: parent,
    exit: 0,
    includes: ["recorded features/counter.run.json: features/counter.md is verified"],
  });
  return join(parent, "verify-ok");
}

/** A temp dir holding a copy of the recorded skill as `verify-ok/`, after `change(skillDir)`. */
function recordedCopy(recorded, change) {
  const parent = makeTempDir();
  cpSync(recorded, join(parent, "verify-ok"), { recursive: true });
  change(join(parent, "verify-ok"));
  return parent;
}

/** Rewrites the record in `skill` with `change` merged over it. */
function editRecord(skill, change) {
  const record = JSON.parse(readFileSync(join(skill, RECORD), "utf8"));
  writeFileSync(join(skill, RECORD), JSON.stringify({ ...record, ...change }));
}

/** The run-record cases on a recorded copy: one refusal each, with the file, reason and fix. */
const RECORD_CASES = [
  [
    "records: a driver changed after the run",
    (s) => appendFileSync(join(s, "drivers/counter.mjs"), "// changed\n"),
    unbacked("changed since the recorded run: drivers/counter.mjs"),
  ],
  [
    "records: a record for another feature",
    (s) => editRecord(s, { feature: "other" }),
    unbacked('the record is for feature "other"'),
  ],
  [
    "records: a record with a failing verdict",
    (s) => editRecord(s, { verdict: "failed" }),
    unbacked(
      `${RECORD} is not a valid record: verdict: must be "ok": only a passing run is recorded`,
    ),
  ],
  [
    "records: a record that is no JSON",
    (s) => writeFileSync(join(s, RECORD), "{"),
    unbacked(`${RECORD} is not valid JSON`),
  ],
  [
    "records: a record without its map",
    (s) => cpSync(join(s, RECORD), join(s, "features/gone.run.json")),
    "verify-ok/features/gone.run.json: a run record without its feature map features/gone.md; remove the record or restore the map",
  ],
];

function driveRecords() {
  expectExact({
    label: "records: a draft is refused where a verified skill is required",
    args: ["verify", "lint", "verify-ok", "--require-verified"],
    cwd: skillCopy(() => {}),
    exit: 1,
    out: "verify lint: verify-ok is a draft: no feature has a recorded passing run; run aletha verify drive <feature> --record (features: counter)\n",
  });
  refuses(
    "records: a hand-set status verified without a record",
    (s) => replace(join(s, "features/counter.md"), "status: draft", "status: verified"),
    [unbacked(`no record ${RECORD}`)],
  );
  const recorded = recordedSkill();
  expectExact({
    label: "records: the recorded skill is verified",
    args: ["verify", "lint", "verify-ok", "--require-verified"],
    cwd: recordedCopy(recorded, () => {}),
    exit: 0,
    out: "verify lint ok: verify-ok (1 feature(s), 1 verified)\n",
  });
  for (const [label, change, finding] of RECORD_CASES) {
    expectExact({
      label,
      args: ["verify", "lint", "verify-ok"],
      cwd: recordedCopy(recorded, change),
      exit: 1,
      out: `${finding}\nverify lint: 1 finding(s) in verify-ok\n`,
    });
  }
  expectExact({
    label: "records: a record next to a draft map is ignored",
    args: ["verify", "lint", "verify-ok"],
    cwd: recordedCopy(recorded, (s) =>
      replace(join(s, "features/counter.md"), "status: verified", "status: draft"),
    ),
    exit: 0,
    out: "verify lint ok: verify-ok (1 feature(s), 0 verified)\n",
  });
}
