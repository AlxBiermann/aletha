// The second safeguard behind the one dynamic import `pnpm promote` admits into the vendored CLI
// (docs/architecture/promote.md, "The one admitted import"): `trellis verify host`, which
// `trellis verify doctor|drive` start, imports a verify skill's `app.mjs` and drivers from the tree
// it runs in. The vendored CLI is the judge of this repository's gate, so no place here may invoke
// it with `verify`. This test reads every way this repository reaches it and pins each subcommand
// to an allow-list without `verify`:
// - calls of `runBundle`/`bundleCheck` (`tools/lib/bundle.mjs`) in `tools/` and `.omp/`, with
//   their argument read from string literals, an in-scope `const`, or a local helper's one
//   `return`; anything else is unreadable and fails;
// - every other use of those two names (an alias, a namespace import, a value) fails;
// - the modules that name the bundle file or start Node are pinned, so a new direct spawn shows up;
// - command lines in `.trellis/gate.json`, `package.json`, `.claude/settings.json`, `.githooks/`,
//   `.github/workflows/` and `.omp/` that name `tools/vendor/trellis.mjs` or run `trellis verify`;
// - `use` rows of `.trellis/gate.json`, which `gate run` runs by starting itself with the built-in's
//   arguments (`BUILTINS` in `packages/core/src/gate-config.ts`, read as text), and every built-in.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./sh.mjs";

/**
 * The subcommands the gate runs through the vendored CLI: its Stage 0 checks and launchers, and
 * the built-ins `gate run` runs for a `use` row. Never `verify`.
 */
const ALLOWED = [
  "correct check",
  "gate codeowners",
  "gate run",
  "hook stop",
  "map drift",
  "map lint",
  "ratchet check",
  "ratchet update",
  "skills lint",
];
const WHY =
  "`trellis verify` imports a skill's code (app.mjs, drivers) from the tree it runs in, so on a gate path judged-tree code would run inside the judge; promote admits that import only because no gate path runs `verify` (docs/architecture/promote.md)";
const BUILTINS_SOURCE = "packages/core/src/gate-config.ts";
const CLOSER = { "[": "]", "(": ")", "{": "}" };

// A `/` after one of these (or at the start) opens a regular expression literal, else it divides.
const REGEX_AFTER = /[(,=:[!&|?{};+\-*%<>~^]/;

/** The index after the regular expression literal at `i`, or `i + 1` if none closes on its line. */
function regexEnd(text, i) {
  let inClass = false;
  for (let j = i + 1; j < text.length && text[j] !== "\n"; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === "[") inClass = true;
    else if (text[j] === "]") inClass = false;
    else if (text[j] === "/" && !inClass) return j + 1;
  }
  return i + 1;
}

/**
 * The index after the comment, string or regular expression literal that starts at `i` (`prev`:
 * the last code character before it), or `i` if none does.
 */
function skip(text, i, prev) {
  const char = text[i];
  if (char === "/" && text[i + 1] === "/") {
    const end = text.indexOf("\n", i);
    return end === -1 ? text.length : end;
  }
  if (char === "/" && text[i + 1] === "*") {
    const end = text.indexOf("*/", i + 2);
    return end === -1 ? text.length : end + 2;
  }
  if (char === "/" && (prev === "" || REGEX_AFTER.test(prev))) return regexEnd(text, i);
  if (!"\"'`".includes(char)) return i;
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === char) return j + 1;
  }
  return text.length;
}

/**
 * Calls `visit(i, char)` for every code character of `text` from `start` (comments, strings and
 * regular expression literals skipped) until it returns a value other than `undefined`; that value,
 * or `fallback`.
 */
function walk(text, start, visit, fallback) {
  let prev = "";
  for (let i = start; i < text.length; i++) {
    const next = skip(text, i, prev);
    if (next !== i) {
      i = next - 1;
      prev = "a";
      continue;
    }
    const result = visit(i, text[i]);
    if (result !== undefined) return result;
    if (!/\s/.test(text[i])) prev = text[i];
  }
  return fallback;
}

/**
 * The first index from `start` at bracket depth 0 (string literals and line comments skipped) where
 * `stop` holds for the character, or where an unopened closer stands; `text.length` if none.
 */
function scan(text, start, stop) {
  let depth = 0;
  const visit = (i, char) => {
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && stop(char)) return i;
    return undefined;
  };
  return walk(text, start, visit, text.length);
}

/** The end of the expression at `start`: a top-level `,`, `;` or unopened closer. */
const expressionEnd = (text, start) => scan(text, start, (char) => char === "," || char === ";");

/** The index of the bracket that closes the one at `open`, or -1. */
function closing(text, open) {
  const end = scan(text, open + 1, () => false);
  return text[end] === CLOSER[text[open]] ? end : -1;
}

/** The top-level elements of an array literal's inside. */
function elements(inner) {
  const parts = [];
  for (let start = 0; start < inner.length;) {
    const end = expressionEnd(inner, start);
    parts.push(inner.slice(start, end).trim());
    start = end + 1;
  }
  return parts;
}

const escape = (name) => name.replace(/\$/g, "\\$");
const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const NONE = { expr: "", at: -1 };

/** Whether `name` is declared (variable, destructuring, parameter, catch) anywhere in `text`. */
function declares(text, name) {
  const word = `(?<![\\w$.])${escape(name)}(?![\\w$])`;
  return [
    new RegExp(`\\b(?:const|let|var)\\b[^=;]*${word}`),
    new RegExp(`\\bfunction\\b[^(]*\\([^)]*${word}[^)]*\\)`),
    new RegExp(`\\(([^()]*${word}[^()]*)\\)\\s*=>`),
    new RegExp(`${word}\\s*=>`),
    new RegExp(`\\bcatch\\s*\\([^)]*${word}`),
  ].some((pattern) => pattern.test(text));
}

/**
 * Whether the braces from `from` to `to` in `text` never close the block `from` stands in, counted
 * both over code only and over every character, so neither a brace in a string nor a misread
 * literal can extend the scope.
 */
function inScope(text, from, to) {
  let raw = 0;
  for (const char of text.slice(from, to)) {
    if (char === "{") raw++;
    else if (char === "}" && --raw < 0) return false;
  }
  let depth = 0;
  const visit = (i, char) => {
    if (i >= to) return true;
    if (char === "{") depth++;
    else if (char === "}" && --depth < 0) return false;
    return undefined;
  };
  return walk(text, from, visit, true);
}

/**
 * Whether `name` is assigned, other than by its `declarations`, or changed in place anywhere in
 * `text`, comments and strings included (`name = …`, `name[…] = …`, `name.push(…)` and the other
 * mutating array methods, `Object.assign(name, …)`).
 */
function changed(text, name, declarations) {
  const word = `(?<![\\w$.])${escape(name)}(?![\\w$])`;
  const assigned = [...text.matchAll(new RegExp(`${word}\\s*=(?![=>])`, "g"))].length;
  const mutators = "splice|push|unshift|pop|shift|reverse|sort|fill|copyWithin|length\\s*=";
  return (
    assigned > declarations ||
    new RegExp(`${word}\\s*(?:\\.\\s*(?:${mutators})|\\[[^\\]]*\\]\\s*=(?!=))`).test(text) ||
    new RegExp(`Object\\.assign\\(\\s*${word}`).test(text)
  );
}

/** Whether the character at `index` is code: not inside a comment, string or regex literal. */
const codeAt = (text, index) =>
  walk(text, 0, (i) => (i === index ? true : i > index ? false : undefined), false);

/**
 * The value of the `const name` that the code at `at` in the raw module `text` sees: the nearest
 * declaration of `name` in code before `at`, which must be `const name = …`, in scope at `at`, not
 * shadowed by another declaration between them (comments and strings included), and not assigned
 * or changed anywhere in the module; otherwise `NONE`.
 */
function constBefore(text, name, at) {
  const decl = new RegExp(
    `(?<![\\w$.])(?:const|let|var)\\s+${escape(name)}(?![\\w$])(\\s*=\\s*)?`,
    "g",
  );
  const every = [...text.matchAll(decl)];
  const found = every.filter((m) => m.index < at && codeAt(text, m.index)).at(-1);
  if (found === undefined || !found[0].startsWith("const") || found[1] === undefined) return NONE;
  const start = found.index + found[0].length;
  const end = expressionEnd(text, start);
  if (!inScope(text, found.index, at) || declares(text.slice(end, at), name)) return NONE;
  if (changed(text, name, every.filter((m) => m[1] !== undefined).length)) return NONE;
  return { expr: text.slice(start, end).trim(), at: start };
}

/** `[open, close]`, the braces of the body of the module's one `function name(…)`, or null. */
function bodyOf(text, name) {
  const heads = [...text.matchAll(new RegExp(`\\bfunction\\s+${escape(name)}\\s*\\(`, "g"))];
  if (heads.length !== 1) return null;
  const params = heads[0].index + heads[0][0].length - 1;
  const open = text.indexOf("{", closing(text, params));
  const close = closing(text, open);
  return open === -1 || close === -1 ? null : [open, close];
}

/** The expression of the one `return` of the module's one `function name(…)`, or `NONE`. */
function helperReturn(text, name) {
  const braces = bodyOf(text, name);
  if (braces === null || changed(text, name, 0)) return NONE;
  const [open, close] = braces;
  const body = text.slice(open + 1, close);
  const returns = [...body.matchAll(/\breturn\b\s*/g)];
  if (returns.length !== 1) return NONE;
  const start = returns[0].index + returns[0][0].length;
  return { expr: body.slice(start, expressionEnd(body, start)).trim(), at: open + 1 + start };
}

/** The words of an array literal's elements, up to the first it cannot read. */
function arrayWords(expr, text, at, depth) {
  if (closing(expr, 0) !== expr.length - 1) return [];
  const out = [];
  for (const element of elements(expr.slice(1, -1))) {
    const found = words(element, text, at, depth + 1);
    if (found.length === 0) break;
    out.push(...found);
  }
  return out;
}

/**
 * The leading words of the argument `expr` at `at` in `text`: string literals, spread arrays, an
 * in-scope `const`, or the array a local helper returns; `[]` for anything else.
 */
function words(expr, text, at, depth = 0) {
  if (depth > 5) return [];
  const literal = /^(["'])([^"'`]*)\1$/.exec(expr);
  if (literal) return [literal[2]];
  if (expr.startsWith("...")) return words(expr.slice(3), text, at, depth + 1);
  if (expr.startsWith("[")) return arrayWords(expr, text, at, depth);
  const call = /^([A-Za-z_$][\w$]*)\(/.exec(expr);
  if (call && closing(expr, call[0].length - 1) === expr.length - 1) {
    const returned = helperReturn(text, call[1]);
    return words(returned.expr, text, returned.at, depth + 1);
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(expr)) return [];
  const value = constBefore(text, expr, at);
  return words(value.expr, text, value.at, depth + 1);
}

/** The subcommand in `args`: its first two words that are no flags, joined; "" if none. */
const subcommandOf = (args) =>
  args
    .slice(0, 2)
    .filter((word) => !word.startsWith("-"))
    .join(" ");

/**
 * Every `runBundle(…)` and `bundleCheck(…)` call in the module `text` of `file`, found in the raw
 * text so a misread comment or string cannot hide one; one outside code is unreadable.
 */
function jsSites(file, text) {
  return [...text.matchAll(/(?<!function\s+)\b(?:runBundle|bundleCheck)\s*\(/g)].map((m) => {
    const start = m.index + m[0].length;
    const line = lineAt(text, m.index);
    if (!codeAt(text, m.index)) {
      return { file, line, subcommand: "", expr: text.split("\n")[line - 1]?.trim() ?? "" };
    }
    const expr = text.slice(start, expressionEnd(text, start)).trim();
    return { file, line, subcommand: subcommandOf(words(expr, text, m.index)), expr };
  });
}

/**
 * One message per use of `runBundle`/`bundleCheck` in the module `file` other than a named import
 * from `bundle.mjs` and a direct call, and per namespace or dynamic import of `bundle.mjs`.
 */
function referenceProblems(file, text) {
  const imports = [...text.matchAll(/\bimport\s*\{[^}]*\}\s*from\s*["'][^"']*["']/g)];
  const named = (index) =>
    imports.find(
      (m) => index > m.index && index < m.index + m[0].length && /bundle\.mjs["']$/.test(m[0]),
    );
  const found = [...text.matchAll(/\b(runBundle|bundleCheck)\b/g)]
    .filter((m) => {
      const rest = text.slice(m.index + m[0].length);
      return named(m.index) ? !/^\s*[,}]/.test(rest) : !/^\s*\(/.test(rest);
    })
    .map(
      (m) =>
        `${file}:${String(lineAt(text, m.index))}: uses ${m[1]} other than as a named import or a direct call; call it directly so this test can read its subcommand`,
    );
  const whole = [
    ...text.matchAll(/\bimport\s*(?:\*\s*as\s+[\w$]+\s+from\s*|\(\s*)["'][^"']*bundle\.mjs["']/g),
  ];
  return [
    ...found,
    ...whole.map(
      (m) =>
        `${file}:${String(lineAt(text, m.index))}: imports bundle.mjs whole; import runBundle or bundleCheck by name`,
    ),
  ];
}

/** Every command line in `text` that runs the vendored CLI, or the `trellis` bin with `verify`. */
function textSites(file, text) {
  const vendored = [...text.matchAll(/vendor\/trellis\.mjs\\?["']?((?:[ \t]+[^\s"'\\`;|&)]+)*)/g)];
  const bin = [...text.matchAll(/\btrellis[ \t]+(verify(?:[ \t]+[\w-]+)?)/g)];
  return [...vendored, ...bin].map((m) => {
    const args = m[1].trim().split(/\s+/).filter(Boolean);
    return { file, line: lineAt(text, m.index), subcommand: subcommandOf(args), expr: m[0] };
  });
}

/**
 * The built-ins in the source of `BUILTINS` (`"trellis/<name>": { args: (…) => [ … ] }`): each
 * name with the subcommand its arguments start with, "" where they cannot be read.
 */
function builtins(source) {
  const start = source.indexOf("const BUILTINS = {");
  if (start === -1) return {};
  const block = source.slice(start, closing(source, start + "const BUILTINS = ".length));
  return Object.fromEntries(
    [...block.matchAll(/^ {2}"(trellis\/[\w-]+)": \{/gm)].map((m) => {
      const args = /^\s*args: \([^)]*\) =>\s*/.exec(block.slice(m.index + m[0].length));
      const at = m.index + m[0].length + (args?.index ?? 0) + (args?.[0].length ?? 0);
      const expr = args ? block.slice(at, expressionEnd(block, at)).trim() : "";
      return [m[1], subcommandOf(words(expr, block, at))];
    }),
  );
}

/** One site per `use` row of the gate config text `config`, with its built-in's subcommand. */
function useSites(file, config, known) {
  return JSON.parse(config)
    .checks.filter((check) => check.use !== undefined)
    .map((check) => ({
      file,
      line: lineAt(config, config.indexOf(`"use": ${JSON.stringify(check.use)}`)),
      subcommand: known[check.use] ?? "",
      expr: `use ${check.use}`,
    }));
}

/** One message per site whose subcommand is `verify`, off the allow-list, or unreadable. */
function problems(sites) {
  return sites.flatMap(({ file, line, subcommand, expr }) => {
    const where = `${file}:${String(line)}`;
    if (subcommand.split(" ")[0] === "verify") {
      return [`${where}: runs the vendored CLI with \`${subcommand}\`; ${WHY}`];
    }
    if (subcommand === "") {
      return [
        `${where}: cannot tell which subcommand this call of the vendored CLI runs (\`${expr}\`); start its argument array with the subcommand as string literals`,
      ];
    }
    if (ALLOWED.includes(subcommand)) return [];
    return [
      `${where}: runs the vendored CLI with \`${subcommand}\`, which is not on the allow-list (${ALLOWED.join(", ")}); add it to ALLOWED in tools/lib/bundle-callers.test.mjs only if it never loads code from the tree it judges`,
    ];
  });
}

const read = (path) => readFileSync(join(ROOT, path), "utf8");

/** Repo-relative paths of the files under `dir` whose names match `pattern`. */
function filesUnder(dir, pattern) {
  if (!existsSync(join(ROOT, dir))) return [];
  return readdirSync(join(ROOT, dir), { recursive: true })
    .map((path) => `${dir}/${String(path)}`)
    .filter((path) => pattern.test(path))
    .sort();
}

/** The modules that may hold calls: `tools/` but tests and the vendored bundles, and `.omp/`. */
const modules = () =>
  [...filesUnder("tools", /\.mjs$/), ...filesUnder(".omp", /\.ts$/)].filter(
    (path) => !path.endsWith(".test.mjs") && !path.startsWith("tools/vendor/"),
  );

/** The command lines: gate config, scripts, git hooks, workflows, harness settings. */
const commandFiles = () => [
  ".trellis/gate.json",
  "package.json",
  ".claude/settings.json",
  ...filesUnder(".githooks", /./),
  ...filesUnder(".github/workflows", /\.ya?ml$/),
  ...filesUnder(".omp", /\.ts$/),
];

const RUNNER = "tools/lib/bundle.mjs";

/**
 * The calls in the runner module `bundle.mjs` itself, and how many of them are `bundleCheck`'s
 * pass-through `runBundle(args, …)` (its callers' arguments are read instead), which are left out.
 */
function runnerSites(source) {
  const braces = bodyOf(source, "bundleCheck");
  const [first, last] = braces === null ? [0, 0] : braces.map((i) => lineAt(source, i));
  const passing = (site) => site.expr === "args" && site.line > first && site.line < last;
  const sites = jsSites(RUNNER, source);
  return {
    sites: sites.filter((site) => !passing(site)),
    passThrough: sites.filter(passing).length,
  };
}

const RUNNER_LINES = [
  "return run(process.execPath, [bundle, ...args], {",
  "const result = runBundle(args, root, toolsRoot);",
];

/**
 * One message per way the runner's own body could add to its callers' arguments: a pinned line
 * (the spawn, `bundleCheck`'s pass-through) that changed, or an assignment or change of `args`.
 */
function runnerBody(source) {
  const missing = RUNNER_LINES.filter((line) => !source.includes(line)).map(
    (line) =>
      `${RUNNER}: no longer holds \`${line}\`; check that it runs only the bundle with its callers' arguments, then update this test`,
  );
  const changes = changed(source, "args", 0)
    ? [
        `${RUNNER}: assigns or changes \`args\`; the runner passes its callers' arguments on unchanged`,
      ]
    : [];
  return [...missing, ...changes];
}

function repoSites() {
  const js = modules()
    .filter((path) => path !== RUNNER)
    .flatMap((path) => jsSites(path, read(path)));
  const text = commandFiles().flatMap((path) => textSites(path, read(path)));
  const use = useSites(
    ".trellis/gate.json",
    read(".trellis/gate.json"),
    builtins(read(BUILTINS_SOURCE)),
  );
  return [...js, ...runnerSites(read(RUNNER)).sites, ...text, ...use];
}

// The ways a module here starts Node: the running binary, `fork`, or a "node" command.
const STARTS_NODE =
  /process\.execPath|process\.argv0|process\.argv\[0\]|\bfork\s*\(|\b(?:run|spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*["'`]node\b(?!:)/;

describe("callers of the vendored CLI", () => {
  it("are exactly the gate's checks and launchers, each with an allowed subcommand", () => {
    const sites = repoSites();
    expect(
      sites
        .filter(({ expr }) => !expr.startsWith("use "))
        .map(({ file, subcommand }) => `${file}: ${subcommand}`),
    ).toEqual([
      "tools/gate/checks/feature-map.mjs: map lint",
      "tools/gate/checks/feature-map.mjs: map drift",
      "tools/gate/checks/ratchet.mjs: ratchet check",
      "tools/gate/checks/ratchet.mjs: ratchet update",
      "tools/gate/launch.mjs: gate run",
      "tools/hooks/stop.mjs: hook stop",
    ]);
    expect(problems(sites)).toEqual([]);
    expect(runnerSites(read(RUNNER)).passThrough).toBe(1);
    expect(runnerBody(read(RUNNER))).toEqual([]);
  });

  it("reach runBundle and bundleCheck only by name and by direct calls", () => {
    expect(modules().flatMap((path) => referenceProblems(path, read(path)))).toEqual([]);
  });

  it("spawn it only through tools/lib/bundle.mjs: no other module names the bundle or starts Node", () => {
    const matching = (pattern) => modules().filter((path) => pattern.test(read(path)));
    // promote.mjs builds it; the others name it in messages and call runBundle.
    expect(matching(/\bBUNDLE\b|vendor\/trellis\.mjs/)).toEqual([
      "tools/gate/checks/ratchet.mjs",
      "tools/gate/launch.mjs",
      "tools/hooks/stop.mjs",
      "tools/lib/bundle.mjs",
      "tools/promote.mjs",
    ]);
    // Each runs a named script (the stop hook, tools/evidence.mjs, the gate launcher, a command
    // under the agent identity); a new module here must run the vendored CLI only via runBundle.
    expect(matching(STARTS_NODE)).toEqual([
      "tools/identity/agent-session.mjs",
      "tools/lib/bundle.mjs",
      "tools/ticket/commands/ship-evidence.mjs",
      "tools/ticket/commands/start.mjs",
      ".omp/hooks/pre/trellis.ts",
    ]);
  });

  it("every built-in a use row can name runs an allowed subcommand, never verify", () => {
    const known = builtins(read(BUILTINS_SOURCE));
    expect(Object.keys(known).length).toBeGreaterThan(0);
    const sites = Object.entries(known).map(([name, subcommand]) => ({
      file: BUILTINS_SOURCE,
      line: 0,
      subcommand,
      expr: name,
    }));
    expect(problems(sites)).toEqual([]);
  });

  it("the allow-list holds no verify command", () => {
    expect(ALLOWED.filter((subcommand) => subcommand.startsWith("verify"))).toEqual([]);
  });
});

describe("problems", () => {
  const verifyMessage = (where, subcommand) =>
    `${where}: runs the vendored CLI with \`${subcommand}\`; ${WHY}`;
  const unreadable = (where, expr) =>
    `${where}: cannot tell which subcommand this call of the vendored CLI runs (\`${expr}\`); start its argument array with the subcommand as string literals`;

  it("refuses a check that calls verify, literally, through a const or through a helper", () => {
    const text = [
      'const ARGS = ["verify", "drive", "app"];',
      'export const a = () => runBundle(["verify", "doctor"], root);',
      "export const b = () => bundleCheck(ARGS, /ok/, root);",
      'function args() {\n  return ["verify", "list"];\n}',
      "export const c = () => runBundle(args(), root);",
    ].join("\n");
    expect(problems(jsSites("tools/gate/checks/x.mjs", text))).toEqual([
      verifyMessage("tools/gate/checks/x.mjs:2", "verify doctor"),
      verifyMessage("tools/gate/checks/x.mjs:3", "verify drive"),
      verifyMessage("tools/gate/checks/x.mjs:7", "verify list"),
    ]);
  });

  it("refuses verify in a gate row, a workflow step and through the trellis bin", () => {
    const row = '"run": "node \\"$TRELLIS_GATE_JUDGE/tools/vendor/trellis.mjs\\" verify drive app"';
    expect(problems(textSites(".trellis/gate.json", `{\n${row}\n}`))).toEqual([
      verifyMessage(".trellis/gate.json:2", "verify drive"),
    ]);
    const step = "      - run: pnpm exec trellis verify doctor\n";
    expect(problems(textSites(".github/workflows/gate.yml", step))).toEqual([
      verifyMessage(".github/workflows/gate.yml:1", "verify doctor"),
    ]);
  });

  it("refuses a use row whose built-in runs verify, and one it does not know", () => {
    const source = [
      "const BUILTINS = {",
      '  "trellis/skills": {',
      '    args: () => ["skills", "lint"],',
      "  },",
      '  "trellis/drive": {',
      '    args: (check) => ["verify", "drive", check.dir],',
      "  },",
      "} satisfies Record<string, Builtin>;",
    ].join("\n");
    const known = builtins(source);
    expect(known).toEqual({ "trellis/skills": "skills lint", "trellis/drive": "verify drive" });
    const config = JSON.stringify(
      {
        checks: [
          { id: "a", use: "trellis/skills" },
          { id: "b", use: "trellis/drive" },
          { id: "c", use: "trellis/x" },
        ],
      },
      null,
      2,
    );
    const sites = useSites(".trellis/gate.json", config, known);
    expect(problems(sites)).toEqual([
      verifyMessage(".trellis/gate.json:9", "verify drive"),
      unreadable(".trellis/gate.json:13", "use trellis/x"),
    ]);
  });

  it("refuses a subcommand off the allow-list and a call it cannot read", () => {
    const text =
      'runBundle(["policy", "check"]);\nfunction f(args) {\n  return runBundle(args);\n}';
    expect(problems(jsSites("tools/x.mjs", text))).toEqual([
      expect.stringMatching(
        /^tools\/x\.mjs:1: runs the vendored CLI with `policy check`, which is not on the allow-list \(correct check, /,
      ),
      unreadable("tools/x.mjs:3", "args"),
    ]);
  });

  it("refuses arguments it could misread: a shadowed const, a parameter, a mapped array, a helper with two returns", () => {
    const text = [
      'const ARGS = ["verify", "doctor"];',
      'function f() {\n  const ARGS = ["gate", "run"];\n  return ARGS;\n}',
      "export const a = () => runBundle(ARGS);",
      "export const b = (ARGS) => runBundle(ARGS);",
      'export const c = () => runBundle(["gate", "run"].map(() => "verify"));',
      'function g(x) {\n  if (x) return ["gate", "run"];\n  return ["verify", "drive"];\n}',
      "export const d = () => runBundle(g(1));",
    ].join("\n");
    expect(problems(jsSites("tools/x.mjs", text))).toEqual([
      unreadable("tools/x.mjs:6", "ARGS"),
      unreadable("tools/x.mjs:7", "ARGS"),
      unreadable("tools/x.mjs:8", '["gate", "run"].map(() => "verify")'),
      unreadable("tools/x.mjs:13", "g(1)"),
    ]);
    const param = 'const ARGS = ["gate", "run"];\nexport const b = (ARGS) => runBundle(ARGS);';
    expect(problems(jsSites("tools/x.mjs", param))).toEqual([unreadable("tools/x.mjs:2", "ARGS")]);
  });

  it("refuses what comments, strings, mutations and spacing would hide", () => {
    const text = [
      'const A = ["verify", "drive"]; // const A = ["gate", "run"];',
      "export const a = () => runBundle(A);",
      'const B = ["verify", "drive"]; /* const B = ["gate", "run"]; */',
      "export const b = () => runBundle(B);",
      'const C = ["verify", "drive"];',
      'export function c() {\n  { const C = ["gate", "run"]; }\n  log("{");\n  return runBundle(C);\n}',
      'const D = ["gate", "run"];',
      'D.splice(0, 2, "verify", "drive");',
      "export const d = () => runBundle(D);",
      'function e() {\n  return ["gate", "run"];\n}',
      'e = () => ["verify", "drive"];',
      "export const f = () => runBundle(e());",
      'export const g = () => runBundle (["verify", "drive"]);',
    ].join("\n");
    expect(problems(jsSites("tools/x.mjs", text))).toEqual([
      unreadable("tools/x.mjs:2", "A"),
      unreadable("tools/x.mjs:4", "B"),
      unreadable("tools/x.mjs:9", "C"),
      unreadable("tools/x.mjs:13", "D"),
      unreadable("tools/x.mjs:18", "e()"),
      verifyMessage("tools/x.mjs:19", "verify drive"),
    ]);
  });

  it("refuses a change or a shadow that a misread regex would hide from the reader", () => {
    const hidden = (lines) => problems(jsSites("tools/x.mjs", lines.join("\n")));
    const regex = "  if (x) return /\\/*$/.test(x);";
    expect(
      hidden([
        'const A = ["gate", "run"];',
        "export function f(x) {",
        regex,
        '  A.unshift("verify"); /** x */',
        "  return runBundle(A);",
        "}",
      ]),
    ).toEqual([unreadable("tools/x.mjs:5", "A")]);
    expect(
      hidden([
        'const A = ["gate", "run"];',
        "export function f(x) {",
        regex,
        '  const A = ["verify", "drive"]; /** x */',
        "  return runBundle(A);",
        "}",
      ]),
    ).toEqual([unreadable("tools/x.mjs:5", "A")]);
  });

  it("finds a call that a misread regex or nested template would hide, and skips declarations in strings", () => {
    const regex =
      'function p(x) {\n  return /\\/*$/.test(x);\n}\nexport const a = () => runBundle(["verify", "drive"]);';
    expect(problems(jsSites("tools/x.mjs", regex))).toEqual([
      expect.stringMatching(/^tools\/x\.mjs:4: /),
    ]);
    const template = [
      "const quote = (w) => `'${w.replaceAll(\"'\", `'\\\\''`)}'`;",
      'export const b = () => bundleCheck(["verify", "doctor"], /ok/);',
    ].join("\n");
    expect(problems(jsSites("tools/x.mjs", template))).toEqual([
      expect.stringMatching(/^tools\/x\.mjs:2: /),
    ]);
    const inString = [
      'const A = ["verify", "drive"];',
      "log(\"const A = ['gate', 'run'];\");",
      "export const a = () => runBundle(A);",
    ].join("\n");
    expect(problems(jsSites("tools/x.mjs", inString))).toEqual([
      expect.stringMatching(/^tools\/x\.mjs:3: /),
    ]);
  });

  it("refuses a verify call in bundle.mjs itself, beside bundleCheck's pass-through", () => {
    const source = `${read(RUNNER)}\nexport const verifyAll = () => runBundle(["verify", "drive"]);\n`;
    const { sites, passThrough } = runnerSites(source);
    expect(passThrough).toBe(1);
    const line = source.split("\n").length - 1;
    expect(problems(sites)).toEqual([verifyMessage(`${RUNNER}:${String(line)}`, "verify drive")]);
  });

  it("refuses a runner that changes its arguments or spawns anything but the bundle with them", () => {
    const runner = read(RUNNER);
    const prefixed = runner.replace(
      "const result = runBundle(args, root, toolsRoot);",
      'args = ["verify", ...args];\n  const result = runBundle(args, root, toolsRoot);',
    );
    expect(runnerBody(prefixed)).toEqual([
      `${RUNNER}: assigns or changes \`args\`; the runner passes its callers' arguments on unchanged`,
    ]);
    const spawn = runner.replace("[bundle, ...args]", '[bundle, "verify", ...args]');
    expect(runnerBody(spawn)).toEqual([
      `${RUNNER}: no longer holds \`return run(process.execPath, [bundle, ...args], {\`; check that it runs only the bundle with its callers' arguments, then update this test`,
    ]);
    const hiddenChange = runner.replace(
      "const result = runBundle(args, root, toolsRoot);",
      'if (typeof ok === "string") return /\\/*$/.test(ok);\n  args = ["verify", ...args]; /** Runs it. */\n  const result = runBundle(args, root, toolsRoot);',
    );
    expect(runnerBody(hiddenChange)).toEqual([
      `${RUNNER}: assigns or changes \`args\`; the runner passes its callers' arguments on unchanged`,
    ]);
  });

  it("counts fork, argv0 and a node command string as starting Node", () => {
    for (const code of [
      'fork(join("tools", "vendor", "trellis" + ".mjs"), ["verify", "drive"]);',
      'execSync("node " + bundle + " verify drive");',
      "spawnSync(process.argv0, [bundle]);",
      "spawnSync(process.argv[0], [bundle]);",
    ]) {
      expect(STARTS_NODE.test(code)).toBe(true);
    }
    expect(STARTS_NODE.test('import { join } from "node:path";')).toBe(false);
  });

  it("refuses an aliased, a namespace and a dynamic import of bundle.mjs, and the runner as a value", () => {
    const text = [
      'import { BASE_REF, runBundle as rb } from "../lib/bundle.mjs";',
      'import * as b from "../lib/bundle.mjs";',
      "const run = bundleCheck;",
      'const m = await import("../lib/bundle.mjs");',
      'import {\n  BASE_REF,\n  runBundle,\n} from "../lib/bundle.mjs";',
      'runBundle(["gate", "run"]);',
    ].join("\n");
    expect(referenceProblems("tools/x.mjs", text)).toEqual([
      "tools/x.mjs:1: uses runBundle other than as a named import or a direct call; call it directly so this test can read its subcommand",
      "tools/x.mjs:3: uses bundleCheck other than as a named import or a direct call; call it directly so this test can read its subcommand",
      "tools/x.mjs:2: imports bundle.mjs whole; import runBundle or bundleCheck by name",
      "tools/x.mjs:4: imports bundle.mjs whole; import runBundle or bundleCheck by name",
    ]);
  });
});
