// The second safeguard behind the one dynamic import `pnpm promote` admits into the vendored CLI
// (docs/architecture/promote.md, "The one admitted import"): `aletha verify host`, which
// `aletha verify doctor|drive` start, imports a verify skill's `app.mjs` and drivers from the tree
// it runs in. The vendored CLI is the judge of this repository's gate, so no place here may invoke
// it with `verify`. This test reads every way this repository reaches it and holds each subcommand
// to an allow-list without `verify`. It parses no JavaScript: a call's subcommand is read only from
// an array literal of plain elements written in the call, or from a call pinned verbatim below;
// anything else is unreadable and fails.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./sh.mjs";

/**
 * The subcommands the gate runs through the vendored CLI: its Stage 0 checks and launchers, the
 * built-ins `gate run` runs for a `use` row, and `gate publish` in the job `publish` of
 * .github/workflows/gate.yml (#470), which reads only a results file; the proof commands
 * `tools/evidence.mjs` hands over (#402), which run the proof commands an agent gives or a record
 * holds and write the record, but judge no tree; and `hook edit` (#624), which runs the `edit`
 * commands of the gate config as `gate run --edited` does; and `usage record` (#656), which
 * `ticket.mjs ship` runs before the evidence commit and which reads the policy JSON and the
 * harnesses' session files, no code; and `hook start` (#734), which runs git and hashes the work
 * tree's files as bytes, loading none of them; and `receipt check` (#881), the built-in
 * `aletha/delos-receipt`, which reads the receipt and bundle files and asks git for the base's
 * policy and keys; and `review check` (#938), which reads the review as data and computes the
 * evidence change key; and `correct table --check` (#1231), the built-in `aletha/rule-table`, which
 * reads the tree's AGENTS.md, queue, gate config, workflows and hook files as text. None loads code
 * of the tree it judges. Never `verify`.
 */
const ALLOWED = [
  "correct check",
  "correct table",
  "evidence check",
  "evidence rerun",
  "evidence run",
  "evidence summary",
  "gate codeowners",
  "gate publish",
  "gate run",
  "hook edit",
  "hook start",
  "hook stop",
  "map drift",
  "map lint",
  "ratchet check",
  "ratchet update",
  "receipt check",
  "review check",
  "skills lint",
  "usage record",
];
const WHY =
  "`aletha verify` imports a skill's code (app.mjs, drivers) from the tree it runs in, so on a gate path judged-tree code would run inside the judge; promote admits that import only because no gate path runs `verify` (docs/architecture/promote.md)";
const RUNNER = "tools/lib/bundle.mjs";
const BUILTINS_SOURCE = "packages/core/src/gate-config.ts";
const UPDATE = "then update the pin in tools/lib/bundle-callers.test.mjs";

/**
 * The calls whose argument is not an array literal, each pinned: `call` starts the call, occurs
 * once in the module and, with `within`, inside that function; each of `functions` (name → sha256
 * of its text, from its `function` line to the first line that is just `}`) is defined once and
 * unchanged; with `head`, the module from its start through the line `through` hashes to `hash`;
 * each of `words` occurs exactly as often as given. A change to that text fails here until
 * someone looks at it. `subcommand` null: the runner's pass-through, whose callers are read
 * instead.
 */
const PINNED = [
  {
    file: "tools/gate/checks/ratchet.mjs",
    call: "runBundle([...args, ",
    subcommand: "ratchet check",
    functions: { judge: "7cd36fb772d03fb8f1e9bd3d57d24e0792c163adde6a85e06879168c955f7902" },
    within: "judge",
    head: null,
    words: {},
  },
  {
    file: "tools/gate/launch.mjs",
    call: "runBundle(bundleArgs(args, cwd), ",
    subcommand: "gate run",
    functions: { bundleArgs: "46a19f91ceabb20295413db8dc4db76abeeb1eb34ed0e1125d6c105219c70dec" },
    within: null,
    head: null,
    words: { bundleArgs: 2 },
  },
  {
    file: "tools/hooks/stop.mjs",
    call: "runBundle(BUNDLE_ARGS, ",
    subcommand: "hook stop",
    functions: { launch: "2c7049f4c0aaf1820088834a6ab8e6629dcc59f0ca16d299597b789d5796da53" },
    within: "launch",
    head: {
      through: 'const COMMAND = `\\`node ${BUNDLE} ${BUNDLE_ARGS.join(" ")}\\``;',
      hash: "c4ffb75b078096505f6d0bf399ec3a3ea2e3e564f2bfd3e66cb291d9fb10d4ec",
    },
    words: { BUNDLE_ARGS: 3 },
  },
  {
    file: RUNNER,
    call: "runner(process.execPath, [bundle, ",
    subcommand: null,
    functions: {
      runBundle: "7bd996429ed37d7bd38a0c2835146a23bbecec00841faadca5527a305551f2fc",
    },
    within: "runBundle",
    head: null,
    words: {},
  },
];

/**
 * Each built-in's first `args` line in `BUILTINS`, verbatim, with the subcommand it starts with.
 * An `args` that spans lines (local mode adds the state root, #924) is pinned by its first line
 * here and by `BUILTINS_HASH` as a whole.
 */
const BUILTIN_ARGS = {
  "aletha/map-lint": ["args: (check, _base, stateRoot) => [", "map lint"],
  "aletha/map-drift": ['args: (_check, base) => ["map", "drift", "--base", base],', "map drift"],
  "aletha/corrections": ["args: (_check, _base, stateRoot) => [", "correct check"],
  "aletha/rule-table": [
    'args: () => ["correct", "table", "--check", "--root", "."],',
    "correct table",
  ],
  "aletha/skills": ["args: (_check, _base, stateRoot) =>", "skills lint"],
  "aletha/codeowners": [
    'args: () => ["gate", "codeowners", "--check", ".github/CODEOWNERS"],',
    "gate codeowners",
  ],
  "aletha/evidence": ['args: () => ["evidence", "check"],', "evidence check"],
  "aletha/review": ['args: () => ["review", "check"],', "review check"],
  "aletha/delos-receipt": [
    'args: (check) => ["receipt", "check", "--min-isolation", check.minIsolation ?? "none"],',
    "receipt check",
  ],
};
/** How often `BUILTINS` occurs in its module: a new use of the table fails here first. */
const BUILTINS_WORDS = 6;
/** The sha256 of the table, from `const BUILTINS = {` through its `} satisfies …;` line. */
const BUILTINS_HASH = "053297e88a839069f18548af63092f09087a3114767916b2924f8bad3d6ca7a4";

const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const wordCount = (text, word) =>
  [...text.matchAll(new RegExp(`(?<![\\w$])${word.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))].length;

/** The subcommand in `args`: its first two words that are no flags, joined; "" if none. */
const subcommandOf = (args) =>
  args
    .slice(0, 2)
    .filter((word) => !word.startsWith("-"))
    .join(" ");

const CALL = /(?<!function\s+)\brunBundle\s*\(/g;
const STRING = `(?:"([^"\\n]*)"|'([^'\\n]*)')`;
const ELEMENT = `(?:"[^"\\n]*"|'[^'\\n]*'|(?:\\.\\.\\.)?[A-Za-z_$][\\w$]*)`;
// An array literal of plain elements (strings, names, spread names) that is the whole argument:
// it starts with two strings, and `]` is followed by the next argument or the end of the call.
const LITERAL = new RegExp(
  `^\\s*\\[\\s*${STRING}\\s*,\\s*${STRING}(?:\\s*,\\s*${ELEMENT})*\\s*,?\\s*\\]\\s*[,)]`,
);

/**
 * Every `runBundle(…)` call in the module `text` of `file`: its subcommand
 * from a plain array literal or from its pin; "" when it has neither.
 */
function jsSites(file, text, pins = PINNED) {
  return [...text.matchAll(CALL)].flatMap((m) => {
    const line = lineAt(text, m.index);
    const rest = text.slice(m.index + m[0].length);
    const literal = LITERAL.exec(rest);
    if (literal) {
      const words = [literal[1] ?? literal[2], literal[3] ?? literal[4]];
      return [{ file, line, subcommand: subcommandOf(words), expr: literal[0].trim() }];
    }
    const pin = pins.find(
      (p) =>
        p.file === file && text.startsWith(p.call, m.index) && pinChanges(p, text).length === 0,
    );
    if (pin?.subcommand === null) return [];
    const expr = pin?.call ?? rest.split("\n")[0]?.trim() ?? "";
    return [{ file, line, subcommand: pin?.subcommand ?? "", expr }];
  });
}

/** `[start, end]` of the one `function name(` in `text` up to its first line that is just `}`. */
function functionSpan(text, name) {
  const heads = [...text.matchAll(new RegExp(`^(?:export )?function ${name}\\(`, "gm"))];
  const end = heads.length === 1 ? text.indexOf("\n}\n", heads[0].index) : -1;
  return end === -1 ? null : [heads[0].index, end + 2];
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** The sha256 of `functionSpan`'s text, or "missing" without one. */
function functionHash(text, name) {
  const span = functionSpan(text, name);
  return span === null ? "missing" : sha256(text.slice(...span));
}

/** The sha256 of `text` from its start through the first line that is `through`, or "missing". */
function headHash(text, through) {
  const first = text.startsWith(`${through}\n`);
  const newline = first ? -1 : text.indexOf(`\n${through}\n`);
  if (!first && newline === -1) return "missing";
  return sha256(text.slice(0, newline + 1 + through.length + 1));
}

/** What differs between `pin` and the module `text`: the call, functions, head, word counts. */
function pinChanges(pin, text) {
  const head = pin.head === null ? null : headHash(text, pin.head.through);
  const calls = text.split(pin.call).length - 1;
  const span = pin.within === null ? null : functionSpan(text, pin.within);
  const at = text.indexOf(pin.call);
  const outside = span !== null && (at < span[0] || at > span[1]);
  return [
    ...(calls === 1 ? [] : [`the call occurs ${String(calls)} times`]),
    ...(outside ? [`the call is outside ${String(pin.within)}`] : []),
    ...Object.entries(pin.functions)
      .filter(([name, hash]) => functionHash(text, name) !== hash)
      .map(([name]) => `function ${name} is now ${functionHash(text, name)}`),
    ...(head === null || head === pin.head?.hash ? [] : [`the module's head is now ${head}`]),
    ...Object.entries(pin.words)
      .filter(([word, n]) => wordCount(text, word) !== n)
      .map(([word]) => `${word} now occurs ${String(wordCount(text, word))} times`),
  ];
}

/** One message per pin of `file` that the module `text` no longer matches. */
function pinProblems(file, text, pins = PINNED) {
  return pins
    .filter((pin) => pin.file === file)
    .flatMap((pin) => {
      const changes = pinChanges(pin, text);
      if (changes.length === 0) return [];
      const what = pin.subcommand === null ? "the runner's pass-through" : `\`${pin.subcommand}\``;
      return [
        `${file}: the pinned call ${pin.call}… changed (${changes.join("; ")}); check that it still runs ${what} and that nothing changes its arguments, ${UPDATE}`,
      ];
    });
}

/**
 * One message per use of `runBundle` in the module `file` other than a named import
 * from `bundle.mjs` and a direct call, and per namespace or dynamic import of `bundle.mjs`.
 */
function referenceProblems(file, text) {
  const imports = [...text.matchAll(/\bimport\s*\{[^}]*\}\s*from\s*["'][^"']*["']/g)];
  const named = (index) =>
    imports.find(
      (m) => index > m.index && index < m.index + m[0].length && /bundle\.mjs["']$/.test(m[0]),
    );
  const found = [...text.matchAll(/\b(runBundle)\b/g)]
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
        `${file}:${String(lineAt(text, m.index))}: imports bundle.mjs whole; import runBundle by name`,
    ),
  ];
}

/** Every command line in `text` that runs the vendored CLI, or the `aletha` bin with `verify`. */
function textSites(file, text) {
  const vendored = [...text.matchAll(/vendor\/aletha\.mjs\\?["']?((?:[ \t]+[^\s"'\\`;|&)]+)*)/g)];
  const bin = [...text.matchAll(/\baletha[ \t]+(verify(?:[ \t]+[\w-]+)?)/g)];
  return [...vendored, ...bin].map((m) => {
    const args = m[1].trim().split(/\s+/).filter(Boolean);
    return { file, line: lineAt(text, m.index), subcommand: subcommandOf(args), expr: m[0] };
  });
}

/**
 * The built-ins of the `BUILTINS` table in `source` with their pinned subcommands, and one
 * message per built-in that is not pinned or whose `args` line differs from its pin, for a table
 * whose text changed in any other way, and for a changed use count of the table.
 */
function builtins(source, pins = BUILTIN_ARGS, words = BUILTINS_WORDS, hash = BUILTINS_HASH) {
  const start = source.indexOf("const BUILTINS = {");
  const close = source.indexOf("\n} satisfies", start);
  const end = close === -1 ? -1 : source.indexOf("\n", close + 1);
  if (start === -1 || end === -1) {
    return { known: {}, problems: [`${BUILTINS_SOURCE}: no \`const BUILTINS = {…} satisfies\``] };
  }
  const block = source.slice(start, end + 1);
  const keys = [...block.matchAll(/^ {2}"([^"]+)": \{/gm)];
  const problems = keys.flatMap((m, i) => {
    const entry = block.slice(m.index, keys[i + 1]?.index ?? block.length);
    const lines = entry.split("\n").map((line) => line.trim());
    const pin = pins[m[1]];
    if (pin && lines.filter((line) => line.startsWith("args:")).join("\n") === pin[0]) return [];
    return [
      `${BUILTINS_SOURCE}: built-in ${m[1]} is new or its args changed; check that it never runs verify, ${UPDATE}`,
    ];
  });
  if (sha256(block) !== hash) {
    problems.push(
      `${BUILTINS_SOURCE}: the BUILTINS table changed (sha256 now ${sha256(block)}); check that no built-in runs verify, ${UPDATE}`,
    );
  }
  if (wordCount(source, "BUILTINS") !== words) {
    problems.push(
      `${BUILTINS_SOURCE}: BUILTINS now occurs ${String(wordCount(source, "BUILTINS"))} times; check that nothing adds to or changes the table, ${UPDATE}`,
    );
  }
  const known = Object.fromEntries(
    keys.filter((m) => pins[m[1]]).map((m) => [m[1], pins[m[1]][1]]),
  );
  return { known, problems };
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
        `${where}: cannot tell which subcommand this call of the vendored CLI runs (\`${expr}\`); pass an array literal that starts with the subcommand as strings, or pin the call verbatim in tools/lib/bundle-callers.test.mjs`,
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
  ".aletha/gate.json",
  "package.json",
  ".claude/settings.json",
  ...filesUnder(".githooks", /./),
  ...filesUnder(".github/workflows", /\.ya?ml$/),
  ...filesUnder(".omp", /\.ts$/),
];

/** Every site of the repository, and every problem with the pins and the built-ins. */
function repo() {
  const table = builtins(read(BUILTINS_SOURCE));
  const sites = [
    ...modules().flatMap((path) => jsSites(path, read(path))),
    ...commandFiles().flatMap((path) => textSites(path, read(path))),
    ...useSites(".aletha/gate.json", read(".aletha/gate.json"), table.known),
  ];
  const pinned = [...new Set(PINNED.map((pin) => pin.file))];
  const extra = [...pinned.flatMap((path) => pinProblems(path, read(path))), ...table.problems];
  return { sites, extra };
}

// The ways a module here starts Node: the running binary, `fork`, or a "node" command.
const STARTS_NODE =
  /process\.execPath|process\.argv0|process\.argv\[0\]|\bfork\s*\(|\b(?:run|spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*["'`]node\b(?!:)/;

describe("callers of the vendored CLI", () => {
  it("are exactly the gate's checks and launchers, each with an allowed subcommand", () => {
    const { sites, extra } = repo();
    expect(
      sites
        .filter(({ expr }) => !expr.startsWith("use "))
        .map(({ file, subcommand }) => `${file}: ${subcommand}`),
    ).toEqual([
      "tools/evidence.mjs: evidence run",
      "tools/evidence.mjs: evidence rerun",
      "tools/evidence.mjs: evidence summary",
      "tools/gate/checks/ratchet.mjs: ratchet check",
      "tools/gate/checks/ratchet.mjs: ratchet check",
      "tools/gate/checks/ratchet.mjs: ratchet update",
      "tools/gate/launch.mjs: gate run",
      "tools/hooks/edit.mjs: hook edit",
      "tools/hooks/start.mjs: hook start",
      "tools/hooks/stop.mjs: hook stop",
      "tools/ticket/commands/ship-evidence.mjs: usage record",
      ".github/workflows/gate.yml: gate publish",
    ]);
    expect([...problems(sites), ...extra]).toEqual([]);
  });

  it("reach runBundle only by name and by direct calls", () => {
    expect(modules().flatMap((path) => referenceProblems(path, read(path)))).toEqual([]);
  });

  it("spawn it only through tools/lib/bundle.mjs: no other module names the bundle or starts Node", () => {
    const matching = (pattern) => modules().filter((path) => pattern.test(read(path)));
    // promote.mjs builds it; the others name it in messages and call runBundle.
    expect(matching(/\bBUNDLE\b|vendor\/aletha\.mjs/)).toEqual([
      "tools/gate/checks/ratchet.mjs",
      "tools/gate/launch.mjs",
      "tools/hooks/edit.mjs",
      "tools/hooks/start.mjs",
      "tools/hooks/stop.mjs",
      "tools/lib/bundle.mjs",
      "tools/lib/evidence-handover.mjs",
      "tools/promote.mjs",
    ]);
    // Each runs a named script (the stop hook, tools/evidence.mjs, the gate launcher, a command
    // under the agent identity, tools/review.mjs in a test's scratch branch, and for
    // verify-controls the CLI from its sources, never the bundle); a new module here must run the vendored CLI only via runBundle.
    // promote-code.mjs starts nothing: it names these forms as the promote guard's data (#559).
    expect(matching(STARTS_NODE)).toEqual([
      "tools/identity/agent-session.mjs",
      "tools/lib/bundle.mjs",
      "tools/lib/review-brief-fixture.mjs",
      "tools/promote-code.mjs",
      "tools/ticket/commands/ship-evidence.mjs",
      "tools/ticket/commands/start.mjs",
      "tools/verify-controls/pair.mjs",
      ".omp/hooks/pre/aletha.ts",
    ]);
  });

  it("every built-in a use row can name is pinned and runs an allowed subcommand", () => {
    const { known, problems: changed } = builtins(read(BUILTINS_SOURCE));
    expect(Object.keys(known)).toEqual(Object.keys(BUILTIN_ARGS));
    expect(changed).toEqual([]);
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
    `${where}: cannot tell which subcommand this call of the vendored CLI runs (\`${expr}\`); pass an array literal that starts with the subcommand as strings, or pin the call verbatim in tools/lib/bundle-callers.test.mjs`;
  const sitesOf = (lines) => problems(jsSites("tools/x.mjs", lines.join("\n")));

  it("refuses a literal verify call, with any spacing", () => {
    expect(
      sitesOf([
        'export const a = () => runBundle(["verify", "doctor"], root);',
        'export const b = () => runBundle (\n  ["verify", "list", ...rest],\n  root,\n);',
      ]),
    ).toEqual([
      verifyMessage("tools/x.mjs:1", "verify doctor"),
      verifyMessage("tools/x.mjs:2", "verify list"),
    ]);
  });

  it("refuses every argument that is not a plain array literal and not pinned", () => {
    expect(
      sitesOf([
        "export const a = () => runBundle(ARGS, root);",
        "export const b = () => runBundle(args(), root);",
        'export const c = () => runBundle(["gate", "run"].map(() => "verify"));',
        'export const d = () => runBundle(["gate", "run" /* ] */, x]);',
        'export const e = () => runBundle(["gate", "run", f()]);',
        'export const f = () => runBundle([`gate`, "run"]);',
      ]),
    ).toEqual([
      unreadable("tools/x.mjs:1", "ARGS, root);"),
      unreadable("tools/x.mjs:2", "args(), root);"),
      unreadable("tools/x.mjs:3", '["gate", "run"].map(() => "verify"));'),
      unreadable("tools/x.mjs:4", '["gate", "run" /* ] */, x]);'),
      unreadable("tools/x.mjs:5", '["gate", "run", f()]);'),
      unreadable("tools/x.mjs:6", '[`gate`, "run"]);'),
    ]);
  });

  it("refuses a pinned call whose surroundings changed", () => {
    const pinned = (file, text) => pinProblems(file, text).join("\n");
    const stop = read("tools/hooks/stop.mjs");
    expect(pinned("tools/hooks/stop.mjs", `${stop}\nBUNDLE_ARGS.unshift("verify");\n`)).toBe(
      `tools/hooks/stop.mjs: the pinned call runBundle(BUNDLE_ARGS, … changed (BUNDLE_ARGS now occurs 4 times); check that it still runs \`hook stop\` and that nothing changes its arguments, ${UPDATE}`,
    );
    const exported = stop.replace("const BUNDLE_ARGS = [", "export const BUNDLE_ARGS = [");
    expect(pinned("tools/hooks/stop.mjs", exported)).toMatch(
      / \(the module's head is now [0-9a-f]{64}\); /,
    );
    const commented = stop
      .replace("const BUNDLE_ARGS = [", "/* const BUNDLE_ARGS = [")
      .replace('"omp"];', '"omp"]; */\nglobalThis["BUNDLE" + "_ARGS"] = ["verify", "drive"];');
    expect(pinned("tools/hooks/stop.mjs", commented)).toMatch(
      / \(the module's head is now [0-9a-f]{64}\); /,
    );
    const ratchet = read("tools/gate/checks/ratchet.mjs");
    const judge = (from, to) => pinned("tools/gate/checks/ratchet.mjs", ratchet.replace(from, to));
    expect(
      judge(
        "  const ran = runBundle([...args, ",
        '  args.unshift("verify");\n  const ran = runBundle([...args, ',
      ),
    ).toMatch(/ \(function judge is now [0-9a-f]{64}\); /);
    expect(
      judge(
        "function judge(json, admit, root, toolsRoot) {\n  const args",
        'function judge(json, admit, root, toolsRoot, args = ["verify", "drive"]) {\n  // const args',
      ),
    ).toMatch(/ \(function judge is now [0-9a-f]{64}\); /);
    const copy = `${ratchet}\nexport function other(root) {\n  const args = ["verify", "drive"];\n  return runBundle([...args, "--base"], root);\n}\n`;
    expect(pinned("tools/gate/checks/ratchet.mjs", copy)).toMatch(/ \(the call occurs 2 times\); /);
    const launch = read("tools/gate/launch.mjs").replace(
      "  const flags = [];",
      '  const flags = [];\n  if (cwd === "") return ["verify", "drive"];',
    );
    expect(pinned("tools/gate/launch.mjs", launch)).toMatch(
      / \(function bundleArgs is now [0-9a-f]{64}\); /,
    );
  });

  it("refuses a verify call in bundle.mjs itself and a runner that changes its arguments", () => {
    const runner = read(RUNNER);
    const appended = `${runner}\nexport const verifyAll = () => runBundle(["verify", "drive"]);\n`;
    const line = appended.split("\n").length - 1;
    expect(problems(jsSites(RUNNER, appended))).toEqual([
      verifyMessage(`${RUNNER}:${String(line)}`, "verify drive"),
    ]);
    const changed = (from, to) => pinProblems(RUNNER, runner.replace(from, to)).join("\n");
    const spawnLine = "  const bundle = join(toolsRoot, BUNDLE);";
    expect(changed(spawnLine, `${spawnLine}\n  arguments[0].unshift("verify", "drive");`)).toMatch(
      / \(function runBundle is now [0-9a-f]{64}\); /,
    );
    expect(changed("[bundle, ...args]", '[bundle, "verify", ...args]')).toMatch(
      / \(function runBundle is now [0-9a-f]{64}\); /,
    );
  });

  it("refuses verify in a gate row, a workflow step and through the aletha bin", () => {
    const row = '"run": "node \\"$ALETHA_GATE_JUDGE/tools/vendor/aletha.mjs\\" verify drive app"';
    expect(problems(textSites(".aletha/gate.json", `{\n${row}\n}`))).toEqual([
      verifyMessage(".aletha/gate.json:2", "verify drive"),
    ]);
    const step = "      - run: pnpm exec aletha verify doctor\n";
    expect(problems(textSites(".github/workflows/gate.yml", step))).toEqual([
      verifyMessage(".github/workflows/gate.yml:1", "verify doctor"),
    ]);
  });

  it("refuses a new or changed built-in, any other change to the table, a new use of it, and a use row it does not know", () => {
    const source = read(BUILTINS_SOURCE);
    const table =
      / the BUILTINS table changed \(sha256 now [0-9a-f]{64}\); check that no built-in runs verify, /;
    const added = source.replace(
      '  "aletha/skills": {',
      '  "aletha/drive": {\n    args: () => ["verify", "drive"],\n  },\n  "aletha/skills": {',
    );
    expect(builtins(added).problems).toEqual([
      `${BUILTINS_SOURCE}: built-in aletha/drive is new or its args changed; check that it never runs verify, ${UPDATE}`,
      expect.stringMatching(table),
    ]);
    const changedArgs = source.replace(
      'args: () => ["gate", "codeowners", "--check", ".github/CODEOWNERS"],',
      'args: () => ["verify", "drive"],',
    );
    expect(builtins(changedArgs).problems).toEqual([
      `${BUILTINS_SOURCE}: built-in aletha/codeowners is new or its args changed; check that it never runs verify, ${UPDATE}`,
      expect.stringMatching(table),
    ]);
    const used = `${source}\nObject.assign(BUILTINS, {});\n`;
    expect(builtins(used).problems).toEqual([
      `${BUILTINS_SOURCE}: BUILTINS now occurs 7 times; check that nothing adds to or changes the table, ${UPDATE}`,
    ]);
    const spread = source
      .replace(
        "const BUILTINS = {",
        'const DRIVE = { args: () => ["verify", "drive"] };\nconst BUILTINS = {',
      )
      .replace(
        'fix: "correct the SKILL.md frontmatter",',
        'fix: "correct the SKILL.md frontmatter", ...DRIVE,',
      );
    expect(builtins(spread).problems).toEqual([expect.stringMatching(table)]);
    const config = JSON.stringify({ checks: [{ id: "c", use: "aletha/x" }] }, null, 2);
    expect(problems(useSites(".aletha/gate.json", config, builtins(source).known))).toEqual([
      unreadable(".aletha/gate.json:5", "use aletha/x"),
    ]);
  });

  it("refuses a subcommand off the allow-list", () => {
    expect(sitesOf(['runBundle(["policy", "check"]);'])).toEqual([
      expect.stringMatching(
        /^tools\/x\.mjs:1: runs the vendored CLI with `policy check`, which is not on the allow-list \(correct check, /,
      ),
    ]);
  });

  it("refuses an aliased, a namespace and a dynamic import of bundle.mjs, and the runner as a value", () => {
    const text = [
      'import { BASE_REF, runBundle as rb } from "../lib/bundle.mjs";',
      'import * as b from "../lib/bundle.mjs";',
      "const run = runBundle;",
      'const m = await import("../lib/bundle.mjs");',
      'import {\n  BASE_REF,\n  runBundle,\n} from "../lib/bundle.mjs";',
      'runBundle(["gate", "run"]);',
    ].join("\n");
    expect(referenceProblems("tools/x.mjs", text)).toEqual([
      "tools/x.mjs:1: uses runBundle other than as a named import or a direct call; call it directly so this test can read its subcommand",
      "tools/x.mjs:3: uses runBundle other than as a named import or a direct call; call it directly so this test can read its subcommand",
      "tools/x.mjs:2: imports bundle.mjs whole; import runBundle by name",
      "tools/x.mjs:4: imports bundle.mjs whole; import runBundle by name",
    ]);
  });

  it("counts fork, argv0 and a node command string as starting Node", () => {
    for (const code of [
      'fork(join("tools", "vendor", "aletha" + ".mjs"), ["verify", "drive"]);',
      'execSync("node " + bundle + " verify drive");',
      "spawnSync(process.argv0, [bundle]);",
      "spawnSync(process.argv[0], [bundle]);",
    ]) {
      expect(STARTS_NODE.test(code)).toBe(true);
    }
    expect(STARTS_NODE.test('import { join } from "node:path";')).toBe(false);
  });
});
