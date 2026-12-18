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
function binding(identifier) {
  const matches = ({ name }) =>
    name.text === identifier.text ||
    (ts.isArrayBindingPattern(name) &&
      name.elements.some((item) => item.name?.text === identifier.text));
  for (let scope = identifier.parent; scope; scope = scope.parent) {
    if (ts.isForOfStatement(scope) && scope.expression.end < identifier.pos) {
      const declaration = scope.initializer.declarations?.find(matches);
      if (declaration) return { pattern: declaration.name, list: scope.expression };
    }
    if (ts.isFunctionLike(scope) && scope.parameters.some(matches)) {
      const call = scope.parent;
      if (
        matches(scope.parameters[0]) &&
        ts.isCallExpression(call) &&
        ts.isPropertyAccessExpression(call.expression) &&
        ["forEach", "map"].includes(call.expression.name.text)
      ) {
        return { pattern: scope.parameters[0].name, list: call.expression.expression };
      }
      break;
    }
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === identifier.text)
        return statement;
      if (statement.end > identifier.pos || !ts.isVariableStatement(statement)) continue;
      const declaration = statement.declarationList.declarations.find(matches);
      if (declaration) return declaration;
    }
  }
}

// A command and its arguments must come from the same row, never a cross product such as
// the executable in ["git", "status"] and the argument in ["aletha", "init"].
function* values(expression, rows) {
  const node = ts.skipOuterExpressions(expression);
  const local = ts.isIdentifier(node) && binding(node);
  if (local?.initializer && ts.isIdentifier(local.name)) {
    yield* values(local.initializer, rows);
    return;
  }
  if (!local?.list) {
    yield ts.isArrayLiteralExpression(node) ? node.elements : node;
    return;
  }
  const { pattern, list } = local;
  if (!rows.has(pattern)) {
    for (const items of values(list, rows)) {
      if (!Array.isArray(items)) continue;
      for (const row of items) {
        rows.set(pattern, row);
        yield* values(node, rows);
        rows.delete(pattern);
      }
    }
    return;
  }
  for (const row of values(rows.get(pattern), rows)) {
    if (ts.isIdentifier(pattern)) yield row;
    else if (Array.isArray(row)) {
      const i = pattern.elements.findIndex((item) => item.name?.text === node.text);
      if (pattern.elements[i].dotDotDotToken) yield row.slice(i);
      else if (row[i]) yield* values(row[i], rows);
    }
  }
}

/** Expand literal argv, including the suite's [...identity, ...args] in a command loop. */
function* commands(args, start = 0, rows = new Map()) {
  for (let i = start; i < args.length; i++) {
    const arg = args[i];
    const spread = ts.isSpreadElement(arg);
    let expanded = false;
    for (const value of values(spread ? arg.expression : arg, rows)) {
      if (value === arg) continue;
      expanded = true;
      // An unknown spread (e.g. Git identity options) has no literal words of its own.
      const items = Array.isArray(value) ? value : spread ? [] : [value];
      yield* commands([...args.slice(0, i), ...items, ...args.slice(i + 1)], i, rows);
    }
    if (expanded) return;
  }
  yield args;
}

// Keep the argv boundary before expanding arrays. The suite uses both git(args, cwd) and
// git(cwd, args), and a directory can have exactly the same name as a Git command.
function gitArguments(call) {
  const args = call.arguments;
  const callee = ts.skipOuterExpressions(call.expression);
  const local = ts.isIdentifier(callee) && binding(callee);
  const parameters = local?.parameters ?? local?.initializer?.parameters;
  if (parameters) {
    const rest = parameters.findIndex((param) => param.dotDotDotToken);
    if (rest >= 0) return args.slice(rest);
    const argv = parameters.findIndex((param) => /^(?:args|argv)$/.test(param.name.text));
    if (argv >= 0) return args.slice(argv, argv + 1);
  }
  for (const arg of args) {
    if (ts.isSpreadElement(arg)) break;
    for (const value of values(arg, new Map())) {
      if (Array.isArray(value)) return [arg];
    }
  }
  // With no local declaration, members and gitOk take argv directly. A free git/gitIn
  // can also take a cwd or cwd and env before the command.
  if (!ts.isIdentifier(callee) || callee.text === "gitOk" || args.length < 2) return args;
  const first = literal(args[0]);
  if (ts.isSpreadElement(args[0]) || first === "init" || first.startsWith("-")) return args;
  if (args.length > 2 && !first && !literal(args[1]) && !ts.isSpreadElement(args[1]))
    return args.slice(2);
  if (!first || first.includes("/") || literal(args[1]) === "init") return args.slice(1);
  return args;
}

// Mark the offset before shell tokenization discards quotes, comments and command separators.
// The marker travels with the word, so quoted prose cannot shift a later command's location.
function checkShell(node, report) {
  const text = literal(node);
  const marked = text.replaceAll("init", (_, offset) => `init:${offset}:`);
  for (const words of simpleCommands(marked)) {
    const index = words.findIndex(
      (word) => !/^(?:\w+=|(?:env|command|exec|if|then|elif|else|while|until|do|!|\{)$)/.test(word),
    );
    if (index < 0 || basename(words[index]) !== "git") continue;
    const args = words.slice(index + 1);
    const match = /^init:(\d+):$/.exec(args[gitSubcommandIndex(args)]);
    if (match) report(node, Number(match[1]));
  }
}

function checkCall(call, report) {
  const name = calledName(call.expression);
  if (!GIT.has(name) && !PROCESS.has(name) && !SHELL.has(name)) return;
  const receiver = call.expression.expression;
  if (name === "exec" && receiver) {
    for (const value of values(receiver, new Map())) {
      if (
        value.kind === ts.SyntaxKind.RegularExpressionLiteral ||
        ((ts.isNewExpression(value) || ts.isCallExpression(value)) &&
          calledName(value.expression) === "RegExp")
      )
        return;
    }
  }
  const wrapper = GIT.has(name);
  for (const args of commands(wrapper ? gitArguments(call) : call.arguments)) {
    if (!args.length) continue;
    const words = args.map(literal);
    if (wrapper || basename(words[0]) === "git") {
      const start = wrapper ? 0 : 1;
      const command = start + gitSubcommandIndex(words.slice(start));
      if (words[command] === "init") report(args[command]);
    } else {
      if (SHELL.has(name) || name === "run" || name === "spawn" || name === "spawnSync") {
        checkShell(args[0], report);
      }
      if (/^(?:ba|da|z)?sh$/.test(basename(words[0]))) {
        const flag = words.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word));
        if (flag > 0 && args[flag + 1]) checkShell(args[flag + 1], report);
      }
    }
  }
}

function findings(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const sites = new Map();
  function report(site, offset = 0) {
    const start = site.getStart(source);
    let line = source.getLineAndCharacterOfPosition(start).line + 1;
    if (offset && site.getText(source).includes("\n")) {
      line += literal(site).slice(0, offset).split("\n").length - 1;
    }
    sites.set(start + offset, line);
  }
  function visit(node) {
    if (ts.isCallExpression(node)) checkCall(node, report);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...sites.values()]
    .sort((a, b) => a - b)
    .map(
      (line) =>
        `${file}:${line}: replace git init with initScratchGit from fixtures/git/scratch.ts`,
    );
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
  [TS, 'git("repo", "init");\nconst dir = `${tmp}/repo`;\ngit(dir, ["init"]);', [1, 3]],
  [MJS, 'git("worktree", ["init"]);', [1]],
  [
    TS,
    'function git(cwd: string, ...args: string[]) { run("git", args, { cwd }); }\ngit("add", "init");',
    [2],
  ],
  [
    MJS,
    `for (const [command, ...args] of [
    ["git", "init"],
    ["aletha", "init"],
    ["git", "-C", repo, "init", "--bare", origin],
  ]) spawnSync(command, args);`,
    [2, 4],
  ],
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
  [MJS, 'execSync("if true; then echo ok; else git init; fi");', [1]],
  [TS, 'execSync(`\necho "git init"\ngit init\n# git init\ngit init --bare\n`);', [3, 5]],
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
    const re = /git/;
    re.exec("git init");
    new RegExp("git").exec("git init");
    {
      const git = (...args: string[]) => run("git", args, { cwd });
      git("add", "init");
      git("rev-list", "init");
    }
    gitIn(["rev-list", "init"], repo);
    scratch.git("ls-tree", "init");
    for (const [cmd, ...args] of [["git", "status"], ["aletha", "init"]]) spawnSync(cmd, args);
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
