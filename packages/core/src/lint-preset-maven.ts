/**
 * Java's lint preset on Maven: Checkstyle with the ratchet's thresholds and SpotBugs, each by its
 * Maven plugin at a version pinned here. Maven's own configuration events show what a goal really
 * used, so a POM that skips, narrows or redirects one ends the step red. `-T1` keeps the events of
 * one goal together, whatever `.mvn/maven.config` says. See
 * docs/architecture/init-gate.md, "Maven: Checkstyle and SpotBugs".
 */
import { REPORTS } from "./init-sarif-step.ts";
import type { SarifStep } from "./init-sarif-step.ts";
import type { LintConfigFile, LintPresetRow } from "./lint-preset.ts";

/** Checkstyle counts enclosing statements of the same kind: the fourth has three ancestors. */
export const CHECKSTYLE_CONFIG: LintConfigFile = {
  path: ".aletha/ratchet/checkstyle.xml",
  text: `<?xml version="1.0"?>
<!DOCTYPE module PUBLIC "-//Checkstyle//DTD Checkstyle Configuration 1.3//EN"
    "https://checkstyle.org/dtds/configuration_1_3.dtd">
<module name="Checker">
  <module name="FileLength">
    <property name="max" value="400"/>
  </module>
  <module name="TreeWalker">
    <module name="CyclomaticComplexity">
      <property name="max" value="10"/>
    </module>
    <module name="NestedIfDepth">
      <property name="max" value="2"/>
    </module>
    <module name="NestedForDepth">
      <property name="max" value="2"/>
    </module>
    <module name="NestedTryDepth">
      <property name="max" value="2"/>
    </module>
    <module name="ParameterNumber">
      <property name="max" value="4"/>
    </module>
    <module name="MethodLength">
      <property name="max" value="60"/>
      <property name="countEmpty" value="false"/>
    </module>
  </module>
</module>
`,
};

/** Maven expressions, expanded per module: the reactor's root folder and the module's coordinate. */
const ROOT = "${maven.multiModuleProjectDirectory}";
const MODULE_ID = "${project.groupId}@${project.artifactId}@${project.version}";

/** Makes Maven log each goal's effective configuration, also with `-q`. */
const CONFIGURATION_EVENTS =
  "-Dorg.slf4j.simpleLogger.log.org.apache.maven.plugin.internal.DefaultMavenPluginManager=debug";

/** Adds the folder `sources` to each module's source roots for this invocation, and logs it. */
function addSource(sources: string): string {
  return `org.codehaus.mojo:build-helper-maven-plugin:3.9.0:add-source '-Dsources=${sources}'`;
}

/** `--fail-never`, which `.mvn/maven.config` can hold, ends a run with a failed module with 0. */
const FAILED_MODULE = `/^\\[ERROR\\] Failed to execute goal / { bad = "a failed module" }`;

/** A failed Maven run ends the step with Maven's exit and its error lines, never the whole trace. */
const ERRORS_ONLY = `|| { status=$?; printf '%s\\n' "$trace" | grep '^\\[ERROR\\]' >&2; exit "$status"; };`;

/**
 * A POM can skip Checkstyle, redirect its output or change its rules despite -D. Read Maven's
 * own configuration events, not a second output plugin (its paths can be overridden too).
 * Each coordinate must occur twice, once per goal, with exactly one fresh report. Only stdout
 * from the plugin manager is inspected; never print or persist the configuration trace.
 */
function checkstyleReports(): string {
  return [
    `set -- ${REPORTS}*.sarif && printf '%s\\n' "$trace" |`,
    `awk -v root="$(pwd -P)/" -v count="$#" '`,
    FAILED_MODULE,
    `$1 == "[DEBUG]" && $2 == "(f)" {`,
    `if ($3 == "project" && $5 == "MavenProject:") { id=$6; gsub(/:/,"@",id); seen[id]++ }`,
    `if ($3 == "configLocation") { configs++; sub(/^.*configLocation = /,"");`,
    `if ($0 != root "${CHECKSTYLE_CONFIG.path}") bad="conflicting configLocation" }`,
    `if ($3 == "includes") { patterns++; if ($5 != "**/*.java") bad="restricted includes" }`,
    `if ($3 == "sourceDirectories" || $3 == "excludes" ||`,
    `($3 == "excludeGeneratedSources" && $5 != "false")) bad="overridden source selection";`,
    `if ($3 == "skipAddSource" || $3 == "skip" || $3 == "skipExec") {`,
    `flags++; if ($5 != "false") bad="skipped goal" } }`,
    `END { for (id in seen) { modules++; file="${REPORTS}checkstyle-" id ".sarif";`,
    `if (seen[id] != 2 || (getline line < file) != 1) bad="missing report for " id; close(file) }`,
    `if (!modules || modules != count || configs != modules || patterns != modules || flags != 3*modules || bad) {`,
    `print "Checkstyle: incomplete reactor or POM override:", bad; exit 1 } }' >&2`,
  ].join(" ");
}

/**
 * The plugin has no user property for `includeTestSourceDirectory`. Add each project's test
 * source directory to its source roots for this invocation only. Single quotes leave expansion
 * to Maven: one root config and one log per reactor coordinate, even with repeated artifact ids.
 */
function checkstyleRun(maven: string): string {
  return [
    "cd -P . &&",
    `trace=$(${maven} -B -q -T1 ${addSource("${project.build.testSourceDirectory}")}`,
    CONFIGURATION_EVENTS,
    "org.apache.maven.plugins:maven-checkstyle-plugin:3.6.0:check",
    `'-Dcheckstyle.config.location=${ROOT}/${CHECKSTYLE_CONFIG.path}'`,
    "'-Dcheckstyle.includes=**/*.java'",
    "-Dcheckstyle.output.format=sarif -Dcheckstyle.failOnViolation=false",
    "-Dcheckstyle.consoleOutput=false -Dcheckstyle.console=false",
    "-Dcheckstyle.includeResources=false -Dcheckstyle.includeTestResources=false",
    `'-Dcheckstyle.output.file=${ROOT}/${REPORTS}checkstyle-${MODULE_ID}.sarif')`,
    ERRORS_ONLY,
    checkstyleReports(),
  ].join(" ");
}

const SPOTBUGS_GOAL = "com.github.spotbugs:spotbugs-maven-plugin:4.10.5.0:spotbugs";

/** The parameters of the SpotBugs goal that make it report less; Maven logs one only when it is set. */
const SPOTBUGS_NARROWING =
  "visitors|omitVisitors|chooseVisitors|onlyAnalyze|maxRank|userPrefs|(include|exclude)FilterFile|excludeBugsFile";

/**
 * SpotBugs writes no log for a module without classes, so a missing one is read against the
 * module's class folder and its source roots, which the compile and add-source events name: a
 * module with Java sources must have run the compiler, which fails on errors, and have classes (a
 * `package-info.java` alone makes none; a parent POM has neither). Each `SPOTBUGS_GOAL` event must
 * name the report the step asked for, the folder the module compiled into, and no parameter that
 * hides findings; a module that logged any goal must have one.
 */
function spotbugsReports(): string {
  return [
    `printf '%s\\n' "$trace" | awk -v root="$(pwd -P)/" '`,
    `function quote(path) { gsub(/\\047/, "\\047\\\\\\\\\\047\\047", path); return " \\047" path "\\047" }`,
    `function found(folders, test, one) { find = "find" folders " " test " 2>/dev/null";`,
    `one = (find | getline line) > 0; close(find); return one }`,
    FAILED_MODULE,
    `/^\\[DEBUG\\] Configuring mojo execution / { goal = $5; split("", v); next }`,
    `$1 == "[DEBUG]" && ($2 == "(f)" || $2 == "(s)") { key = $3; sub(/^[^=]*= /, ""); v[key] = $0; next }`,
    `!/^\\[DEBUG\\] -- end configuration --/ { next }`,
    `{ split(v["project"], project, " "); id = project[2]; gsub(/:/, "@", id); if (id != "") logged[id] }`,
    `goal ~ /:(compile|add-source):/ { list = v[goal ~ /:compile:/ ? "compileSourceRoots" : "sources"];`,
    `count = split(substr(list, 2, length(list) - 2), folder, ", ");`,
    `for (i = 1; i <= count; i++) roots[id] = roots[id] quote(folder[i]) }`,
    `goal ~ /:maven-compiler-plugin:[^:]*:compile:/ { compiled[id]++; into[id, v["outputDirectory"]]++;`,
    `if (v["skipMain"] == "true") bad = "skipped compiler in " id;`,
    `if (v["failOnError"] == "false") bad = "a compiler that ignores errors in " id }`,
    `index(goal, "${SPOTBUGS_GOAL}:default-cli") {`,
    `modules++; delete logged[id]; classes = v["classFilesDirectory"]; name = "spotbugs-" id ".sarif";`,
    `for (key in v) if (key ~ /^(${SPOTBUGS_NARROWING})$/ || (key ~ /^(include|exclude)(Filter|Bugs)Files$/ && v[key] != "[]"))`,
    `bad = "restricted analysis by " key " in " id;`,
    `if (v["skip"] != "false") bad = "skipped goal in " id;`,
    `if (v["effort"] !~ /^(Default|More|Max)$/ || v["threshold"] !~ /^(Default|Medium|Low)$/)`,
    `bad = "restricted analysis by effort or threshold in " id;`,
    `if (v["failOnError"] != "true" || v["includeTests"] != "false" || v["addSourceDirs"] != "true" || v["sarifFullPath"] != "false")`,
    `bad = "overridden goal in " id;`,
    `if (v["sarifOutput"] != "true" || v["skipEmptyReport"] != "false" || v["sarifOutputFilename"] != name ||`,
    `v["sarifOutputDirectory"] "/" != root "${REPORTS}") bad = "redirected report in " id;`,
    `if (compiled[id] && !((id, classes) in into)) bad = "conflicting classFilesDirectory in " id;`,
    `report = (getline line < (root "${REPORTS}" name)) == 1; logs += report;`,
    `if (!bad && !report && found(quote(classes), "-name \\047*.class\\047")) bad = "missing report for " id;`,
    `if (!bad && !(report && compiled[id]) && roots[id] != "" &&`,
    `found(roots[id], "-name \\047*.java\\047 ! -name package-info.java"))`,
    `bad = (compiled[id] ? "sources without classes in " : "sources not compiled in ") id }`,
    `END { for (id in logged) if (!bad) bad = "no SpotBugs run in " id;`,
    `if (!bad && !logs) bad = modules ? "no module has classes" : "no goal was logged";`,
    `if (bad) { print "SpotBugs: incomplete reactor or POM override: " bad; exit 1 } }' >&2`,
  ].join(" ");
}

/**
 * SpotBugs over the main classes of every module, compiled first. `addSourceDirs` makes the log
 * name each source file below its module's source folders; without it two modules' files of one
 * name would be one file at the root. Adding the source folder a module already has changes nothing
 * and makes Maven log it, also when no compiler runs.
 */
function spotbugsRun(maven: string): string {
  return [
    `cd -P . && trace=$(${maven} -B -q -T1 compile`,
    addSource("${project.build.sourceDirectory}"),
    SPOTBUGS_GOAL,
    CONFIGURATION_EVENTS,
    "-Dspotbugs.sarifOutput=true -Dspotbugs.addSourceDirs=true",
    `'-Dspotbugs.sarifOutputDirectory=${ROOT}/${REPORTS}'`,
    `'-Dspotbugs.sarifOutputFilename=spotbugs-${MODULE_ID}.sarif')`,
    ERRORS_ONLY,
    spotbugsReports(),
  ].join(" ");
}

/** Both steps run by `maven`: their versions are pinned in the gate, so its change admits rules. */
function mavenSteps(maven: string): SarifStep[] {
  const pinned = { phase: "exec", admission: [".aletha/gate.json", "pom.xml"] } as const;
  return [
    { id: "checkstyle", run: checkstyleRun(maven), ...pinned },
    { id: "spotbugs", run: spotbugsRun(maven), ...pinned },
  ];
}

export const MAVEN: LintPresetRow = {
  steps: mavenSteps("mvn"),
  configs: [CHECKSTYLE_CONFIG],
  instead: ["mvnw", mavenSteps("./mvnw")],
};
