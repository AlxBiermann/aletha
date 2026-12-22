// Exercise the Gradle route of the real workflow offline: no JDK, Gradle, Android SDK or emulator.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL,
  DRIVE_STEPS,
  GRADLE,
  LISTED,
  discover,
  fake,
  label,
  runFixtureStep,
  step,
  stepsFor,
} from "./fixtures-workflow.mjs";

const MOBILE = "fixtures/reference/mobile";
const BUILD_FILE = `${MOBILE}/build.gradle`;
const JAR = `${MOBILE}/gradle/wrapper/gradle-wrapper.jar`;
const PROPERTIES = `${MOBILE}/gradle/wrapper/gradle-wrapper.properties`;
const METADATA = `${MOBILE}/gradle/verification-metadata.xml`;
const projects = { ...ALL, ...GRADLE };

function refused({ code, out, fixtures }, message) {
  expect(code, out).toBe(1);
  expect(out).toContain(message);
  expect(fixtures).toBeNull();
}

describe("Gradle discovery", () => {
  it("lists the app beside the other stacks from the sparse checkout, without its sources", () => {
    const { code, out, fixtures, repo } = discover(projects);
    expect(code, out).toBe(0);
    expect(fixtures).toEqual([{ fixture: "mobile", tool: "gradle" }, ...LISTED]);
    expect(existsSync(join(repo, JAR))).toBe(true);
    expect(existsSync(join(repo, MOBILE, "src"))).toBe(false);
  });

  it.each(
    Object.keys(GRADLE)
      .filter((path) => !/src\/|smoke\.mjs$/.test(path))
      .map((path) => [path.slice(MOBILE.length + 1), { [path]: null }]),
  )("refuses the app without its %s", (_, change) => {
    refused(discover({ ...projects, ...change }), "mobile needs exactly one complete fixture");
  });

  it("refuses a second stack beside it", () => {
    refused(discover({ ...projects, [`${MOBILE}/package.json`]: "{}" }), "exactly one complete");
    refused(discover({ ...projects, [`${MOBILE}/pom.xml`]: "<project/>" }), "exactly one complete");
  });

  it.each([
    "app/build.gradle",
    "more.gradle",
    "build.gradle.kts",
    "gradle.properties",
    "local.properties",
    "buildSrc/src/main/java/A.java",
    "gradle/libs.versions.toml",
    "gradle/wrapper/other.jar",
  ])("refuses %s, which would configure the build too", (path) => {
    refused(discover({ ...projects, [`${MOBILE}/${path}`]: "" }), "may configure a Gradle fixture");
  });

  it.each([
    ["another wrapper", { [JAR]: "PK" }, "gradle-wrapper.jar is not the one"],
    ["a wrapper without a checksum", { [PROPERTIES]: "distributionBase=x\n" }, "must pin"],
    [
      "a JDK that is no version",
      { [`${MOBILE}/.java-version`]: "latest\n" },
      ".java-version must hold one JDK version",
    ],
    ["metadata that is no XML", { [METADATA]: "<v" }, "verification-metadata.xml is not XML"],
    [
      "metadata that checks nothing",
      { [METADATA]: "<v><verify-metadata>false</verify-metadata></v>" },
      "must check every download",
    ],
    [
      "metadata that trusts by name",
      { [METADATA]: "<v><verify-metadata>true</verify-metadata><trusted-artifacts/></v>" },
      "trust none without a checksum",
    ],
    [
      "an app with dependencies",
      { [BUILD_FILE]: 'dependencies {\n    implementation "a:b:1"\n}\n' },
      "the fixture audit cannot follow them",
    ],
    [
      "a script from elsewhere",
      { [BUILD_FILE]: 'apply from: "https://example.com/x.gradle"\n' },
      "the fixture audit cannot follow them",
    ],
  ])("refuses %s", (_, change, message) => {
    refused(discover({ ...projects, ...change }), message);
  });

  it("refuses a link in place of the wrapper", () => {
    const links = { [`${MOBILE}/gradlew`]: "../x/gradlew" };
    refused(
      discover({ ...projects, [`${MOBILE}/gradlew`]: null }, links),
      "cannot contain symlinks",
    );
  });
});

const BUILD = "gradlew --no-daemon --console=plain assembleDebug";

function smoke({ java = "21.0.13", build = 0, output = "smoke ok: mobile" } = {}) {
  return runFixtureStep(
    { fixture: "mobile", files: GRADLE, variables: ["GRADLE_USER_HOME"] },
    step("fixtures", "Smoke").run,
    ({ bin, record }) => {
      fake(bin, "java", `echo 'openjdk version "${java}" 2026-10-24' >&2`);
      fake(join(dirname(bin), "workspace", MOBILE), "gradlew", `${record}\nexit ${build}`);
      fake(bin, "node", `${record}\nprintf '%s\\n' "$OUTPUT"`);
    },
    { TOOL: "gradle", CI: "1", OUTPUT: output },
  );
}

const commands = ({ calls }) => calls.map(([command]) => command);

describe("the jobs of a Gradle fixture", () => {
  it("set up its JDK, build it into an empty home and run the smoke", () => {
    expect(stepsFor("fixtures", "gradle").map(label)).toEqual([
      "actions/checkout",
      "actions/setup-java",
      "actions/setup-node",
      "Smoke",
      ...DRIVE_STEPS,
    ]);
    const result = smoke();
    expect(result.code, result.out).toBe(0);
    expect(commands(result)).toEqual([BUILD, "node smoke.mjs"]);
    for (const [, cwd, home] of result.calls) {
      expect(cwd).toBe(join(result.workspace, MOBILE));
      expect(home.startsWith(join(result.root, "runner", "gradle."))).toBe(true);
    }
  });

  it.each([
    ["another JDK", { java: "17.0.1" }, 1, []],
    ["a failed build", { build: 3 }, 3, [BUILD]],
    ["a smoke of another app", { output: "smoke ok: spring" }, 1, [BUILD, "node smoke.mjs"]],
  ])("are red on %s", (_, scenario, status, ran) => {
    const result = smoke(scenario);
    expect(result.code, result.out).toBe(status);
    expect(commands(result)).toEqual(ran);
  });

  it("lint its skill and say that no emulator drives it", () => {
    const skill = "fixtures/verify-generated/mobile/verify-reference-app";
    const { code, out, calls } = runFixtureStep(
      { fixture: "mobile", files: { [`${skill}/SKILL.md`]: "" }, variables: [] },
      step("fixtures", "Generated verify skill").run,
      ({ bin, record }) => {
        fake(bin, "pnpm", record);
        fake(
          bin,
          "node",
          `${record}\n[[ "$*" == *" lint "* ]] && echo "verify lint ok: verify-reference-app (1)" || printf 'counter\\tverified\\n'`,
        );
      },
      { TOOL: "gradle" },
    );
    expect(code, out).toBe(0);
    expect(out).toContain("not driven: this job has no Android emulator");
    expect(calls.map(([command]) => command).join("\n")).not.toContain(" drive ");
  });

  it("say what the audit does not cover", () => {
    expect(stepsFor("audit", "gradle").map(label)).toEqual(["actions/checkout", "Gradle audit"]);
    const { code, out } = runFixtureStep(
      { fixture: "mobile", files: {}, variables: [] },
      step("audit", "Gradle audit").run,
      () => undefined,
    );
    expect(code).toBe(0);
    expect(out).toContain("the app has no dependency to audit");
  });
});
