// The step of .github/workflows/fixtures.yml that drives a fixture's committed generated skill
// (#375), offline: the workflow's own script with a fake `node` (the CLI, whose answers it
// controls), `pnpm` and package managers, and once more beside the skills that are really committed.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { DRIVE_STEPS, fake, label, runFixtureStep, step, stepsFor } from "./fixtures-workflow.mjs";

const STEP = step("fixtures", "Generated verify skill");
const SKILL = "fixtures/verify-generated/app/verify-app";
const APP = "fixtures/reference/app";
const CLI = "node packages/cli/src/bin.ts verify";
const ROOT_INSTALL = "pnpm install --frozen-lockfile --ignore-scripts";
const BROWSER = "pnpm exec playwright install --with-deps --only-shell chromium";
const LINT = `${CLI} lint ${SKILL}`;
const LIST = `${CLI} list --skill ${SKILL}`;
const DOCTOR = `${CLI} doctor --skill ${SKILL} --root ${APP}`;
const drive = (feature) => `${CLI} drive ${feature} --skill ${SKILL} --root ${APP}`;

/** What the fake CLI prints and exits with per command; `answers` replaces single ones. */
const ANSWERS = {
  lint: ["verify lint ok: verify-app (2 feature(s), 2 verified)", 0],
  list: ["counter\tverified\nhealth-route\tverified", 0],
  doctor: ["step\nverify doctor ok: verify-app (2 feature(s))", 0],
  counter: ["step\nverify drive counter: ok", 0],
  "health-route": ["step\nverify drive health-route: ok", 0],
};

/** The step for a fixture `app` of `tool` with the skill folders `skills`. */
function drives(options = {}) {
  const { fixture = "app", tool = "pnpm", skills = ["verify-app"], answers = {} } = options;
  const { install = 0 } = options;
  const files = { [`fixtures/reference/${fixture}/smoke.mjs`]: "" };
  for (const name of skills) files[`fixtures/verify-generated/${fixture}/${name}/SKILL.md`] = "";
  const cases = Object.entries({ ...ANSWERS, ...answers }).map(
    ([key, [text, code]]) => `${key}) printf '%s\\n' '${text}'; exit ${code} ;;`,
  );
  const result = runFixtureStep(
    { fixture, files, variables: ["CARGO_TARGET_DIR"] },
    STEP.run,
    ({ bin, record }) => {
      // `drive <feature>` answers by its feature, every other command by its name.
      const key = '[[ "$3" == drive ]] && key=$4 || key=$3';
      fake(bin, "node", `${record}\n${key}\ncase "$key" in\n${cases.join("\n")}\nesac`);
      fake(bin, "pnpm", record);
      for (const name of ["uv", "go", "cargo"]) fake(bin, name, `${record}\nexit ${install}`);
    },
    { TOOL: tool, CARGO_TARGET_DIR: "/runner/smoke-target" },
  );
  return { ...result, commands: result.calls.map(([command]) => command) };
}

describe("Generated verify skill", () => {
  it("lints the skill, then drives every verified feature in turn", () => {
    const { code, out, commands, calls, workspace } = drives();
    expect(code, out).toBe(0);
    expect(commands).toEqual([
      ROOT_INSTALL,
      LINT,
      LIST,
      BROWSER,
      drive("counter"),
      drive("health-route"),
    ]);
    for (const [, cwd] of calls) expect(cwd).toBe(workspace);
  });

  it.each([
    ["uv", "uv sync --frozen --no-install-workspace --no-build"],
    ["go", "go mod download"],
    ["cargo", "cargo build --locked"],
  ])(
    "installs a %s fixture where a drive finds it, without the smoke's variables",
    (tool, install) => {
      const { code, out, calls, commands, workspace } = drives({ tool });
      expect(code, out).toBe(0);
      expect(calls.find(([command]) => command === install)).toEqual([
        install,
        join(workspace, APP),
        "",
      ]);
      expect(commands.slice(-2)).toEqual([drive("counter"), drive("health-route")]);
      const failed = drives({ tool, install: 3 });
      expect(failed.code).toBe(3);
      expect(failed.commands.at(-1)).toBe(install);
    },
  );

  it.each(["composer", "maven"])("drives a %s fixture as the smoke step left it", (tool) => {
    const { code, commands } = drives({ tool });
    expect(code).toBe(0);
    expect(commands).toHaveLength(6);
  });

  it("lints a skill of a tool it has no install for, and says by name that it was not driven", () => {
    const { code, out, commands } = drives({ tool: "bazel" });
    expect(code, out).toBe(0);
    expect(commands).toEqual([ROOT_INSTALL, LINT, LIST]);
    expect(out).toContain(
      `::notice::${SKILL} was checked by verify lint but not driven: this step has no install for bazel`,
    );
  });

  it("runs lint and the doctor for the Electron skill, and names the ticket that keeps it from its drives", () => {
    const { code, out, commands } = drives({ fixture: "electron" });
    const here = (command) => command.replaceAll("/app", "/electron");
    expect(code, out).toBe(0);
    expect(commands).toEqual([ROOT_INSTALL, here(LINT), here(LIST), here(DOCTOR)]);
    expect(out).toContain(
      `::notice::${here(SKILL)} was checked by verify lint and the doctor but not driven: #1250`,
    );
  });

  it("runs lint and the doctor for a draft skill", () => {
    const { code, out, commands } = drives({ answers: { list: ["counter\tdraft", 0] } });
    expect(code, out).toBe(0);
    expect(commands).toEqual([ROOT_INSTALL, LINT, LIST, DOCTOR]);
    expect(out).toContain(`::notice::${SKILL}: counter is a draft, not driven`);
  });

  it("names the draft beside a verified feature it drives", () => {
    const list = ["counter\tverified\nhealth-route\tdraft", 0];
    const { code, out, commands } = drives({ answers: { list } });
    expect(code, out).toBe(0);
    expect(commands.slice(-1)).toEqual([drive("counter")]);
    expect(out).toContain(`::notice::${SKILL}: health-route is a draft, not driven`);
  });

  it("says that a fixture has no skill and installs nothing", () => {
    const { code, out, commands } = drives({ skills: [] });
    expect(code, out).toBe(0);
    expect(commands).toEqual([]);
    expect(out).toContain("::notice::app has no generated verify skill: nothing to drive");
  });

  it.each([
    [
      "two skill folders",
      { skills: ["verify-app", "verify-b"] },
      1,
      "has 2 generated verify skills",
    ],
    ["a failed lint", { answers: { lint: ANSWERS.lint.with(1, 4) } }, 4, ""],
    ["a lint without its line", { answers: { lint: ["", 0] } }, 1, "verify lint"],
    ["a failed list", { answers: { list: ["", 6] } }, 6, ""],
    ["an empty feature list", { answers: { list: ["", 0] } }, 1, "lists no feature"],
    ["a failed drive", { answers: { counter: ANSWERS.counter.with(1, 5) } }, 5, ""],
    [
      "a drive whose ok line is not its last",
      { answers: { counter: ["verify drive counter: ok\ntrailing", 0] } },
      1,
      "app: verify drive counter exited 0 but its last line is not 'verify drive counter: ok'",
    ],
    [
      "another feature's line",
      { answers: { "health-route": ["verify drive counter: ok", 0] } },
      1,
      "verify drive health-route exited 0",
    ],
    [
      "a draft whose doctor fails",
      { answers: { list: ["counter\tdraft", 0], doctor: ANSWERS.doctor.with(1, 7) } },
      7,
      "",
    ],
  ])("is red on %s", (_, scenario, status, message) => {
    const { code, out } = drives(scenario);
    expect(code, out).toBe(status);
    expect(out).toContain(message);
  });

  it("runs last for every tool, after pnpm is set up, and gets no token or secret", () => {
    for (const tool of ["pnpm", "uv", "cargo", "go", "composer", "maven"]) {
      const labels = stepsFor("fixtures", tool).map(label);
      expect(labels.at(-1)).toBe(DRIVE_STEPS[1]);
      expect(labels.filter((name) => name === DRIVE_STEPS[0])).toHaveLength(1);
    }
    expect(Object.keys(STEP.env)).toEqual(["FIXTURE", "TOOL"]);
    expect(STEP.run).not.toContain("${{");
  });

  it("finds one committed skill for every reference fixture that has a folder of them", () => {
    const generated = join(ROOT, "fixtures", "verify-generated");
    for (const name of readdirSync(generated)) {
      expect(readdirSync(join(ROOT, "fixtures", "reference")), name).toContain(name);
      expect(readdirSync(join(generated, name)), name).toEqual([
        expect.stringMatching(/^verify-[a-z0-9-]+$/),
      ]);
    }
  });
});
