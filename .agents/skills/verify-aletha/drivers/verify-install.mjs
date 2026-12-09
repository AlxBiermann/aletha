// Driver of features/verify-install.md: `aletha verify install [--root <dir>]`. Contract: ../SKILL.md.
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  FIXTURES,
  ROOT,
  copyFixture,
  expectExact,
  makeTempDir,
} from "../scripts/drive.mjs";
import { VERIFIERS } from "../../../../packages/cli/src/verify-skill/verifiers.ts";

export const fixtures = ["verify-skill/app/index.html", "verify-skill/app/serve.mjs"];

const APP = "verify-skill/app";
const SKILLS = ".agents/skills";
const TARGET = `${SKILLS}/create-verification-skill`;
const TEMPLATE = join(ROOT, "packages/cli/src/verify-skill/template/create-verification-skill");
const REFUSAL = `verify install: ${TARGET} already exists; nothing written (remove it to install the generator again)\n`;

/** Every file under `dir`, relative to it and sorted. */
function filesOf(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

/** The bytes the generator's `file` holds: a bundled verifier's reference as UTF-8, else the template's. */
function expectedBytes(file) {
  const verifier = VERIFIERS.find(({ id }) => `references/${id}.md` === file);
  if (verifier !== undefined) return Buffer.from(verifier.reference, "utf8");
  return readFileSync(join(TEMPLATE, file));
}

/**
 * Fails the drive unless `<root>/<TARGET>` holds exactly the template's files and the bundled
 * verifiers' references (`generator`), byte for byte.
 */
function expectTemplate(label, root, generator) {
  console.log(`## ${label}`);
  const installed = filesOf(join(root, TARGET));
  for (const file of installed) console.log(`${TARGET}/${file}`);
  if (installed.join("\n") !== generator.join("\n")) {
    throw new DriveFailure(
      `${label}: expected ${generator.join(", ")}, got ${installed.join(", ")}`,
    );
  }
  for (const file of generator) {
    if (!readFileSync(join(root, TARGET, file)).equals(expectedBytes(file))) {
      throw new DriveFailure(`${label}: ${file} differs from the template or its verifier`);
    }
  }
  console.log("ok\n");
}

/** The `references/` files the installed generator's SKILL.md names by their file name, sorted. */
function namedReferences(root) {
  const text = readFileSync(join(root, TARGET, "SKILL.md"), "utf8");
  return [...new Set(text.match(/references\/[a-z0-9-]+\.md/g) ?? [])].sort();
}

function driveInstall(template) {
  const installed = `installed: ${TARGET} (${String(template.length)} files)\n`;
  const root = copyFixture(APP);
  expectExact({
    label: "the generator goes into the working directory's skills folder",
    args: ["verify", "install"],
    cwd: root,
    exit: 0,
    out: installed,
  });
  expectTemplate("the installed files are the template's, byte for byte", root, template);
  const named = namedReferences(root);
  console.log("## every reference file SKILL.md names is installed");
  for (const file of named) console.log(file);
  const missing = named.filter((file) => !template.includes(file));
  if (named.length === 0) {
    throw new DriveFailure(
      "SKILL.md names no reference file; it must name web.md and no-driver.md",
    );
  }
  if (missing.length > 0) {
    throw new DriveFailure(
      `SKILL.md names reference files the template lacks: ${missing.join(", ")}`,
    );
  }
  console.log("ok\n");

  const parent = makeTempDir();
  cpSync(join(FIXTURES, APP), join(parent, "app"), { recursive: true });
  expectExact({
    label: "--root names the repository from elsewhere; the report stays relative to it",
    args: ["verify", "install", "--root", "app"],
    cwd: parent,
    exit: 0,
    out: installed,
  });
  expectTemplate("the files are under --root", join(parent, "app"), template);
  if (existsSync(join(parent, ".agents"))) {
    throw new DriveFailure("--root app: the working directory got a .agents folder too");
  }
  return root;
}

function driveRefusals(root, template) {
  writeFileSync(join(root, TARGET, "SKILL.md"), "edited by the repository\n");
  expectExact({
    label: "an existing generator is refused",
    args: ["verify", "install"],
    cwd: root,
    exit: 1,
    out: REFUSAL,
  });
  console.log(
    "## the refused install wrote nothing: the edited file and the file list are as before",
  );
  const kept = readFileSync(join(root, TARGET, "SKILL.md"), "utf8");
  const files = filesOf(join(root, TARGET));
  if (kept !== "edited by the repository\n" || files.join("\n") !== template.join("\n")) {
    throw new DriveFailure("the refused install changed the existing folder");
  }
  console.log("ok\n");
  expectExact({
    label: "a root that does not exist is refused with one line",
    args: ["verify", "install", "--root", "nope"],
    cwd: root,
    exit: 1,
    out: "verify install: --root nope: no such folder\n",
  });
  expectExact({
    label: "a root that is a file is refused with one line",
    args: ["verify", "install", "--root", "index.html"],
    cwd: root,
    exit: 1,
    out: "verify install: --root index.html: not a folder\n",
  });
}

function driveSkillsLint(template) {
  const root = copyFixture(APP);
  expectExact({
    label: "a fresh install for the skills lint",
    args: ["verify", "install"],
    cwd: root,
    exit: 0,
    out: `installed: ${TARGET} (${String(template.length)} files)\n`,
  });
  expectExact({
    label: "the installed generator passes aletha skills lint",
    args: ["skills", "lint"],
    cwd: root,
    exit: 0,
    out: "skills ok: 1 skill(s)\n",
  });
  renameSync(join(root, TARGET), join(root, SKILLS, "generator"));
  expectExact({
    label:
      "under another folder name the skills lint refuses it: the lint reads the installed skill",
    args: ["skills", "lint"],
    cwd: root,
    exit: 1,
    out: [
      `${SKILLS}/generator/SKILL.md: \`name\` "create-verification-skill" must equal the folder name "generator"`,
      "skills lint: 1 finding(s) in 1 skill(s)",
      "",
    ].join("\n"),
  });
}

export default function drive() {
  const template = [
    ...filesOf(TEMPLATE),
    ...VERIFIERS.map(({ id }) => `references/${id}.md`),
  ].sort();
  const root = driveInstall(template);
  driveRefusals(root, template);
  driveSkillsLint(template);
}
