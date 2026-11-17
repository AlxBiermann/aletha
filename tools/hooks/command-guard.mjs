// Best-effort guard against shell commands that bypass the Trellis ship path.
// Library: checkCommand(cmd). CLI: Claude Code PreToolUse hook (JSON on stdin, deny JSON on stdout).
import fs from "node:fs";

const SHIP = "`node tools/ticket.mjs ship`";
const PREFIX = "Trellis command guard: ";
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const WRAPPERS = new Set(["command", "exec", "nohup", "sudo", "time", "builtin", "nice"]);
const HOOKS_PATH = /core\.hookspath/i;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const API_MERGE = /pulls\/[^/\s]+\/merge\b|\b(mergePullRequest|enablePullRequestAutoMerge)\b/;
const MAX_DEPTH = 5;
const ALLOW = Object.freeze({ allowed: true, reason: null });

const REASONS = {
  merge: `\`gh pr merge\` and API merges are reserved for ${SHIP}; it enables auto-merge only when policy allows, and protected-path PRs wait for a human merge.`,
  settings: `changing rulesets or branch protection is a human decision. Ask with \`node tools/ticket.mjs block <N> "<question>"\`; ship work with ${SHIP}.`,
  force: `force-pushing is blocked. Integrate with \`git merge origin/main\`, then finish with ${SHIP}.`,
  pushNoVerify: `skipping the pre-push gate is blocked. Fix what the gate reports, then finish with ${SHIP}.`,
  pushMain: `pushing to main is blocked. Work on the ticket branch and finish with ${SHIP}.`,
  commitNoVerify: `\`git commit --no-verify\` / \`-n\` is blocked. Commit normally, fix what the hooks report, and finish with ${SHIP}.`,
  hooksPath: `changing core.hooksPath disables the Trellis git hooks. Keep them and finish with ${SHIP}.`,
};

function deny(key) {
  return { allowed: false, reason: PREFIX + REASONS[key] };
}

function basename(word) {
  return word.slice(word.lastIndexOf("/") + 1);
}

// True when `arg` is `full` or an unambiguous git-style abbreviation of it (at least `min` chars).
function isLongOption(arg, full, min) {
  const name = arg.split("=")[0];
  return name.length >= min && full.startsWith(name);
}

// Splits a shell command into simple-command word lists. Command substitutions ($(…), `…`) are
// returned separately in `nested`. Quotes, escapes, comments, redirections and heredoc bodies are
// handled well enough for a guard; this is not a full shell parser.
function parse(cmd) {
  const segments = [];
  const nested = [];
  const heredocs = [];
  let segment = [];
  let word = "";
  let inWord = false;
  let skipWord = false;

  const endWord = () => {
    if (inWord) {
      if (skipWord) skipWord = false;
      else segment.push(word);
    }
    word = "";
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (segment.length > 0) segments.push(segment);
    segment = [];
  };
  const captureParen = (start) => {
    let depth = 1;
    let i = start;
    for (; i < cmd.length; i++) {
      if (cmd[i] === "(") depth++;
      else if (cmd[i] === ")" && --depth === 0) break;
    }
    nested.push(cmd.slice(start, i));
    return i;
  };
  const captureBacktick = (start) => {
    const end = cmd.indexOf("`", start);
    const stop = end === -1 ? cmd.length : end;
    nested.push(cmd.slice(start, stop));
    return stop;
  };
  const readHeredocDelimiter = (start) => {
    let i = start;
    const stripTabs = cmd[i] === "-";
    if (stripTabs) i++;
    while (cmd[i] === " " || cmd[i] === "\t") i++;
    let delimiter = "";
    while (i < cmd.length && !/[\s;&|<>()]/.test(cmd[i])) {
      if (cmd[i] !== "'" && cmd[i] !== '"' && cmd[i] !== "\\") delimiter += cmd[i];
      i++;
    }
    if (delimiter) heredocs.push({ delimiter, stripTabs });
    return i - 1;
  };
  const skipHeredocBodies = (newlineIndex) => {
    let i = newlineIndex + 1;
    for (const { delimiter, stripTabs } of heredocs) {
      while (i < cmd.length) {
        const end = cmd.indexOf("\n", i);
        const stop = end === -1 ? cmd.length : end;
        const line = cmd.slice(i, stop);
        i = stop + 1;
        if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
      }
    }
    heredocs.length = 0;
    return i - 1;
  };

  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\") {
      if (cmd[i + 1] !== "\n") {
        word += cmd[i + 1] ?? "";
        inWord = true;
      }
      i++;
    } else if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      const stop = end === -1 ? cmd.length : end;
      word += cmd.slice(i + 1, stop);
      inWord = true;
      i = stop;
    } else if (c === '"') {
      inWord = true;
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
        if (cmd[i] === "\\" && i + 1 < cmd.length) word += cmd[++i];
        else if (cmd[i] === "$" && cmd[i + 1] === "(") i = captureParen(i + 2);
        else if (cmd[i] === "`") i = captureBacktick(i + 1);
        else word += cmd[i];
      }
    } else if (c === "$" && cmd[i + 1] === "(") {
      inWord = true;
      i = captureParen(i + 2);
    } else if (c === "`") {
      inWord = true;
      i = captureBacktick(i + 1);
    } else if (c === "#" && !inWord) {
      const end = cmd.indexOf("\n", i);
      i = end === -1 ? cmd.length : end - 1;
    } else if (c === "<" && cmd[i + 1] === "<" && cmd[i + 2] !== "<") {
      endWord();
      i = readHeredocDelimiter(i + 2);
    } else if (c === ">" || c === "<") {
      if (/^\d+$/.test(word)) inWord = false;
      endWord();
      while (/[<>&|]/.test(cmd[i + 1] ?? "")) i++;
      skipWord = true;
    } else if (c === "\n") {
      endSegment();
      if (heredocs.length > 0) i = skipHeredocBodies(i);
    } else if (";&|()".includes(c)) {
      endSegment();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word += c;
      inWord = true;
    }
  }
  endSegment();
  return { segments, nested };
}

// Strips env assignments and wrapper commands (`env`, `sudo`, `timeout 5`, …).
function resolveProgram(argv) {
  const assignments = [];
  let i = 0;
  for (;;) {
    while (i < argv.length && ASSIGNMENT.test(argv[i])) assignments.push(argv[i++]);
    const name = basename(argv[i] ?? "");
    if (name === "env") {
      i++;
      while (i < argv.length && argv[i].startsWith("-")) i += argv[i] === "-u" ? 2 : 1;
    } else if (name === "timeout") {
      i++;
      while (i < argv.length && argv[i].startsWith("-")) i++;
      i++;
    } else if (WRAPPERS.has(name)) {
      i++;
      while (i < argv.length && argv[i].startsWith("-")) i++;
    } else {
      return { assignments, program: name, args: argv.slice(i + 1) };
    }
  }
}

function checkGh(args) {
  const api = args.includes("api");
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "pr" && args[i + 1] === "merge") return deny("merge");
    if (API_MERGE.test(arg)) return deny("merge");
    if (api && (/rulesets/.test(arg) || /branches\/\S+\/protection/.test(arg))) {
      return deny("settings");
    }
  }
  return ALLOW;
}

const PUSH_VALUE_LONG = new Set(["--push-option", "--repo", "--receive-pack", "--exec"]);

function checkPush(args) {
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg === "--force" || isLongOption(arg, "--force-with-lease", 9) || arg === "--mirror") {
      return deny("force");
    }
    if (isLongOption(arg, "--no-verify", 9)) return deny("pushNoVerify");
    if (arg === "--all" || arg === "--branches") return deny("pushMain");
    if (arg.startsWith("--")) {
      if (PUSH_VALUE_LONG.has(arg)) i++;
    } else if (/^-[a-zA-Z]+$/.test(arg)) {
      for (const letter of arg.slice(1)) {
        if (letter === "f") return deny("force");
        if (letter === "o") {
          if (arg.endsWith("o")) i++;
          break;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  for (const refspec of positional.slice(1)) {
    if (refspec.startsWith("+")) return deny("force");
    const destination = refspec.slice(refspec.lastIndexOf(":") + 1);
    if (destination === "main" || destination === "refs/heads/main") return deny("pushMain");
  }
  return ALLOW;
}

const COMMIT_VALUE_SHORT = "mFcCt";
const COMMIT_VALUE_LONG = new Set([
  "--message",
  "--file",
  "--reuse-message",
  "--reedit-message",
  "--template",
  "--author",
  "--date",
  "--fixup",
  "--squash",
  "--trailer",
  "--cleanup",
]);

function checkCommit(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (isLongOption(arg, "--no-verify", 9)) return deny("commitNoVerify");
    if (arg.startsWith("--")) {
      if (COMMIT_VALUE_LONG.has(arg)) i++;
    } else if (/^-[a-zA-Z]/.test(arg)) {
      for (let j = 1; j < arg.length; j++) {
        if (arg[j] === "n") return deny("commitNoVerify");
        if (COMMIT_VALUE_SHORT.includes(arg[j])) {
          if (j === arg.length - 1) i++;
          break;
        }
      }
    }
  }
  return ALLOW;
}

const GIT_VALUE_GLOBALS = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);

function checkGit(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    const arg = args[i];
    if ((arg.startsWith("-c") || arg.startsWith("--config-env")) && HOOKS_PATH.test(arg)) {
      return deny("hooksPath");
    }
    if (GIT_VALUE_GLOBALS.has(arg)) {
      if ((arg === "-c" || arg === "--config-env") && HOOKS_PATH.test(args[i + 1] ?? "")) {
        return deny("hooksPath");
      }
      i += 2;
    } else {
      i++;
    }
  }
  const rest = args.slice(i + 1);
  switch (args[i]) {
    case "push":
      return checkPush(rest);
    case "commit":
      return checkCommit(rest);
    case "config":
      return rest.some((arg) => HOOKS_PATH.test(arg)) ? deny("hooksPath") : ALLOW;
    default:
      return ALLOW;
  }
}

function checkArgv(argv, depth) {
  const { assignments, program, args } = resolveProgram(argv);
  if (assignments.some((assignment) => HOOKS_PATH.test(assignment))) return deny("hooksPath");
  if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
    return flag !== -1 && flag + 1 < args.length ? inspect(args[flag + 1], depth + 1) : ALLOW;
  }
  if (program === "eval") return inspect(args.join(" "), depth + 1);
  if (program === "gh") return checkGh(args);
  if (program === "git") return checkGit(args);
  return ALLOW;
}

function inspect(cmd, depth) {
  if (depth > MAX_DEPTH) return ALLOW;
  const { segments, nested } = parse(cmd);
  for (const argv of segments) {
    const verdict = checkArgv(argv, depth);
    if (!verdict.allowed) return verdict;
  }
  for (const inner of nested) {
    const verdict = inspect(inner, depth + 1);
    if (!verdict.allowed) return verdict;
  }
  return ALLOW;
}

export function checkCommand(cmd) {
  return inspect(String(cmd), 0);
}

if (import.meta.main) {
  let command = "";
  try {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    command = String(input?.tool_input?.command ?? "");
  } catch (error) {
    process.stderr.write(`command-guard: unreadable hook input (${error.message})\n`);
  }
  const verdict = checkCommand(command);
  if (!verdict.allowed) {
    const output = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: verdict.reason,
      },
    };
    process.stdout.write(`${JSON.stringify(output)}\n`);
  }
}
