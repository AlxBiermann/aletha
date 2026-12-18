// A detached Git maintenance process can remove its lock while a test copies the repo (#943).
// Check the command, not the config beside it: only initScratchGit owns scratch initialization.
import { globSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import config from "../../../vitest.config.ts";
import { gitSubcommandIndex } from "../../hooks/command-guard-git.mjs";
import { simpleCommands } from "../../lib/proof-command.mjs";
import { ROOT } from "../../lib/sh.mjs";

const GIT = new Set(["git", "gitOk", "gitIn"]);
const PROCESS = new Set(["run", "spawn", "spawnSync", "execFile", "execFileSync"]);
const SHELL = new Set(["exec", "execSync", "sh", "shell"]);

function calledName(expression) {
  const callee = ts.skipOuterExpressions(expression);
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (ts.isElementAccessExpression(callee)) return literal(callee.argumentExpression);
}

// Keep an interpolated path or option value in its word position, without evaluating it.
function literal(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => `$value${span.literal.text}`).join("");
  }
  return "";
}

// Follow local argv bindings to the literal at its definition. A list is Git argv only when
// consumed by a Git call: the suite also loops over lists of Aletha commands starting with init.
function elements(expression) {
  return values(expression).flatMap((node) =>
    ts.isArrayLiteralExpression(node) ? node.elements : [],
  );
}

function values(expression) {
  const node = ts.skipOuterExpressions(expression);
  if (!ts.isIdentifier(node)) return [node];
  const matches = (declaration) => declaration.name.text === node.text;
  for (let scope = node.parent; scope; scope = scope.parent) {
    if (ts.isForOfStatement(scope) && scope.expression.end < node.pos) {
      if (scope.initializer.declarations?.some(matches)) return elements(scope.expression);
    }
    if (ts.isFunctionLike(scope) && scope.parameters.some(matches)) {
      const call = scope.parent;
      if (
        matches(scope.parameters[0]) &&
        ts.isCallExpression(call) &&
        ts.isPropertyAccessExpression(call.expression) &&
        ["forEach", "map"].includes(call.expression.name.text)
      ) {
        return elements(call.expression.expression);
      }
      break;
    }
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (statement.end > node.pos) break;
      if (!ts.isVariableStatement(statement)) continue;
      const declaration = statement.declarationList.declarations.find(matches);
      if (declaration) return declaration.initializer ? values(declaration.initializer) : [node];
    }
  }
  return [node];
}

/** Expand literal argv, including the suite's [...identity, ...args] in a command loop. */
function* commands(args, start = 0) {
  for (let i = start; i < args.length; i++) {
    const arg = args[i];
    const options = values(ts.isSpreadElement(arg) ? arg.expression : arg);
    if (
      options.length === 0 ||
      (options.length === 1 && options[0] === arg && !ts.isArrayLiteralExpression(arg))
    )
      continue;
    for (const option of options) {
      // An unknown spread (e.g. Git identity options) has no literal words of its own.
      const items = ts.isArrayLiteralExpression(option)
        ? option.elements
        : ts.isSpreadElement(arg)
          ? []
          : [option];
      yield* commands([...args.slice(0, i), ...items, ...args.slice(i + 1)], i);
    }
    return;
  }
  yield args;
}

function initIndex(args) {
  const index = gitSubcommandIndex(args);
  return args[index] === "init" ? index : -1;
}

function shellInit(text) {
  return simpleCommands(text).some((words) => {
    const index = words.findIndex(
      (word) => !/^(?:\w+=|env$|command$|exec$|if$|then$|!$)/.test(word),
    );
    if (index < 0 || basename(words[index]) !== "git") return false;
    return initIndex(words.slice(index + 1)) !== -1;
  });
}

function checkCall(call, report) {
  const name = calledName(call.expression);
  if (!GIT.has(name) && !PROCESS.has(name) && !SHELL.has(name)) return;
  if (
    name === "exec" &&
    call.expression.expression?.kind === ts.SyntaxKind.RegularExpressionLiteral
  )
    return;
  for (const args of commands(call.arguments)) {
    if (!args.length) continue;
    const words = args.map(literal);
    let start = 0;
    if (GIT.has(name)) {
      // git(...args), git(cwd, env, ...args), gitIn(args, cwd), scratch.git(...args).
      while (start < words.length && (!words[start] || /^[./]/.test(words[start]))) start++;
    } else if (basename(words[0]) === "git") {
      start = 1;
    } else {
      if (SHELL.has(name) || name === "run" || name === "spawn" || name === "spawnSync") {
        if (shellInit(words[0])) report(args[0]);
      }
      if (/^(?:ba|da|z)?sh$/.test(basename(words[0]))) {
        const flag = words.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word));
        if (flag > 0 && shellInit(words[flag + 1] ?? "")) report(args[flag + 1]);
      }
      continue;
    }
    const command = initIndex(words.slice(start));
    if (command !== -1) report(args[start + command]);
  }
}

function findings(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const sites = new Set();
  function visit(node) {
    if (ts.isCallExpression(node)) checkCall(node, (site) => sites.add(site.getStart(source)));
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...sites]
    .sort((a, b) => a - b)
    .map((position) => {
      const line = source.getLineAndCharacterOfPosition(position).line + 1;
      return `${file}:${line}: replace git init with initScratchGit from fixtures/git/scratch.ts`;
    });
}

const TS = "packages/cli/src/probe.test.ts";
const MJS = "tools/probe.test.mjs";

it.each([
  [TS, 'const cwd: string = dir;\nexecFileSync("git", ["init", "-q"], { cwd });', [2]],
  [MJS, 'cp.spawnSync("git", ["-C", dir, "-c", "gc.auto=0",\n "init", "--bare", dest]);', [2]],
  [
    MJS,
    'run("git", ["init"]);\ngit("config", "gc.auto", "0");\ngit("config", "maintenance.auto", "false");',
    [1],
  ],
  [TS, 'git(dir, env, "init", "-b", "main");\ngitOk("init", "-q", "sub");', [1, 2]],
  [MJS, 'gitIn(["init", "-q"], repo);\nscratch.git("init", "--bare", dest);', [1, 2]],
  [TS, 'const args = ["--git-dir", dir, "init"] as const;\ngit(dir, args);', [1]],
  [
    TS,
    `for (const args of [
    ["init", "-q"],
    ["add", "-A"],
    ["init", "--bare", origin],
  ]) spawnSync("git", [...identity, ...args], { cwd });`,
    [2, 4],
  ],
  [
    MJS,
    `const steps = [
    ["init", "-q"],
    ["commit", "-m", "init"],
  ];
  steps.forEach(args => git(...args));`,
    [2],
  ],
  [MJS, 'execSync("cd repo && git init --bare origin.git");', [1]],
  [TS, 'child.exec(`git -C "${dir}" init -q`);', [1]],
  [MJS, 'spawn("/bin/sh", ["-c", "git -c gc.auto=0 init"]);', [1]],
])("rejects direct git init in %s: %s", (file, source, lines) => {
  expect(findings(file, source)).toEqual(
    lines.map(
      (line) =>
        `${file}:${line}: replace git init with initScratchGit from fixtures/git/scratch.ts`,
    ),
  );
});

it("accepts scratch helper calls, Aletha init, comments and non-command text", () => {
  expect(
    findings(
      TS,
      `
    // git("init"); execSync("git init");
    /* spawnSync("git", ["init"]); */
    const note: string = "git init";
    expect(error).toContain("git init");
    /git/.exec("git init");
    const sample = 'gitOk("init");';
    const unrelated = ["init", "--bare"];
    initScratchGit({ cwd, env, target: "init" });
    configureScratchGit({ cwd, env });
    git(dir, "commit", "-m", "init");
    scratch.git("submodule", "init");
    run("git", ["-C", "init", "status"]);
    execSync('echo "git init" && aletha init');
    spawnSync("aletha", ["init"]);
    for (const args of [["init", "--local"], ["init", "detect"]]) runCli(args);
  `,
    ),
  ).toEqual([]);
});

it("all repository tests use scratch initialization", () => {
  const files = new Set();
  for (const { test } of config.test.projects) {
    for (const file of globSync(test.include, { cwd: ROOT, exclude: test.exclude }))
      files.add(file);
  }
  for (const root of ["packages/", "tools/", ".agents/skills/verify-aletha/scripts/"]) {
    expect(
      [...files].some((file) => file.startsWith(root)),
      `no tests scanned under ${root}`,
    ).toBe(true);
  }
  const problems = [...files].flatMap((file) =>
    findings(file, readFileSync(join(ROOT, file), "utf8")),
  );
  expect(problems, problems.join("\n")).toEqual([]);
});
