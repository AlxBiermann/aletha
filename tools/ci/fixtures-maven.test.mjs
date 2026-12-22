// Exercise the Maven route of the real workflow offline: no JDK, Maven, packages or advisory service.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DRIVE_STEPS,
  ALL,
  LISTED,
  discover,
  fake,
  label,
  runFixtureStep,
  step,
  stepsFor,
  workflow,
} from "./fixtures-workflow.mjs";

const SPRING = "fixtures/reference/spring";
const POM = `${SPRING}/pom.xml`;
const PROPERTIES = `${SPRING}/.mvn/wrapper/maven-wrapper.properties`;
const VERSION = `${SPRING}/.java-version`;
const CHECKSUM = `distributionSha256Sum=${"0a".repeat(32)}\n`;
const pom = (body = "") =>
  `<project xmlns="http://maven.apache.org/POM/4.0.0"><artifactId>a</artifactId>${body}</project>\n`;
const files = {
  [POM]: pom(),
  [`${SPRING}/mvnw`]: "#!/bin/sh\n",
  [PROPERTIES]: `distributionUrl=https://repo.maven.apache.org/x-bin.zip\n${CHECKSUM}`,
  [VERSION]: "21\n",
  [`${SPRING}/src/main/java/App.java`]: "class App {}\n",
  [`${SPRING}/smoke.mjs`]: "",
};
const projects = { ...ALL, ...files };
const incomplete = "spring needs exactly one complete fixture project";
const linked = "reference fixtures cannot contain symlinks or submodules";

function refused({ code, out, fixtures }, message) {
  expect(code, out).toBe(1);
  expect(out).toContain(message);
  expect(fixtures).toBeNull();
}

describe("Maven discovery", () => {
  it("lists the fixture beside the other stacks from the sparse checkout, without its sources", () => {
    const { code, out, fixtures, repo } = discover(projects);
    expect(code, out).toBe(0);
    const [python, rust, react] = LISTED;
    expect(fixtures).toEqual([python, rust, { fixture: "spring", tool: "maven" }, react]);
    expect(existsSync(join(repo, PROPERTIES))).toBe(true);
    expect(existsSync(join(repo, SPRING, "src"))).toBe(false);
  });

  it.each([
    ["a missing pom.xml", { [POM]: null }],
    ["a missing mvnw", { [`${SPRING}/mvnw`]: null }],
    ["missing wrapper properties", { [PROPERTIES]: null }],
    ["a missing .java-version", { [VERSION]: null }],
    ["a package.json beside it", { [`${SPRING}/package.json`]: "{}" }],
    [
      "a complete Go project beside it",
      { [`${SPRING}/go.mod`]: "go 1.27.5\n", [`${SPRING}/go.sum`]: "" },
    ],
  ])("refuses %s", (_, change) => {
    refused(discover({ ...projects, ...change }), incomplete);
  });

  it.each([
    ["no checksum", "distributionType=only-script\n"],
    ["a commented checksum", `# ${CHECKSUM}`],
    ["a short checksum", "distributionSha256Sum=0a0a\n"],
    ["two checksums", CHECKSUM + CHECKSUM],
  ])("refuses a wrapper with %s", (_, text) => {
    refused(discover({ ...projects, [PROPERTIES]: text }), "must pin the distribution");
  });

  it.each(["extensions.xml", "maven.config", "wrapper/maven-wrapper.jar"])(
    "refuses .mvn/%s",
    (path) => {
      refused(discover({ ...projects, [`${SPRING}/.mvn/${path}`]: "" }), ".mvn/ must hold only");
    },
  );

  it.each(["latest", "21-ea", "21 ", "21\n17", ""])("refuses the JDK version %j", (text) => {
    refused(discover({ ...projects, [VERSION]: text }), ".java-version must hold one JDK version");
  });

  it.each([
    "<modules><module>m</module></modules>",
    "<profiles><profile/></profiles>",
    "<repositories><repository/></repositories>",
    "<pluginRepositories><pluginRepository/></pluginRepositories>",
    "<dependencies><dependency><systemPath>x.jar</systemPath></dependency></dependencies>",
  ])("refuses a POM the audit cannot follow: %s", (body) => {
    refused(discover({ ...projects, [POM]: pom(body) }), "the fixture audit cannot follow them");
  });

  it("refuses a nested module and a POM that is not XML", () => {
    refused(discover({ ...projects, [`${SPRING}/m/pom.xml`]: pom() }), "nested Maven modules");
    refused(discover({ ...projects, [POM]: "<project" }), "pom.xml is not XML");
  });

  it("refuses a link in place of the wrapper, its properties or .mvn", () => {
    const wrapper = `${SPRING}/mvnw`;
    refused(discover({ ...projects, [wrapper]: null }, { [wrapper]: "../x/mvnw" }), linked);
    refused(discover({ ...projects, [PROPERTIES]: null }, { [PROPERTIES]: "/x" }), linked);
    const folder = `${SPRING}/.mvn`;
    refused(discover({ ...projects, [PROPERTIES]: null }, { [folder]: "../elsewhere" }), linked);
  });
});

const maven = { fixture: "spring", files, variables: ["MAVEN_USER_HOME", "MAVEN_ARGS"] };
const BUILD = "mvnw -B package -DskipTests";

function smoke({
  java = 'openjdk version "21.0.13" 2026-10-24',
  build = 0,
  output = "smoke ok: spring",
  status = 0,
} = {}) {
  return runFixtureStep(
    maven,
    step("fixtures", "Smoke").run,
    ({ bin, record }) => {
      fake(bin, "java", `echo '${java}' >&2`);
      fake(join(dirname(bin), "workspace", SPRING), "mvnw", `${record}\nexit ${build}`);
      fake(bin, "node", `${record}\nprintf '%s\\n' "$OUTPUT"\nexit ${status}`);
    },
    { TOOL: "maven", CI: "1", OUTPUT: output, MAVEN_ARGS: "-o" },
  );
}

const commands = ({ calls }) => calls.map(([command]) => command);

describe("Maven smoke", () => {
  it("sets up the fixture's JDK by the pinned action, without a cache or a token", () => {
    const steps = stepsFor("fixtures", "maven");
    expect(steps.map(label)).toEqual([
      "actions/checkout",
      "actions/setup-java",
      "actions/setup-node",
      "Smoke",
      ...DRIVE_STEPS,
    ]);
    expect(steps[1].uses).toBe("actions/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880");
    expect(steps[1].with).toEqual({
      distribution: "temurin",
      "java-version-file": "fixtures/reference/${{ matrix.fixture }}/.java-version",
      token: "",
    });
  });

  it("builds with the wrapper into empty folders, then runs the smoke", () => {
    const result = smoke();
    expect(result.code, result.out).toBe(0);
    expect(commands(result)).toEqual([BUILD, "node smoke.mjs"]);
    const work = dirname(result.calls[0][2]);
    expect(work.startsWith(join(result.root, "runner", "maven."))).toBe(true);
    for (const [, cwd, home, args] of result.calls) {
      expect(cwd).toBe(join(result.workspace, SPRING));
      expect(home).toBe(join(work, "home"));
      expect(args).toBe(`-Dmaven.repo.local=${join(work, "repository")}`);
    }
  });

  it.each([
    ["another JDK", { java: 'openjdk version "210.1" 2026-10-24' }, 1, "java is not the 21", []],
    ["no JDK", { java: "Unable to locate a Java Runtime." }, 1, "java is not the 21", []],
    ["a failed build", { build: 4 }, 4, "", [BUILD]],
  ])("stops before the smoke on %s", (_, scenario, status, message, ran) => {
    const result = smoke(scenario);
    expect(result.code, result.out).toBe(status);
    expect(result.out).toContain(message);
    expect(commands(result)).toEqual(ran);
  });

  it.each([
    ["smoke ok: spring", 9, 9],
    ["smoke ok: spring\ntrailing", 0, 1],
    ["smoke ok: spring-2", 0, 1],
  ])("refuses smoke output %j with status %i", (output, status, expected) => {
    const { code, out } = smoke({ output, status });
    expect(code, out).toBe(expected);
  });
});

const found = (name, version, vulnerabilities) => ({ package: { name, version }, vulnerabilities });
const report = (...packages) => JSON.stringify({ results: [{ packages }] });
/** The POM's own entry has no version; the resolved one has. */
const CLEAN = report(found("s:web", ""), found("s:web", "4.2.1"), found("t:core", "11.0.30"));

function audit(text, status) {
  return runFixtureStep(
    { ...maven, files: { ...files, [`${SPRING}/osv-scanner.toml`]: "[[IgnoredVulns]]\n" } },
    step("audit", "Maven audit").run,
    ({ runnerTemp, record }) => {
      writeFileSync(join(runnerTemp, "report"), text);
      const scanner = `${record}\ncp osv-scanner.toml "${runnerTemp}/config"`;
      const print = `cat "${runnerTemp}/report"\nexit ${status}`;
      fake(join(runnerTemp, "osv-scanner"), "osv-scanner", `${scanner}\n${print}`);
    },
  );
}

describe("Maven audit", () => {
  it("runs the scanner alone, from a fresh folder with an empty config of its own", () => {
    const names = ["actions/checkout", "Install OSV-Scanner", "Maven audit"];
    expect(stepsFor("audit", "maven").map(label)).toEqual(names);
    const { code, out, calls, workspace, root } = audit(CLEAN, 0);
    expect(code, out).toBe(0);
    expect(out).toContain("fixture spring: OSV-Scanner found no vulnerability in 2 packages");
    const [[command, cwd]] = calls;
    expect(command).toBe(
      `osv-scanner scan source --config osv-scanner.toml --format json --all-packages --lockfile pom.xml:${join(workspace, POM)}`,
    );
    expect(cwd.startsWith(join(root, "runner", "maven-audit."))).toBe(true);
    expect(readFileSync(join(root, "runner/config"), "utf8")).toBe("");
  });

  it.each([1, 0])("is red with each advisory on exit %i", (status) => {
    const list = [{ id: "GHSA-1", summary: "Smuggling" }, { id: "GHSA-2" }];
    const { code, out } = audit(report(found("t:core", "10.1.16", list)), status);
    expect(code).toBe(1);
    expect(out).toContain("GHSA-1 t:core 10.1.16: Smuggling");
    expect(out).toContain("GHSA-2 t:core 10.1.16: ");
    expect(out).toContain("::error::fixture spring: OSV-Scanner reports 2 vulnerabilities");
  });

  it.each([
    ["an unreachable service", report(), 127],
    ["no report on exit 0", "", 0],
    ["a report without packages", report(), 0],
    ["a dependency it did not resolve", report(found("s:web", ""), found("t:core", "11")), 0],
    ["another shape", '{"results":"none"}', 0],
    ["a clean report with a failing exit", CLEAN, 127],
  ])("fails without claiming a finding on %s", (_, text, status) => {
    const { code, out } = audit(text, status);
    expect(code).toBe(1);
    expect(out).toContain(`OSV-Scanner exited ${status} without a complete report`);
    expect(out).not.toContain("OSV-Scanner reports");
  });

  it("installs the scanner only when the download has the pinned checksum", () => {
    const install = step("audit", "Install OSV-Scanner");
    expect(install.env.URL).toMatch(
      /^https:\/\/github\.com\/google\/osv-scanner\/releases\/download\/v2\.8\.0\//,
    );
    const { code, out, root } = runFixtureStep(
      maven,
      install.run,
      ({ bin, record }) =>
        fake(bin, "curl", `${record}\nwhile [[ "$1" != -o ]]; do shift; done\necho evil > "$2"`),
      install.env,
    );
    expect(code).toBe(1);
    expect(out).toContain(`not the pinned ${install.env.SHA256}`);
    expect(existsSync(join(root, "runner/osv-scanner/osv-scanner"))).toBe(true);
  });

  it("gives no Maven step a token or an expression in its script", () => {
    for (const s of [...stepsFor("fixtures", "maven"), ...stepsFor("audit", "maven")]) {
      expect(JSON.stringify(s), label(s)).not.toMatch(/github\.token|secrets\./);
      expect(s.run ?? "", label(s)).not.toContain("${{");
    }
    expect(workflow.permissions).toEqual({ contents: "read" });
  });
});
