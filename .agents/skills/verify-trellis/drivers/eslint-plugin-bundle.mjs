// Driver of features/eslint-plugin-bundle.md: the promoted plugin `tools/vendor/eslint-plugin.mjs`
// loaded by ESLint 10 from plain `.mjs` without type stripping, compared with the plugin's sources.
// Contract: ../SKILL.md.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, FIXTURES, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const SOURCE = "packages/eslint-plugin/src/index.ts";
const BUNDLE = "tools/vendor/eslint-plugin.mjs";
const SOURCE_CONFIG = "fixtures/eslint-plugin/node-preset.config.mjs";
const BUNDLE_CONFIG = "fixtures/eslint-plugin-bundle/node-preset.config.mjs";
const NO_STRIP = "--no-experimental-strip-types";
const UNKNOWN_EXTENSION = "ERR_UNKNOWN_FILE_EXTENSION";
const LINTED = "eslint-plugin/node";

export const fixtures = [
  "eslint-plugin-bundle/node-preset.config.mjs",
  "eslint-plugin/node-preset.config.mjs",
  LINTED,
];

/** What a plugin module exports, as JSON: meta, rule names, the `node` preset and its registration. */
const DESCRIBE = (path) =>
  [
    `const { default: p } = await import(${JSON.stringify(`./${path}`)});`,
    "const node = p.configs.node;",
    "console.log(JSON.stringify({ meta: p.meta, rules: Object.keys(p.rules).sort(),",
    "  configs: Object.keys(p.configs).sort(), node: { name: node.name, rules: node.rules,",
    "  registersItself: node.plugins?.trellis === p, files: node.files, ignores: node.ignores } }));",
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

/** Lints one fixture with the source plugin and with the bundle; failures, and the rules seen. */
function compareFixture(file) {
  const source = lint(`${file} with the source plugin`, file, SOURCE_CONFIG, []);
  const bundle = lint(`${file} with the bundle, no type stripping`, file, BUNDLE_CONFIG, [
    NO_STRIP,
  ]);
  const failures = [source.failure, bundle.failure].filter(Boolean);
  if (failures.length > 0) return { failures, rules: [] };
  const same = source.code === bundle.code && source.lines.join("\n") === bundle.lines.join("\n");
  if (same) return { failures: [], rules: bundle.rules };
  const detail = (run) => [`exit ${run.code}`, ...run.lines].join("\n    ");
  return {
    failures: [
      `${file}: the bundle's messages differ from the source's\n  source:\n    ${detail(source)}\n  bundle:\n    ${detail(bundle)}`,
    ],
    rules: bundle.rules,
  };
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
  if (failures.length > 0) return { failures };
  if (JSON.stringify(source.exports) !== JSON.stringify(bundle.exports)) {
    failures.push(`exports: the bundle's differ from the source's`);
  }
  if (!bundle.exports.node.registersItself) {
    failures.push("exports: the bundle's configs.node does not register the plugin as trellis");
  }
  return { failures, rules: bundle.exports.rules };
}

export default function drive() {
  const files = readdirSync(join(FIXTURES, LINTED))
    .filter((name) => name.endsWith(".ts"))
    .sort()
    .map((name) => `fixtures/${LINTED}/${name}`);
  const linted = files.map(compareFixture);
  const exported = compareExports();
  const failures = [...linted.flatMap((result) => result.failures), ...exported.failures];
  const seen = new Set(linted.flatMap((result) => result.rules));
  const silent = (exported.rules ?? []).filter((rule) => !seen.has(`trellis/${rule}`));
  if (silent.length > 0) {
    failures.push(`fixtures: no fixture of fixtures/${LINTED} triggers ${silent.join(", ")}`);
  }
  if (failures.length > 0) throw new DriveFailure(failures.join("\n"));
  console.log(`${files.length} fixture(s), messages identical; every rule reports at least once`);
}
