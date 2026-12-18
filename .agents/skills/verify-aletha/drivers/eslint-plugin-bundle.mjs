// Driver of features/eslint-plugin-bundle.md: the promoted plugin `tools/vendor/eslint-plugin.mjs`
// loaded by ESLint 10 from plain `.mjs` without type stripping, compared with the plugin's sources
// on every preset the sources export. Contract: ../SKILL.md.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, FIXTURES, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const SOURCE = "packages/eslint-plugin/src/index.ts";
const BUNDLE = "tools/vendor/eslint-plugin.mjs";
const NO_STRIP = "--no-experimental-strip-types";
const UNKNOWN_EXTENSION = "ERR_UNKNOWN_FILE_EXTENSION";
const LINTABLE = /\.[cm]?[jt]sx?$/;
/** A preset's clean fixture, directly in its folder: no config entry scopes it, so it must pass. */
const CLEAN = /^clean\.[cm]?[jt]sx?$/;
/**
 * The presets the plugin has today, for `doctor` only: add a new preset here too, so `doctor`
 * checks its fixture paths. The drive itself takes the presets from the sources' `configs`.
 */
const PRESETS = ["node", "react", "electron", "test", "angular", "vue", "solid"];

/** Per preset: its fixture folder, the source config and the bundle config, relative to `fixtures/`. */
function presetPaths(preset) {
  return {
    dir: `eslint-plugin/${preset}`,
    source: `eslint-plugin/${preset}-preset.config.mjs`,
    bundle: `eslint-plugin-bundle/${preset}-preset.config.mjs`,
  };
}

export const fixtures = PRESETS.flatMap((preset) => Object.values(presetPaths(preset)));

/**
 * What a plugin module exports, as JSON: meta, rule names, and every preset with its keys, its
 * registration and the values of the keys a preset has today.
 */
const DESCRIBE = (path) =>
  [
    `const { default: p } = await import(${JSON.stringify(`./${path}`)});`,
    "const configs = Object.fromEntries(Object.entries(p.configs).map(([key, c]) => [key,",
    "  { keys: Object.keys(c).sort(), name: c.name, rules: c.rules,",
    "    registersItself: c.plugins?.aletha === p, files: c.files, ignores: c.ignores }]));",
    "console.log(JSON.stringify({ meta: p.meta, rules: Object.keys(p.rules).sort(), configs }));",
  ].join("\n");

function show(label, shown, { code, stdout, stderr }) {
  console.log(
    `## ${label}\n$ ${shown}\n${[stdout.trim(), stderr.trim()].filter(Boolean).join("\n")}`,
  );
  console.log(`exit ${code}\n`);
}

/** Runs `node [flags] -e DESCRIBE(path)` from the repo root; the parsed JSON, or a failure text. */
function describePlugin(label, path, flags) {
  const run = node([...flags, "--input-type=module", "-e", DESCRIBE(path)], ROOT);
  show(label, `node ${[...flags, "--input-type=module"].join(" ")} -e <import ${path}>`, run);
  if (run.code !== 0) return { failure: `${label}: exit ${run.code}` };
  try {
    return { exports: JSON.parse(run.stdout) };
  } catch (error) {
    return { failure: `${label}: no JSON description (${error.message})` };
  }
}

/** The messages of the one linted file in ESLint's JSON output, or a failure text. */
function parseMessages(label, { code, stdout, stderr }) {
  try {
    const [result, ...rest] = JSON.parse(stdout);
    if (!Array.isArray(result?.messages) || rest.length > 0) throw new Error("not one result");
    return { messages: result.messages };
  } catch (error) {
    return {
      failure: `${label}: exit ${code}, no ESLint JSON result (${error.message})\n${stderr}`,
    };
  }
}

/** One line per message, every field ESLint reports for it. */
function summarize(messages) {
  return messages.map((m) =>
    [
      `${m.line}:${m.column}-${m.endLine}:${m.endColumn}`,
      m.severity,
      m.ruleId,
      m.messageId,
      m.message,
    ]
      .map(String)
      .join(" "),
  );
}

/** Lints `file` with `config`; `{ code, lines, rules }` or `{ failure }`. */
function lint(label, file, config, flags) {
  const args = [ESLINT, "--config", config, "--format", "json", file];
  const run = node([...flags, ...args], ROOT);
  const parsed = parseMessages(label, run);
  if (parsed.failure) return parsed;
  const lines = summarize(parsed.messages);
  const shown = ["node", ...flags, "eslint", ...args.slice(1)].join(" ");
  show(label, shown, { code: run.code, stdout: lines.join("\n"), stderr: run.stderr });
  const rules = parsed.messages.map((m) => m.ruleId);
  if (rules.includes(null)) return { failure: `${label}: a message without a rule id (fatal?)` };
  return { code: run.code, lines, rules };
}

/**
 * Lints one fixture with the preset's source config and with its bundle config: failures, the
 * rules the bundle reported, and whether it linted clean (exit 0, no message).
 */
function compareFixture(file, paths) {
  const source = lint(`${file} with the source plugin`, file, `fixtures/${paths.source}`, []);
  const bundle = lint(
    `${file} with the bundle, no type stripping`,
    file,
    `fixtures/${paths.bundle}`,
    [NO_STRIP],
  );
  const failures = [source.failure, bundle.failure].filter(Boolean);
  if (failures.length > 0) return { failures, rules: [], clean: false };
  const clean = bundle.code === 0 && bundle.lines.length === 0;
  const same = source.code === bundle.code && source.lines.join("\n") === bundle.lines.join("\n");
  if (same) return { failures: [], rules: bundle.rules, clean };
  const detail = (run) => [`exit ${run.code}`, ...run.lines].join("\n    ");
  return {
    failures: [
      `${file}: the bundle's messages differ from the source's\n  source:\n    ${detail(source)}\n  bundle:\n    ${detail(bundle)}`,
    ],
    rules: bundle.rules,
    clean,
  };
}

/** Every lintable file under `fixtures/<dir>/`, recursively, sorted, relative to the repo root. */
function lintableFiles(dir) {
  return readdirSync(join(FIXTURES, dir), { recursive: true })
    .filter((name) => LINTABLE.test(name))
    .sort()
    .map((name) => `fixtures/${dir}/${name}`);
}

/** The paths of `preset` that are missing, as failures naming the preset. */
function missingPaths(preset, paths) {
  return Object.values(paths)
    .filter((path) => !existsSync(join(FIXTURES, path)))
    .map((path) => `configs.${preset}: no fixtures/${path}${path === paths.dir ? "/" : ""}`);
}

/**
 * Drives one preset: every fixture of its folder, source against bundle. Its own rules must each
 * report on one of them, and its `clean.*` fixture must lint clean. `{ failures, files, rules }`.
 */
function drivePreset(preset, ruleIds) {
  const paths = presetPaths(preset);
  const missing = missingPaths(preset, paths);
  if (missing.length > 0) return { failures: missing, files: [], rules: [] };
  const files = lintableFiles(paths.dir);
  const linted = files.map((file) => ({ file, ...compareFixture(file, paths) }));
  const failures = linted.flatMap((result) => result.failures);
  const seen = new Set(linted.flatMap((result) => result.rules));
  const silent = ruleIds.filter((rule) => !seen.has(rule));
  if (silent.length > 0) {
    failures.push(`fixtures: no fixture of fixtures/${paths.dir}/ triggers ${silent.join(", ")}`);
  }
  const prefix = `fixtures/${paths.dir}/`;
  const clean = linted.filter((result) => CLEAN.test(result.file.slice(prefix.length)));
  if (clean.length === 0 || !clean.every((result) => result.clean)) {
    failures.push(`fixtures: ${prefix}clean.* is missing or does not lint clean`);
  }
  return { failures, files, rules: [...seen] };
}

/** The bundle exports what the sources export; the sources do not load without type stripping. */
function compareExports() {
  const control = node([NO_STRIP, "--input-type=module", "-e", DESCRIBE(SOURCE)], ROOT);
  const code = /\b(ERR_[A-Z_]+)/.exec(control.stderr)?.[1] ?? "";
  show("control: the sources need type stripping", `node ${NO_STRIP} -e <import ${SOURCE}>`, {
    ...control,
    stderr: code,
  });
  const failures =
    code === UNKNOWN_EXTENSION
      ? []
      : [`control: ${SOURCE} under ${NO_STRIP}: exit ${control.code}, not ${UNKNOWN_EXTENSION}`];
  const source = describePlugin("the source plugin's exports", SOURCE, []);
  const bundle = describePlugin("the bundle's exports, no type stripping", BUNDLE, [NO_STRIP]);
  failures.push(...[source.failure, bundle.failure].filter(Boolean));
  if (source.failure || bundle.failure) return { failures, source: source.exports };
  if (JSON.stringify(source.exports) !== JSON.stringify(bundle.exports)) {
    failures.push(`exports: the bundle's differ from the source's`);
  }
  for (const [preset, config] of Object.entries(bundle.exports.configs)) {
    if (config.registersItself) continue;
    failures.push(`exports: the bundle's configs.${preset} does not register the plugin as aletha`);
  }
  return { failures, source: source.exports };
}

export default function drive() {
  const exported = compareExports();
  const configs = exported.source?.configs ?? {};
  const presets = Object.entries(configs).map(([preset, config]) =>
    drivePreset(preset, Object.keys(config.rules ?? {})),
  );
  const failures = [...exported.failures, ...presets.flatMap((result) => result.failures)];
  const seen = new Set(presets.flatMap((result) => result.rules));
  const silent = (exported.source?.rules ?? []).filter((rule) => !seen.has(`aletha/${rule}`));
  if (silent.length > 0) failures.push(`fixtures: no fixture triggers ${silent.join(", ")}`);
  if (failures.length > 0) throw new DriveFailure(failures.join("\n"));
  const files = presets.reduce((sum, result) => sum + result.files.length, 0);
  console.log(`presets: ${Object.keys(configs).join(", ")}`);
  console.log(`${files} fixture(s), messages identical; every rule reports at least once`);
}
