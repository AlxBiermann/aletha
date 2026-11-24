// The second safeguard behind the one dynamic import `pnpm promote` admits into the vendored CLI
// (docs/architecture/promote.md, "The one admitted import"): `trellis verify host`, which
// `trellis verify doctor|drive` start, imports a verify skill's `app.mjs` and drivers from the tree
// it runs in. The vendored CLI is the judge of this repository's gate, so no place here may invoke
// it with `verify`. This test reads every way this repository reaches it and holds each subcommand
// to an allow-list without `verify`. It parses no JavaScript: a call's subcommand is read only from
// an array literal of plain elements written in the call, or from a call pinned verbatim below;
// anything else is unreadable and fails.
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
const RUNNER = "tools/lib/bundle.mjs";
const BUILTINS_SOURCE = "packages/core/src/gate-config.ts";
const UPDATE = "then update the pin in tools/lib/bundle-callers.test.mjs";

/**
 * The calls whose argument is not an array literal, each pinned verbatim: `call` starts the call,
 * every `text` stands in the module as written, and each word occurs exactly as often as given, so
 * no new line can change the arguments without failing here. `subcommand` null: the runner's
 * pass-through, whose callers are read instead.
 */
const PINNED = [
  {
    file: "tools/gate/checks/ratchet.mjs",
    call: "runBundle([...args, ",
    subcommand: "ratchet check",
    text: [
      [
        '  const args = ["ratchet", "check", "--eslint-json", json, "--baseline", BASELINE];',
        "  const admit = configChanged(root) ? [ADMIT] : [];",
        '  const ran = runBundle([...args, "--base", BASE_REF, ...admit], root, toolsRoot);',
      ].join("\n"),
    ],
    words: {},
  },
  {
    file: "tools/gate/launch.mjs",
    call: "runBundle(bundleArgs(args, cwd), ",
    subcommand: "gate run",
    text: [
      [
        "export function bundleArgs(args, cwd) {",
        "  const flags = [];",
        "  for (let i = 0; i < args.length; i++) {",
        "    const arg = args[i];",
        '    if (arg === "--root" && i + 1 < args.length) flags.push(arg, absolute(args[++i], cwd));',
        '    else if (arg.startsWith("--root=")) flags.push(`--root=${absolute(arg.slice(7), cwd)}`);',
        '    else if (arg !== "--") flags.push(arg);',
        "  }",
        '  const given = flags.some((arg) => arg === "--budget" || arg.startsWith("--budget="));',
        '  return ["gate", "run", ...(given ? [] : ["--budget", String(BUDGET_SECONDS)]), ...flags];',
        "}",
      ].join("\n"),
    ],
    words: { bundleArgs: 2 },
  },
  {
    file: "tools/hooks/stop.mjs",
    call: "runBundle(BUNDLE_ARGS, ",
    subcommand: "hook stop",
    text: [
      'const BUNDLE_ARGS = ["hook", "stop", "--harness", "omp"];',
      'const COMMAND = `\\`node ${BUNDLE} ${BUNDLE_ARGS.join(" ")}\\``;',
      "  const result = runBundle(BUNDLE_ARGS, root, root, options);",
    ],
    words: { BUNDLE_ARGS: 3 },
  },
  {
    file: RUNNER,
    call: "runBundle(args, root, toolsRoot)",
    subcommand: null,
    text: [
      "export function runBundle(args, root = ROOT, toolsRoot = ROOT, options = {}) {",
      "  return run(process.execPath, [bundle, ...args], {",
      "export function bundleCheck(args, ok, root = ROOT, toolsRoot = ROOT) {",
      "  const result = runBundle(args, root, toolsRoot);",
    ],
    words: { args: 5 },
  },
];

/** Each built-in's `args` line in `BUILTINS`, verbatim, with the subcommand it starts with. */
const BUILTIN_ARGS = {
  "trellis/map-lint": [
    'args: (check) => ["map", "lint", ...(check.dir === undefined ? [] : [check.dir])],',
    "map lint",
  ],
  "trellis/map-drift": ['args: (_check, base) => ["map", "drift", "--base", base],', "map drift"],
  "trellis/corrections": [
    'args: () => ["correct", "check", "--file", CORRECTIONS_PATH],',
    "correct check",
  ],
  "trellis/skills": ['args: () => ["skills", "lint"],', "skills lint"],
  "trellis/codeowners": [
    'args: () => ["gate", "codeowners", "--check", ".github/CODEOWNERS"],',
    "gate codeowners",
  ],
};
/** How often `BUILTINS` occurs in its module: a new use of the table fails here first. */
const BUILTINS_WORDS = 6;

const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const wordCount = (text, word) =>
  [...text.matchAll(new RegExp(`(?<![\\w$])${word.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))].length;

/** The subcommand in `args`: its first two words that are no flags, joined; "" if none. */
const subcommandOf = (args) =>
  args
    .slice(0, 2)
    .filter((word) => !word.startsWith("-"))
    .join(" ");

const CALL = /(?<!function\s+)\b(?:runBundle|bundleCheck)\s*\(/g;
const STRING = `(?:"([^"\\n]*)"|'([^'\\n]*)')`;
const ELEMENT = `(?:"[^"\\n]*"|'[^'\\n]*'|(?:\\.\\.\\.)?[A-Za-z_$][\\w$]*)`;
// An array literal of plain elements (strings, names, spread names) that is the whole argument:
// it starts with two strings, and `]` is followed by the next argument or the end of the call.
const LITERAL = new RegExp(
  `^\\s*\\[\\s*${STRING}\\s*,\\s*${STRING}(?:\\s*,\\s*${ELEMENT})*\\s*,?\\s*\\]\\s*[,)]`,
);

/**
 * Every `runBundle(…)` and `bundleCheck(…)` call in the module `text` of `file`: its subcommand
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
    const pin = pins.find((p) => p.file === file && text.startsWith(p.call, m.index));
    if (pin?.subcommand === null) return [];
    const expr = pin?.call ?? rest.split("\n")[0]?.trim() ?? "";
    return [{ file, line, subcommand: pin?.subcommand ?? "", expr }];
  });
}

/** One message per pin of `file` whose text or word counts differ from the module `text`. */
function pinProblems(file, text, pins = PINNED) {
  return pins
    .filter((pin) => pin.file === file)
    .flatMap((pin) => {
      const missing = pin.text.filter((part) => !text.includes(part));
      const counts = Object.entries(pin.words).filter(([word, n]) => wordCount(text, word) !== n);
      if (missing.length === 0 && counts.length === 0) return [];
      const what = pin.subcommand === null ? "the runner's pass-through" : `\`${pin.subcommand}\``;
      return [
        `${file}: the pinned call ${pin.call}… changed (${[...missing.map((part) => `missing \`${part.split("\n")[0] ?? ""}\``), ...counts.map(([word]) => `${word} now occurs ${String(wordCount(text, word))} times`)].join("; ")}); check that it still runs ${what} and that nothing changes its arguments, ${UPDATE}`,
      ];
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
 * The built-ins of the `BUILTINS` table in `source` with their pinned subcommands, and one
 * message per built-in that is not pinned or whose `args` line differs from its pin, and for a
 * changed use count of the table.
 */
function builtins(source, pins = BUILTIN_ARGS, words = BUILTINS_WORDS) {
  const start = source.indexOf("const BUILTINS = {");
  const end = source.indexOf("\n} satisfies", start);
  if (start === -1 || end === -1) {
    return { known: {}, problems: [`${BUILTINS_SOURCE}: no \`const BUILTINS = {…} satisfies\``] };
  }
  const block = source.slice(start, end);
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
  ".trellis/gate.json",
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
    ...useSites(".trellis/gate.json", read(".trellis/gate.json"), table.known),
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
      "tools/gate/checks/feature-map.mjs: map lint",
      "tools/gate/checks/feature-map.mjs: map drift",
      "tools/gate/checks/ratchet.mjs: ratchet check",
      "tools/gate/checks/ratchet.mjs: ratchet update",
      "tools/gate/launch.mjs: gate run",
      "tools/hooks/stop.mjs: hook stop",
    ]);
    expect([...problems(sites), ...extra]).toEqual([]);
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

  it("refuses a literal verify call, with either runner and any spacing", () => {
    expect(
      sitesOf([
        'export const a = () => runBundle(["verify", "doctor"], root);',
        "export const b = () => bundleCheck(['verify', 'drive', app], /ok/, root);",
        'export const c = () => runBundle (\n  ["verify", "list", ...rest],\n  root,\n);',
      ]),
    ).toEqual([
      verifyMessage("tools/x.mjs:1", "verify doctor"),
      verifyMessage("tools/x.mjs:2", "verify drive"),
      verifyMessage("tools/x.mjs:3", "verify list"),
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
    const stop = read("tools/hooks/stop.mjs");
    const mutated = `${stop}\nBUNDLE_ARGS.unshift("verify");\n`;
    expect(pinProblems("tools/hooks/stop.mjs", mutated)).toEqual([
      `tools/hooks/stop.mjs: the pinned call runBundle(BUNDLE_ARGS, … changed (BUNDLE_ARGS now occurs 4 times); check that it still runs \`hook stop\` and that nothing changes its arguments, ${UPDATE}`,
    ]);
    const ratchet = read("tools/gate/checks/ratchet.mjs").replace(
      "  const admit = configChanged(root)",
      '  args.unshift("verify");\n  const admit = configChanged(root)',
    );
    expect(pinProblems("tools/gate/checks/ratchet.mjs", ratchet)).toEqual([
      expect.stringMatching(
        /^tools\/gate\/checks\/ratchet\.mjs: the pinned call runBundle\(\[\.\.\.args, … changed \(missing ` {2}const args = \["ratchet", "check"/,
      ),
    ]);
    const launch = read("tools/gate/launch.mjs").replace(
      "  const flags = [];",
      '  const flags = [];\n  if (cwd === "") return ["verify", "drive"];',
    );
    expect(pinProblems("tools/gate/launch.mjs", launch)).toEqual([
      expect.stringMatching(
        /^tools\/gate\/launch\.mjs: the pinned call runBundle\(bundleArgs\(args, cwd\), … changed \(missing `export function bundleArgs\(args, cwd\) \{`\)/,
      ),
    ]);
  });

  it("refuses a verify call in bundle.mjs itself and a runner that changes its arguments", () => {
    const runner = read(RUNNER);
    const appended = `${runner}\nexport const verifyAll = () => runBundle(["verify", "drive"]);\n`;
    const line = appended.split("\n").length - 1;
    expect(problems(jsSites(RUNNER, appended))).toEqual([
      verifyMessage(`${RUNNER}:${String(line)}`, "verify drive"),
    ]);
    const changedArgs = runner.replace(
      "  const result = runBundle(args, root, toolsRoot);",
      '  args &&= ["verify", ...args];\n  const result = runBundle(args, root, toolsRoot);',
    );
    expect(pinProblems(RUNNER, changedArgs)).toEqual([
      `${RUNNER}: the pinned call runBundle(args, root, toolsRoot)… changed (args now occurs 7 times); check that it still runs the runner's pass-through and that nothing changes its arguments, ${UPDATE}`,
    ]);
    const spawn = runner.replace("[bundle, ...args]", '[bundle, "verify", ...args]');
    expect(pinProblems(RUNNER, spawn)).toEqual([
      `${RUNNER}: the pinned call runBundle(args, root, toolsRoot)… changed (missing \`  return run(process.execPath, [bundle, ...args], {\`); check that it still runs the runner's pass-through and that nothing changes its arguments, ${UPDATE}`,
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

  it("refuses a new or changed built-in, a new use of the table, and a use row it does not know", () => {
    const source = read(BUILTINS_SOURCE);
    const added = source.replace(
      '  "trellis/skills": {',
      '  "trellis/drive": {\n    args: () => ["verify", "drive"],\n  },\n  "trellis/skills": {',
    );
    expect(builtins(added).problems).toEqual([
      `${BUILTINS_SOURCE}: built-in trellis/drive is new or its args changed; check that it never runs verify, ${UPDATE}`,
    ]);
    const changedArgs = source.replace(
      'args: () => ["skills", "lint"],',
      'args: () => ["verify", "drive"],',
    );
    expect(builtins(changedArgs).problems).toEqual([
      `${BUILTINS_SOURCE}: built-in trellis/skills is new or its args changed; check that it never runs verify, ${UPDATE}`,
    ]);
    const used = `${source}\nObject.assign(BUILTINS, {});\n`;
    expect(builtins(used).problems).toEqual([
      `${BUILTINS_SOURCE}: BUILTINS now occurs 7 times; check that nothing adds to or changes the table, ${UPDATE}`,
    ]);
    const config = JSON.stringify({ checks: [{ id: "c", use: "trellis/x" }] }, null, 2);
    expect(problems(useSites(".trellis/gate.json", config, builtins(source).known))).toEqual([
      unreadable(".trellis/gate.json:5", "use trellis/x"),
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
});
