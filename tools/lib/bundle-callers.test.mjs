// The second safeguard behind the one dynamic import `pnpm promote` admits into the vendored CLI
// (docs/architecture/promote.md, "The one admitted import"): `trellis verify host`, which
// `trellis verify doctor|drive` start, imports a verify skill's `app.mjs` and drivers from the tree
// it runs in. The vendored CLI is the judge of this repository's gate, so no place here may invoke
// it with `verify`. This test finds every place that invokes it (the gate's Stage 0 checks and
// launchers through `runBundle`/`bundleCheck` of `tools/lib/bundle.mjs`, and every command line in
// `.trellis/gate.json`, workflows, git hooks, scripts and harness hooks) and pins each subcommand to
// an allow-list without `verify`.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./sh.mjs";

/** The subcommands the gate runs through the vendored CLI. Never `verify`. */
const ALLOWED = [
  "gate run",
  "hook stop",
  "map drift",
  "map lint",
  "ratchet check",
  "ratchet update",
];
const WHY =
  "`trellis verify` imports a skill's code (app.mjs, drivers) from the tree it runs in, so on a gate path judged-tree code would run inside the judge; promote admits that import only because no gate path runs `verify` (docs/architecture/promote.md)";

/** The end of the expression at `start`: a top-level `,`, `;` or unopened closer. */
function expressionEnd(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) {
      if (depth === 0) return i;
      depth--;
    } else if ((char === "," || char === ";") && depth === 0) return i;
  }
  return text.length;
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

/** The expression after `prefix` at or before `at` in `text` (searching back first), or "". */
function after(text, prefix, at) {
  const back = text.lastIndexOf(prefix, at);
  const index = back === -1 ? text.indexOf(prefix) : back;
  if (index === -1) return { expr: "", at: -1 };
  const start = index + prefix.length;
  return { expr: text.slice(start, expressionEnd(text, start)).trim(), at: start };
}

/**
 * The leading words of the argument array `expr` at `at` in `text`: string literals, spread arrays,
 * a `const` defined before it, or the array a local function returns; stops at the first element
 * it cannot read.
 */
function words(expr, text, at, depth = 0) {
  if (depth > 5) return [];
  const literal = /^(["'])([^"'`]*)\1$/.exec(expr);
  if (literal) return [literal[2]];
  if (expr.startsWith("...")) return words(expr.slice(3), text, at, depth + 1);
  if (expr.startsWith("[")) {
    const out = [];
    for (const element of elements(expr.slice(1, -1))) {
      const found = words(element, text, at, depth + 1);
      if (found.length === 0) break;
      out.push(...found);
    }
    return out;
  }
  const call = /^([A-Za-z_$][\w$]*)\(/.exec(expr);
  if (call) {
    const body = text.indexOf(`function ${call[1]}(`);
    if (body === -1) return [];
    const returned = after(text, "return ", text.indexOf("return [", body));
    return words(returned.expr, text, returned.at, depth + 1);
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(expr)) return [];
  const defined = after(text, `const ${expr} = `, at);
  return words(defined.expr, text, defined.at, depth + 1);
}

/** The subcommand in `args`: its first two words that are no flags, joined; "" if none. */
const subcommandOf = (args) =>
  args
    .slice(0, 2)
    .filter((word) => !word.startsWith("-"))
    .join(" ");

const lineAt = (text, index) => text.slice(0, index).split("\n").length;

/** Every `runBundle(…)` and `bundleCheck(…)` call on a code line of the module `file`. */
function jsSites(file, text) {
  return [...text.matchAll(/(?<!function )\b(?:runBundle|bundleCheck)\(/g)]
    .filter((m) => !/^\s*(?:\/\/|\*)/.test(text.split("\n")[lineAt(text, m.index) - 1] ?? ""))
    .map((m) => {
      const start = m.index + m[0].length;
      const expr = text.slice(start, expressionEnd(text, start)).trim();
      const sub = subcommandOf(words(expr, text, m.index));
      return { file, line: lineAt(text, m.index), subcommand: sub, expr };
    });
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

function repoSites() {
  const js = modules()
    .filter((path) => path !== "tools/lib/bundle.mjs")
    .flatMap((path) => jsSites(path, read(path)));
  return [...js, ...commandFiles().flatMap((path) => textSites(path, read(path)))];
}

describe("callers of the vendored CLI", () => {
  it("are exactly the gate's checks and launchers, each with an allowed subcommand", () => {
    const sites = repoSites();
    expect(sites.map(({ file, subcommand }) => `${file}: ${subcommand}`)).toEqual([
      "tools/gate/checks/feature-map.mjs: map lint",
      "tools/gate/checks/feature-map.mjs: map drift",
      "tools/gate/checks/ratchet.mjs: ratchet check",
      "tools/gate/checks/ratchet.mjs: ratchet update",
      "tools/gate/launch.mjs: gate run",
      "tools/hooks/stop.mjs: hook stop",
    ]);
    expect(problems(sites)).toEqual([]);
  });

  it("spawn it only through tools/lib/bundle.mjs: no other module names the bundle file", () => {
    const naming = modules().filter((path) => /\bBUNDLE\b|vendor\/trellis\.mjs/.test(read(path)));
    // promote.mjs builds it; the others name it in messages and call runBundle.
    expect(naming).toEqual([
      "tools/gate/checks/ratchet.mjs",
      "tools/gate/launch.mjs",
      "tools/hooks/stop.mjs",
      "tools/lib/bundle.mjs",
      "tools/promote.mjs",
    ]);
  });

  it("the allow-list holds no verify command", () => {
    expect(ALLOWED.filter((subcommand) => subcommand.startsWith("verify"))).toEqual([]);
  });
});

describe("problems", () => {
  const verifyMessage = (where, subcommand) =>
    `${where}: runs the vendored CLI with \`${subcommand}\`; ${WHY}`;

  it("refuses a check that calls verify, literally or through a const", () => {
    const text = [
      'const ARGS = ["verify", "drive", "app"];',
      'export const a = () => runBundle(["verify", "doctor"], root);',
      "export const b = () => bundleCheck(ARGS, /ok/, root);",
    ].join("\n");
    expect(problems(jsSites("tools/gate/checks/x.mjs", text))).toEqual([
      verifyMessage("tools/gate/checks/x.mjs:2", "verify doctor"),
      verifyMessage("tools/gate/checks/x.mjs:3", "verify drive"),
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

  it("refuses a subcommand off the allow-list and a call it cannot read", () => {
    const text =
      'runBundle(["policy", "check"]);\nfunction f(args) {\n  return runBundle(args);\n}';
    expect(problems(jsSites("tools/x.mjs", text))).toEqual([
      expect.stringMatching(
        /^tools\/x\.mjs:1: runs the vendored CLI with `policy check`, which is not on the allow-list \(gate run, /,
      ),
      "tools/x.mjs:3: cannot tell which subcommand this call of the vendored CLI runs (`args`); start its argument array with the subcommand as string literals",
    ]);
  });
});
