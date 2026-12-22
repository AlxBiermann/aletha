// The forms of the `pnpm promote` guard (promote.mjs, `foreignImports`) beyond module loads (#559):
// code that compiles text (`Function`, `eval`), resolves or runs a module the bundle does not hold
// (`import.meta.resolve`, `Worker`, `fork`), or starts Node with a script of the caller's choosing
// (`execPath`, `argv0`, `process.argv[0]`). A spawn of another program (`git`, `bash`) runs that
// program, not code in the bundle's process, and is not read. The lines of a bundle that hold one
// of these forms in code are refused, but the `ADMITTED_CODE` lines: docs/architecture/promote.md,
// "Code the bundle may run".
import { spanAt } from "./promote-parse.mjs";

/** A comment line of a bundle: what it holds is never code. */
export const COMMENT_LINE = /^\s*(?:\*|\/\/|\/\*)/;

/** Each form by the name a finding gives it; `null`: the matched text, without whitespace. */
const FORMS = [
  ["import.meta.resolve", /\bimport\s*\.\s*meta\s*\.\s*resolve\b/g],
  ["Function", /(?<![\w$])Function(?![\w$])/g],
  ["eval", /(?<![\w$])eval(?![\w$])/g],
  ["Worker", /(?<![\w$])Worker(?![\w$])/g],
  ["fork", /(?<![\w$])fork(?![\w$])/g],
  [null, /(?<![\w$])(?:execPath|argv0)(?![\w$])|\bprocess(?:\$\d+)?\s*\.\s*argv\s*\[\s*0\s*\]/g],
];

/**
 * The lines a bundle may hold with one of the forms, each by the module the source map attributes
 * it to and its exact text, trimmed: the CLI starting its own entry (`process.execPath` with
 * `process.argv[1]`) for `gate run` built-ins and `verify`; `aletha drive tty` starting the file
 * `tty-holder.mjs` beside the CLI, which owns a session's terminal; `aletha rules` naming the `npx` next to
 * the running Node, which it starts (another program, not code in the bundle's process); zod's
 * JIT, which compiles code it builds from the bundle's own schemas; commander's launcher of
 * executable subcommands, which runs only for a subcommand declared as one, and the CLI declares
 * none. A dependency's module is named from `node_modules/` on, without the store folder
 * (`moduleOf`).
 */
export const ADMITTED_CODE = Object.freeze([
  Object.freeze({
    source: "packages/cli/src/gate/run.ts",
    line: "if (entry !== void 0) return [process.execPath, resolve(entry)];",
  }),
  Object.freeze({
    source: "packages/cli/src/verify-skill/cleanup.ts",
    line: "node: process.execPath,",
  }),
  Object.freeze({
    source: "packages/cli/src/verify-skill/run-command.ts",
    line: "node: process.execPath,",
  }),
  Object.freeze({
    source: "packages/cli/src/verify/tty-start.ts",
    line: "const holder = spawn(process.execPath, [holderFile, JSON.stringify(spec)], {",
  }),
  Object.freeze({
    source: "packages/cli/src/rules/run.ts",
    line: 'const NPX = join(dirname(process.execPath), "npx");',
  }),
  Object.freeze({ source: "node_modules/zod/v4/core/util.js", line: 'new Function("");' }),
  Object.freeze({ source: "node_modules/zod/v4/core/doc.js", line: "const F = Function;" }),
  Object.freeze({
    source: "node_modules/commander/lib/command.js",
    line: 'proc = childProcess.spawn(process$1.argv[0], args, { stdio: "inherit" });',
  }),
  Object.freeze({
    source: "node_modules/commander/lib/command.js",
    line: 'proc = childProcess.spawn(process$1.execPath, args, { stdio: "inherit" });',
  }),
]);

/**
 * A source of the source map as `ADMITTED_CODE` names it: a pnpm store path
 * (`…node_modules/.pnpm/<name>@<version>/node_modules/<path>`) as `node_modules/<path>`, any other
 * as it is. Pure.
 */
export function moduleOf(source) {
  return /(?:^|\/)node_modules\/\.pnpm\/[^/]+\/(node_modules\/.+)$/.exec(source)?.[1] ?? source;
}

/** Every form on the code lines of `lines`, outside `spans`: `{ index, found }`. Pure. */
function candidates(lines, starts, spans) {
  return lines.flatMap((line, index) => {
    if (COMMENT_LINE.test(line)) return [];
    return FORMS.flatMap(([name, pattern]) =>
      [...line.matchAll(pattern)]
        .filter((match) => spanAt(spans, starts[index] + match.index) === -1)
        .map((match) => ({
          index,
          found: `${name ?? match[0].replace(/\s+/g, "")} on line ${String(index + 1)}`,
        })),
    );
  });
}

/** The sorted texts of the candidate lines of `module` (each line once), trimmed. Pure. */
function textsOf(found, lines) {
  return [...new Set(found.map(({ index }) => index))].map((index) => lines[index].trim()).sort();
}

/**
 * Whether the candidates `found` of `module` are its admitted lines: exactly the texts
 * `ADMITTED_CODE` lists for it, each once, and nothing else. Pure.
 */
function admitted(module, found, lines) {
  const pinned = ADMITTED_CODE.filter(({ source }) => source === module).map(({ line }) => line);
  if (pinned.length === 0) return false;
  return JSON.stringify(textsOf(found, lines)) === JSON.stringify(pinned.sort());
}

/**
 * What the code lines of a bundle would run from outside it (`Function on line 12`, …), but the
 * `ADMITTED_CODE` lines. `starts` holds each line's offset, `spans` the literal text
 * (`literalSpans`), `sourcesOf` the modules of each line (`lineSources`). A module's candidates
 * pass only on lines attributed to it alone, and only all together when they are its admitted
 * lines; a line without a map, or of several modules, is refused. Pure.
 */
export function codeRuns(lines, starts, spans, sourcesOf) {
  const byModule = new Map();
  const refused = [];
  for (const candidate of candidates(lines, starts, spans)) {
    const sources = sourcesOf[candidate.index] ?? [];
    if (sources.length !== 1) refused.push(candidate);
    else
      byModule.set(moduleOf(sources[0]), [
        ...(byModule.get(moduleOf(sources[0])) ?? []),
        candidate,
      ]);
  }
  for (const [module, found] of byModule) {
    if (!admitted(module, found, lines)) refused.push(...found);
  }
  return refused.map(({ found }) => found);
}
