/**
 * Java's lint preset on Gradle: Checkstyle with the ratchet's thresholds and SpotBugs, each by an
 * init script `init` writes under `.aletha/ratchet/`, so no build script of the repository
 * changes. See docs/architecture/init-gate.md, "Gradle: Checkstyle and SpotBugs".
 */
import { REPORTS } from "./init-sarif-step.ts";
import type { SarifStep } from "./init-sarif-step.ts";
import { CHECKSTYLE_CONFIG } from "./lint-preset-maven.ts";
import type { LintConfigFile, LintPresetRow } from "./lint-preset.ts";

/** The newest Checkstyle that runs on JDK 17, the oldest JDK Gradle 9 runs on. */
const CHECKSTYLE = "checkstyle:12.3.1";
const SPOTBUGS = "spotbugs:4.10.5";

/** What an init script needs to know of its tool; the rest is `initScript`. */
interface GradleTool {
  readonly id: "checkstyle" | "spotbugs";
  /** The script's first comment lines. */
  readonly about: readonly string[];
  /** The init script's own dependency that holds the task type, when Gradle has none. */
  readonly plugin?: string;
  readonly dependencies: readonly string[];
  /** Groovy that sets `input`, the files the tool must analyse in `project`, or returns. */
  readonly input: string;
  /** Groovy that creates and configures `task`, writing its report to `log`. */
  readonly task: string;
  /** Groovy expressions of the configured `task`: the files it took, and its settings. */
  readonly taken: string;
  readonly settings: string;
  /** Groovy expression of what the input was made from, for the step to judge; empty for sources. */
  readonly origin: string;
}

/**
 * The script gives every project a task of the tool's Gradle type, apart from any the build
 * defines, and configures it once every project is evaluated. `aletha<Tool>` then writes one line
 * per project of what each task really did into `projects.tsv`: its path, how it ended, its input
 * files, those it left out, its settings, its report and the origin of its input. The step judges
 * those lines (`gradleStep`), so a build script that still changed a task is seen. The tool comes
 * from the plugin portal, whatever repositories the build declares. A report names files of this
 * checkout, so none is stored in or taken from the build cache.
 */
function initScript(tool: GradleTool): LintConfigFile {
  const { id, about, plugin, dependencies, input, task, taken, settings, origin } = tool;
  const name = `aletha${id[0]?.toUpperCase() ?? ""}${id.slice(1)}`;
  const classpath = plugin === undefined ? "" : `\n  dependencies { classpath '${plugin}' }`;
  const engine = dependencies.map((one) => `  initscript.dependencies.create('${one}')`);
  const text = String.raw`${about.map((line) => `// ${line}`).join("\n")}
initscript {
  repositories { gradlePluginPortal() }${classpath}
}

def engine = initscript.configurations.detachedConfiguration(
${engine.join(",\n")}
)
def reports = new File(gradle.startParameter.currentDir, System.getProperty('aletha.reports'))

if (gradle.parent == null) {
  gradle.projectsEvaluated {
    def runs = []
    gradle.rootProject.allprojects { project ->
      def sourceSets = project.extensions.findByName('sourceSets')
${indent(input)}
      def log = new File(reports, '${id}-' + runs.size() + '.sarif')
${indent(task)}
      task.enabled = true
      task.setOnlyIf { true }
      task.outputs.doNotCacheIf('its report names files of this checkout') { true }
      task.ignoreFailures = true
      runs << [task: task, input: input, log: { task.reports.sarif.outputLocation.get() },
        taken: { ${taken} }, settings: { ${settings} },
        origin: { ${origin} }]
    }
    gradle.rootProject.tasks.create('${name}') {
      dependsOn runs*.task
      doLast {
        new File(reports, 'projects.tsv').text = runs.collect { run ->
          def end = run.task.state.skipMessage ?: 'done'
          def left = run.input.files - run.taken()
          def files = [run.input.files.size(), left.size()]
          ([run.task.path, end] + files + [run.settings(), run.log(), run.origin()]).join('\t') + '\n'
        }.join()
      }
    }
  }
}
`;
  return { path: `.aletha/ratchet/${id}.init.gradle`, text };
}

/** `code` as it stands in the closure over the projects. */
function indent(code: string): string {
  return code.replace(/^/gm, "      ");
}

const CHECKSTYLE_SCRIPT = initScript({
  id: "checkstyle",
  about: [
    "Written by aletha init: runs Checkstyle with checkstyle.xml over the Java sources of every",
    "project for the ratchet. The build's own Checkstyle tasks and settings stay as they are.",
  ],
  dependencies: [`com.puppycrawl.tools:${CHECKSTYLE}`],
  input: `if (sourceSets == null) return
def input = project.files(sourceSets.collect { it.allJava })`,
  task: `def config = new File(initscript.sourceFile.parentFile, 'checkstyle.xml')
def task = project.tasks.create('alethaCheckstyleProject', Checkstyle)
task.source = input
task.includes = ['**/*.java']
task.excludes = []
task.classpath = project.files()
task.checkstyleClasspath = engine
task.configFile = config
task.configDirectory = config.parentFile
task.javaLauncher = project.extensions.getByName('javaToolchains').launcherFor {
  languageVersion = JavaLanguageVersion.of(JavaVersion.current().majorVersion)
}
task.showViolations = false
task.reports.each { it.required = false }
task.reports.sarif.required = true
task.reports.sarif.outputLocation = log`,
  taken: "task.source.files",
  settings: "[task.checkstyleClasspath.files.first().name, task.configFile].join(' ')",
  origin: "''",
});

const SPOTBUGS_SCRIPT = initScript({
  id: "spotbugs",
  about: [
    "Written by aletha init: runs SpotBugs over the main classes of every project for the ratchet.",
    "The build's own SpotBugs tasks and settings stay as they are.",
  ],
  plugin: "com.github.spotbugs.snom:spotbugs-gradle-plugin:6.5.15",
  dependencies: [`com.github.spotbugs:${SPOTBUGS}`, "org.slf4j:slf4j-simple:2.0.17"],
  input: `def main = sourceSets?.findByName('main')
if (main == null) return
def input = main.output.classesDirs.asFileTree.matching { include '**/*.class' }
def javac = project.tasks.named(main.compileJavaTaskName).get()`,
  task: `def task = project.tasks.create('alethaSpotbugsProject', com.github.spotbugs.snom.SpotBugsTask)
task.classDirs.from(main.output.classesDirs)
task.sourceDirs.from(main.allSource.sourceDirectories)
task.auxClassPaths.from(main.compileClasspath, main.runtimeClasspath)
task.useAuxclasspathFile = true
task.auxclasspathFile = new File(task.temporaryDir, 'auxclasspath')
task.analyseClassFile = new File(task.temporaryDir, 'classes')
task.spotbugsClasspath.setFrom(engine)
task.pluginJarFiles.setFrom()
def lists = ['visitors', 'omitVisitors', 'chooseVisitors', 'onlyAnalyze', 'extraArgs', 'jvmArgs']
def values = ['includeFilter', 'excludeFilter', 'baselineFile', 'effort', 'reportLevel']
lists.each { task[it].set([]) }
(values + 'launcher').each { task[it].set(project.provider { null }) }
task.showStackTraces = false
task.projectName = project.path
task.release = ''
task.reports.create('sarif') {
  required = true
  outputLocation = log
}`,
  taken: "task.classes.files",
  settings: `([task.spotbugsClasspath.files.first().name] +
          (lists + values).findAll { task[it].present && task[it].get() != [] }).join(' ')`,
  // a package-info.java alone makes no class
  origin: `[main.allJava.files.count { it.name != 'package-info.java' },
          javac.state.executed ? (javac.state.skipMessage ?: 'done') : 'not-run',
          javac.options.failOnError].join(' ')`,
});

/** The settings `initScript` reports for an unchanged task, as an awk expression. */
const SETTINGS = {
  checkstyle: `"${CHECKSTYLE.replace(":", "-")}.jar " root "${CHECKSTYLE_CONFIG.path}"`,
  spotbugs: `"${SPOTBUGS.replace(":", "-")}.jar"`,
} as const;

/**
 * An awk rule for a project whose Java sources did not all become the classes SpotBugs reads:
 * without it a project that failed to compile has no input and passes. Another compiler can take
 * the Java files (Groovy's or Scala's joint compilation), so `NO-SOURCE` is fine with classes.
 */
const SPOTBUGS_ORIGIN = [
  `{ split($7, java, " "); if (java[1] != 0) {`,
  `if (java[3] != "true") bad = "a compiler that ignores errors for " $1;`,
  `else if (java[2] !~ /^(done|UP-TO-DATE|FROM-CACHE|NO-SOURCE)$/) bad = "sources not compiled for " $1 " (" java[2] ")";`,
  `else if ($3 == 0) bad = "sources without classes for " $1 } }`,
].join(" ");

/**
 * Gradle in the physical working directory with the tool's init script. The two features that
 * would leave projects out or refuse the script (configuration on demand, the configuration
 * cache) are off for this run. The step then judges `projects.tsv`: every task ran, on every
 * input file, with the script's settings, and its report is there; a project without input files
 * needs none, unless SpotBugs' input is missing (`SPOTBUGS_ORIGIN`).
 */
function gradleStep(gradle: string, id: "checkstyle" | "spotbugs"): SarifStep {
  const label = id === "checkstyle" ? "Checkstyle" : "SpotBugs";
  const nothing =
    id === "checkstyle"
      ? "no project with the java plugin has Java sources"
      : "no project with the java plugin has classes";
  const run = [
    `cd -P . && ${gradle} -q --no-configuration-cache --no-configure-on-demand`,
    `--init-script .aletha/ratchet/${id}.init.gradle -Daletha.reports=${REPORTS} :aletha${label.replace("B", "b")}`,
    `&& awk -F '\\t' -v root="$(pwd -P)/" '`,
    `$3 > 0 { projects++; if ($4 > 0) bad = $4 " of " $3 " files left out by " $1;`,
    `else if ($2 !~ /^(done|UP-TO-DATE)$/) bad = $1 " did not run (" $2 ")";`,
    `else if ($5 != ${SETTINGS[id]}) bad = "changed settings of " $1 ": " $5;`,
    `else if (index($6, root "${REPORTS}${id}-") != 1) bad = "redirected report of " $1;`,
    `else if ((getline line < $6) != 1) bad = "missing report of " $1 }`,
    ...(id === "spotbugs" ? [SPOTBUGS_ORIGIN] : []),
    `END { if (!projects) bad = "${nothing}";`,
    `if (bad) { print "${label}: incomplete Gradle run: " bad; exit 1 } }' < ${REPORTS}projects.tsv >&2`,
  ].join(" ");
  return { id, run, phase: "exec", admission: [".aletha/gate.json"] };
}

function gradleSteps(gradle: string): SarifStep[] {
  return [gradleStep(gradle, "checkstyle"), gradleStep(gradle, "spotbugs")];
}

export const GRADLE: LintPresetRow = {
  steps: gradleSteps("gradle"),
  configs: [CHECKSTYLE_CONFIG, CHECKSTYLE_SCRIPT, SPOTBUGS_SCRIPT],
  instead: ["gradlew", gradleSteps("./gradlew")],
};
