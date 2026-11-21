// Advisory guard against shell commands that bypass the Trellis ship path, reveal a token, or
// switch `gh` to a stored login (#126).
// Library: checkCommand(cmd). CLI: Claude Code PreToolUse hook (JSON on stdin, deny JSON on
// stdout); hook input it cannot read or parse is denied.
//
// Advisory, not a control: it runs from the working tree, so the agent it guards can edit it, and
// it sees only the command line. Scripts a command runs (`bash x.sh`, `node x.mjs`) are not
// inspected and stay allowed. The real controls: agents act as the GitHub App
// `trellis-ai-workflow-agent` (no Administration permission, never a bypass actor); the `main`
// ruleset (`.github/ruleset-main.json`: required checks `gate`, `gate-exec`, `workflow-lint`, and
// the code owner's approval for everything the `protected-paths` job, which runs base-branch code,
// does not approve); and `tools/setup/github.mjs`, through which only the owner changes that
// ruleset and the repository settings, and which alone checks the bypass list.
import fs from "node:fs";

const SHIP = "`node tools/ticket.mjs ship`";
const PREFIX = "Trellis command guard: ";
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
// Words the shell reads before a command (`if gh …`, `do gh …`, `! gh …`, `{ gh …`).
const RESERVED = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{"]);
// Wrapper commands, each with the options whose separate value is not the wrapped program.
const WRAPPERS = new Map([
  ["command", []],
  ["exec", []],
  ["nohup", []],
  ["sudo", ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U"]],
  ["time", []],
  ["builtin", []],
  ["nice", ["-n"]],
  ["npx", ["-p", "--package"]],
  ["xargs", ["-a", "-d", "-E", "-I", "-J", "-L", "-n", "-P", "-R", "-S", "-s"]],
]);
const PNPM_RUNNERS = new Set(["exec", "dlx"]);
// env's options that take a separate value (BSD and GNU), so the value is not read as the program.
const ENV_VALUE_FLAGS = ["-u", "--unset", "-P", "-C", "--chdir", "-a", "--argv0"];
const DECLARATIONS = new Set(["export", "declare", "typeset", "local", "readonly"]);
const HOOKS_PATH = /core\.hookspath/i;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const API_MERGE = /pulls\/[^/\s]+\/merge\b|\b(mergePullRequest|enablePullRequestAutoMerge)\b/;
// Stands in for a command substitution inside a word, so a word built at run time stays visible.
const SUBSTITUTION = "$(…)";
const DYNAMIC_WORD = /[$`]/;
const MAX_DEPTH = 5;
const ALLOW = Object.freeze({ allowed: true, reason: null });

const REASONS = {
  merge: `\`gh pr merge\` and API merges are reserved for ${SHIP}; it enables auto-merge only when policy allows, and protected-path PRs wait for a human merge.`,
  settings: `changing rulesets, branch protection, workflows or repository settings is a human decision. Ask with \`node tools/ticket.mjs block <N> "<question>"\`; ship work with ${SHIP}.`,
  token: `\`gh auth token\` hands out the credential that can merge outside the ship path. Use \`gh\` commands directly and finish with ${SHIP}.`,
  authLogin: `\`gh auth login|logout|switch|setup-git|refresh\` changes which login \`gh\` and git act as; an agent session acts as the GitHub App, set up by \`node tools/identity/agent-session.mjs\`. Use \`gh\` and \`git\` directly and finish with ${SHIP}.`,
  identityEnv: `assigning GH_CONFIG_DIR, TRELLIS_REAL_GH or a GitHub token variable (GH_TOKEN, GITHUB_TOKEN, GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN) changes which login or which binary \`gh\` acts with; \`node tools/identity/agent-session.mjs\` sets the session's identity. Use \`gh\` directly and finish with ${SHIP}.`,
  force: `force-pushing is blocked. Integrate with \`git merge origin/main\`, then finish with ${SHIP}.`,
  pushNoVerify: `skipping the pre-push gate is blocked. Fix what the gate reports, then finish with ${SHIP}.`,
  pushMain: `pushing to main is blocked. Work on the ticket branch and finish with ${SHIP}.`,
  commitNoVerify: `\`git commit --no-verify\` / \`-n\` is blocked. Commit normally, fix what the hooks report, and finish with ${SHIP}.`,
  hooksPath: `changing core.hooksPath disables the Trellis git hooks. Keep them and finish with ${SHIP}.`,
  credential: `a credential helper's reply holds a token (\`app-token.mjs git-credential\`, \`git credential fill\`); git calls the helper, an agent never needs to. Use \`git\` and \`gh\` directly and finish with ${SHIP}.`,
  appTokenExec: `\`app-token.mjs exec\` runs only plain \`gh\` api/issue/label/pr/release/repo/run/search/workflow (no --jq, no \`--\` passing flags to git) and \`git\` fetch/ls-remote/push (no --upload-pack, --receive-pack, --exec), with no variable, substitution or expanded option word, no assignment but TRELLIS_APP_CONFIG, and never naming GH_TOKEN: the child holds the App's installation token. Finish with ${SHIP}.`,
  setupApply: `\`tools/setup/github.mjs --apply\` changes the repository settings and the \`main\` ruleset; only the owner runs it, in his own terminal. Run it without \`--apply\` to see the diff; when a setting must change, ask with \`node tools/ticket.mjs block <N> "<question>"\`; ship work with ${SHIP}.`,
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

// Splits argv into positional words and `[name, value]` options. `valueFlags` names the options
// that take a separate value; `--name=value` and attached short values (`-Ro/r`, `-sd@body`) are
// split as well. Options outside `valueFlags` get the value `null`.
function scanArgs(args, valueFlags) {
  const positional = [];
  const options = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) options.push([arg.slice(0, eq), arg.slice(eq + 1)]);
      else options.push([arg, valueFlags.has(arg) ? (args[++i] ?? "") : null]);
    } else if (arg.length > 1 && arg.startsWith("-")) {
      for (let j = 1; j < arg.length; j++) {
        const name = `-${arg[j]}`;
        if (valueFlags.has(name)) {
          options.push([name, j + 1 < arg.length ? arg.slice(j + 1) : (args[++i] ?? "")]);
          break;
        }
        options.push([name, null]);
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, options };
}

function optionValues(options, names) {
  return options.filter(([name]) => names.has(name)).map(([, value]) => value);
}

// Splits a shell command into simple-command word lists. Command substitutions ($(…), `…`) are
// returned separately in `nested` and leave `SUBSTITUTION` in their word. Quotes, escapes,
// comments, redirections and heredoc bodies are handled well enough for a guard; this is not a
// full shell parser. Separators (`;`, `&`, `|`, `(`, `)`, newline) end a simple command, so a
// subshell `( … )` reads like a group `{ …; }`.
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
        else if (cmd[i] === "$" && cmd[i + 1] === "(") {
          i = captureParen(i + 2);
          word += SUBSTITUTION;
        } else if (cmd[i] === "`") {
          i = captureBacktick(i + 1);
          word += SUBSTITUTION;
        } else word += cmd[i];
      }
    } else if (c === "$" && cmd[i + 1] === "(") {
      inWord = true;
      i = captureParen(i + 2);
      word += SUBSTITUTION;
    } else if (c === "`") {
      inWord = true;
      i = captureBacktick(i + 1);
      word += SUBSTITUTION;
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

// Skips the options of a wrapper; `valueFlags` take a separate value. Returns the next index.
function skipOptions(argv, start, valueFlags) {
  let i = start;
  while (i < argv.length && argv[i].startsWith("-") && argv[i] !== "-") {
    if (argv[i] === "--") return i + 1;
    i += valueFlags.includes(argv[i]) ? 2 : 1;
  }
  return i;
}

// Strips env assignments, shell reserved words and wrapper commands (`env`, `sudo`, `timeout 5`,
// `pnpm exec`, `npx`, `xargs`, …).
function resolveProgram(argv) {
  const assignments = [];
  let i = 0;
  for (;;) {
    while (i < argv.length && ASSIGNMENT.test(argv[i])) assignments.push(argv[i++]);
    const word = argv[i] ?? "";
    const name = basename(word);
    if (RESERVED.has(word)) i++;
    else if (name === "env") i = skipOptions(argv, i + 1, ENV_VALUE_FLAGS);
    else if (name === "timeout") i = skipOptions(argv, i + 1, []) + 1;
    else if (name === "pnpm" && PNPM_RUNNERS.has(argv[i + 1])) i = skipOptions(argv, i + 2, []);
    else if (WRAPPERS.has(name)) i = skipOptions(argv, i + 1, WRAPPERS.get(name));
    else return { assignments, program: name, args: argv.slice(i + 1) };
  }
}

// gh options that take a separate value, so their value is not read as a subcommand or endpoint.
const GH_VALUE_FLAGS = new Set([
  "-R",
  "--repo",
  "-h",
  "--hostname",
  "-X",
  "--method",
  "-H",
  "--header",
  "-f",
  "--raw-field",
  "-F",
  "--field",
  "--input",
  "-q",
  "--jq",
  "-t",
  "--template",
  "-p",
  "--preview",
  "--cache",
]);
const GH_FIELD_FLAGS = new Set(["-f", "--raw-field", "-F", "--field"]);
const GH_SETTINGS_ENDPOINT = /rulesets|branches\/\S+\/protection/;
// `<group> <command>` pairs and the reason they are denied with.
const GH_DENIED = new Map([
  ["pr merge", "merge"],
  ["workflow disable", "settings"],
  ["repo edit", "settings"],
]);
// `gh auth` subcommands that reveal or change the login gh and git act as (#126).
const AUTH_DENIED = new Map([
  ["token", "token"],
  ...["login", "logout", "switch", "setup-git", "refresh"].map((command) => [command, "authLogin"]),
]);

function isExpanded(word) {
  return DYNAMIC_WORD.test(word) || REAL_BRACE.test(word);
}

// After `auth`, or a group the shell expands, any word naming a denied subcommand: auth's own
// value options (`-u`, `-s`, `-r`, `--git-protocol`) are not in GH_VALUE_FLAGS, so a subcommand
// may follow their value (`gh auth -u X switch`). After `auth`, also any word the shell expands.
function checkGhAuth(group, words) {
  if (group !== "auth" && !isExpanded(group)) return null;
  for (const word of words) {
    if (AUTH_DENIED.has(word)) return deny(AUTH_DENIED.get(word));
    if (group === "auth" && isExpanded(word)) return deny("authLogin");
  }
  return null;
}

// The index of gh's group as cobra finds it: before the group, an option without `=` (other than
// --help, --version or a bundle of short flags) takes the next word, `--` included, so in
// `gh --force x --hostname=github.com auth setup-git` the group is `auth`. -1 when there is none.
function cobraGroupIndex(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) return i;
    const bare = !arg.includes("=") && arg !== "--help" && arg !== "--version";
    if (bare && (arg.startsWith("--") || arg.length === 2)) i++;
  }
  return -1;
}

// The `auth` verdict under both readings of the words before the group and the subcommand:
// GH_VALUE_FLAGS (every later word), and cobra's (only the subcommand word it finds).
function authVerdict(args, positional) {
  const verdict = checkGhAuth(positional[0] ?? "", positional.slice(1));
  if (verdict !== null) return verdict;
  const index = cobraGroupIndex(args);
  if (index === -1 || args[index] !== "auth") return null;
  const rest = args.slice(index + 1);
  const sub = cobraGroupIndex(rest);
  return sub === -1 ? null : checkGhAuth("auth", [rest[sub]]);
}

function checkGh(args) {
  const { positional, options } = scanArgs(args, GH_VALUE_FLAGS);
  const [group = "", command = ""] = positional;
  const denied = GH_DENIED.get(`${group} ${command}`);
  if (denied !== undefined) return deny(denied);
  if (group === "pr" && DYNAMIC_WORD.test(command)) return deny("merge");
  const auth = authVerdict(args, positional);
  if (auth !== null) return auth;
  if (group !== "api") return ALLOW;
  const endpoints = positional.slice(1);
  if (endpoints.some((endpoint) => GH_SETTINGS_ENDPOINT.test(endpoint))) return deny("settings");
  const request = [...endpoints, ...optionValues(options, GH_FIELD_FLAGS)];
  return request.some((text) => API_MERGE.test(text)) ? deny("merge") : ALLOW;
}

// curl and wget options that carry the URL or request body (inspected), and the other options that
// take a separate value (headers, method, output, …; not inspected).
const CURL_REQUEST_FLAGS = new Set([
  "-d",
  "--data",
  "--data-ascii",
  "--data-binary",
  "--data-raw",
  "--data-urlencode",
  "--json",
  "--url",
]);
const CURL_VALUE_FLAGS = new Set([
  ...CURL_REQUEST_FLAGS,
  ...["-H", "--header", "-X", "--request", "-o", "--output", "-u", "--user", "-A", "--user-agent"],
  ...["-e", "--referer", "-b", "--cookie", "-c", "--cookie-jar", "-w", "--write-out"],
]);
const WGET_REQUEST_FLAGS = new Set(["--post-data", "--body-data"]);
const WGET_VALUE_FLAGS = new Set([
  ...WGET_REQUEST_FLAGS,
  ...["--method", "--header", "-O", "--output-document", "-o", "--output-file"],
  ...["-U", "--user-agent", "--user", "--password"],
]);

// Denies an API merge in the URL or request body of a curl or wget call.
function checkHttp(args, valueFlags, requestFlags) {
  const { positional, options } = scanArgs(args, valueFlags);
  const request = [...positional, ...optionValues(options, requestFlags)];
  return request.some((text) => API_MERGE.test(text)) ? deny("merge") : ALLOW;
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
// Short options whose value can only be attached (`-uno`): the rest of the word is the value.
const COMMIT_ATTACHED_SHORT = "u";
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
        if (COMMIT_ATTACHED_SHORT.includes(arg[j])) break;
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

// Variables that select the login gh acts as, or the gh the session's wrapper runs (#126); the
// agent-session launcher sets them, nothing else.
const IDENTITY_ASSIGNMENT =
  /^(GH_CONFIG_DIR|GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|TRELLIS_REAL_GH)\+?=/;

// The assignments before the program and, for `export`/`declare`/…, among its arguments: a
// `core.hooksPath` change or an identity variable is denied.
function assignmentDenied({ assignments, program, args }) {
  const declared = DECLARATIONS.has(program) ? args.filter((arg) => ASSIGNMENT.test(arg)) : [];
  const all = [...assignments, ...declared];
  if (all.some((assignment) => HOOKS_PATH.test(assignment))) return deny("hooksPath");
  return all.some((assignment) => IDENTITY_ASSIGNMENT.test(assignment))
    ? deny("identityEnv")
    : null;
}

function checkArgv(argv, depth) {
  const resolved = resolveProgram(argv);
  const { program, args } = resolved;
  const assigned = assignmentDenied(resolved);
  if (assigned !== null) return assigned;
  if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
    return flag !== -1 && flag + 1 < args.length ? inspect(args[flag + 1], depth + 1) : ALLOW;
  }
  if (program === "eval") return inspect(args.join(" "), depth + 1);
  if (program === "gh") return checkGh(args);
  if (program === "git") return checkGit(args);
  if (program === "curl") return checkHttp(args, CURL_VALUE_FLAGS, CURL_REQUEST_FLAGS);
  if (program === "wget") return checkHttp(args, WGET_VALUE_FLAGS, WGET_REQUEST_FLAGS);
  return ALLOW;
}

// The App token helper `tools/identity/app-token.mjs` (#123): its `git-credential` reply and the
// child of its `exec` hold an installation token that can push and merge. The child inherits the
// caller's environment, so editor, pager, browser or ssh variables exported in an earlier command
// can still run a program there; the guard sees only this command line. `parse` drops quotes, so a
// quoted word reads like an unquoted one; a word with whitespace can only be quoted text and is
// treated as data, except a brace whose members are a whole call (`hidesSubcommand`) or that
// opens an option word under `exec` (`unsafeExecWord`).
const APP_TOKEN = "app-token.mjs";
const APP_TOKEN_STEM = "app-token";
const CONFIG_ASSIGNMENT = "TRELLIS_APP_CONFIG=";
const SCRIPT_RUNNERS = new Set(["node", "bun", "deno"]);
// What the shell may still expand in a word: a variable or substitution, a glob, a real brace
// (`{a,b}`, `{1..3}`; not `{`, `{}` or a brace group), a closed bracket class, a leading `~`.
const REAL_BRACE = /\{[^{}]*(,|\.\.)[^{}]*\}/;
const RUN_TIME_WORD = new RegExp(`[$\`*?]|${REAL_BRACE.source}|\\[[^\\]]+\\]|^~`);
// Subcommands of the helper that hand out the token.
const TOKEN_SUBCOMMAND = /git-credential|\bexec\b/;
const TOKEN_NAME = /GH_TOKEN|GITHUB_TOKEN/;
// All `exec` may run: these gh groups (`auth`, `alias`, `extension`, `config` stay out) and git's
// network commands, called by their plain name without global options.
const EXEC_GH_GROUPS = new Set([
  "api",
  "issue",
  "label",
  "pr",
  "release",
  "repo",
  "run",
  "search",
  "workflow",
]);
const EXEC_GIT_COMMANDS = new Set(["fetch", "ls-remote", "push"]);
// jq filters can read the environment (`env`, `$ENV`).
const GH_JQ_FLAGS = new Set(["-q", "--jq"]);
const GIT_ALIAS_CREDENTIAL = /alias\.[^=]*=.*credential/i;

// Names a program by its basename, ignoring case (macOS volumes are case-insensitive).
function isProgram(word, name) {
  return basename(word).toLowerCase() === name;
}

// node, bun or deno, also with a version (`npx node@24`).
function isRunner(word) {
  return SCRIPT_RUNNERS.has(basename(word).toLowerCase().replace(/@.*$/, ""));
}

// A single word the shell expands at run time; quoted text with whitespace is data.
function isRunTime(word) {
  return !/\s/.test(word) && RUN_TIME_WORD.test(word);
}

// A word naming the helper: its file name in any case (also in a quoted path with spaces), or a
// single word built at run time around "app-token".
function namesHelper(word) {
  const lower = word.toLowerCase();
  return basename(lower) === APP_TOKEN || (isRunTime(word) && lower.includes(APP_TOKEN_STEM));
}

// Brace members (`{a,b}`) that are a runner, the helper, or a token subcommand.
const RUNNER_MEMBER = /[{,]([^,{}]*\/)?(node|bun|deno)(@[^,}]*)?[,}]/i;
const HELPER_MEMBER = /[{,][^,{}\s]*app-token[^,{}\s]*[,}]/i;
const TOKEN_MEMBER = /[{,](git-credential|exec)[,}]/;

// A brace that expands to several words and so may carry a whole call: members naming the helper
// or a runner and a token subcommand, or the helper and a runner
// (`{node,tools/identity/app-token.mjs,git-credential,get}`), wherever it stands.
function hidesSubcommand(word) {
  if (!REAL_BRACE.test(word)) return false;
  const helper = HELPER_MEMBER.test(word);
  const runner = RUNNER_MEMBER.test(word);
  return (helper && runner) || ((helper || runner) && TOKEN_MEMBER.test(word));
}

// The segment's program word after assignments, shell keywords and known wrappers, with its index
// (-1 when there is none).
function programOf(argv) {
  const { program, args } = resolveProgram(argv);
  const index = program === "" ? -1 : argv.length - args.length - 1;
  return { index, word: argv[index] ?? "" };
}

function runsScript(word) {
  return isRunner(word) || isRunTime(word) || namesHelper(word);
}

// The word that runs a script: the program word when it is a runner, a run-time word or the
// helper, otherwise the first runner anywhere (behind a wrapper `resolveProgram` does not know,
// such as `arch -arm64`, `pnpm node` or `timeout -s KILL 5`); null when there is none.
function scriptRunner(argv, program) {
  if (program.index !== -1 && runsScript(program.word)) return program.index;
  const runner = argv.findIndex(isRunner);
  return runner === -1 ? null : runner;
}

// Index of git's subcommand after its global options.
function gitSubcommandIndex(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i += GIT_VALUE_GLOBALS.has(args[i]) ? 2 : 1;
  return i;
}

// The replace strings of an xargs call (`-I x`, `-Ix`, `-J x`, `-Jx`).
function xargsReplaceStrings(argv) {
  const strings = new Set();
  argv.forEach((word, i) => {
    const flag = /^-[IJ](.*)$/.exec(word);
    if (flag) strings.add(flag[1] === "" ? (argv[i + 1] ?? "") : flag[1]);
  });
  return strings;
}

// `xargs git …` may receive the subcommand or the operation on stdin or as its replace string
// (`-I`/`-J`), so git's subcommand must be a plain literal other than `credential` and the
// replace strings.
function xargsCredential(argv, program) {
  if (!isProgram(program.word, "git")) return false;
  const args = argv.slice(program.index + 1);
  const i = gitSubcommandIndex(args);
  const [sub = "", next = ""] = args.slice(i);
  if (!/^[a-z][a-z0-9-]*$/.test(sub) || xargsReplaceStrings(argv).has(sub)) return true;
  return sub === "credential" || next === "fill";
}

// `git credential fill` prints what the configured credential helpers answer; the git word may
// sit behind any wrapper, and an alias may spell it.
function isCredentialFill(argv) {
  const at = argv.findIndex((word) => isProgram(word, "git"));
  if (at === -1) return false;
  const args = argv.slice(at + 1);
  const i = gitSubcommandIndex(args);
  if (args.slice(0, i).some((arg) => GIT_ALIAS_CREDENTIAL.test(arg))) return true;
  const [sub = "", next = ""] = args.slice(i);
  if (sub === "credential") return next === "fill" || isRunTime(next);
  return isRunTime(sub) && next === "fill";
}

// Options that make git (or gh's git calls) run a program: `--upload-pack`, `--receive-pack`,
// `--exec`, also abbreviated as far as git accepts it, and ls-remote's `-u`.
function runsProgram(arg, command) {
  const lsRemote = command === "ls-remote";
  if (lsRemote && /^-[a-zA-Z]*u/.test(arg)) return true;
  return (
    isLongOption(arg, "--upload-pack", lsRemote ? 3 : 5) ||
    isLongOption(arg, "--receive-pack", 6) ||
    isLongOption(arg, "--exec", 3)
  );
}

// A word `exec` may not pass on: a variable or substitution, an option whose name the shell may
// still rewrite (a glob in a name without whitespace, or a brace opening the word or right after
// its option name, whitespace or not), one naming the token variable, or one that makes git run a
// program.
function unsafeExecWord(word, command) {
  if (/[$`]/.test(word) || TOKEN_NAME.test(word) || runsProgram(word, command)) return true;
  if (/^(-[^\s{]*)?\{/.test(word) && REAL_BRACE.test(word)) return true;
  const name = word.split("=")[0];
  return /^[-{]/.test(name) && !/\s/.test(name) && /[*?[]/.test(name);
}

// gh under `exec`: an allowed group, no jq filter, and no `--` that passes flags on to git.
function execGhAllowed(args) {
  const { positional, options } = scanArgs(args, GH_VALUE_FLAGS);
  if (args.includes("--") || options.some(([name]) => GH_JQ_FLAGS.has(name))) return false;
  return EXEC_GH_GROUPS.has(positional[0] ?? "");
}

// The command `app-token.mjs exec [--] <cmd…>` runs: only allowed gh and git calls, checked like
// any other command, without the words `unsafeExecWord` names.
function checkExecWrapped(argv, depth) {
  const [program = "", ...args] = argv;
  if (argv.some((word) => unsafeExecWord(word, args[0]))) return deny("appTokenExec");
  const allowed =
    program === "gh" ? execGhAllowed(args) : program === "git" && EXEC_GIT_COMMANDS.has(args[0]);
  return allowed ? checkSegment(argv, depth + 1) : deny("appTokenExec");
}

// `exec` after the helper word at `index`: no assignment before it but the App config (also
// behind wrappers), then the wrapped command.
function checkHelperExec(index, argv, depth) {
  const assigns = (word) => ASSIGNMENT.test(word) && !word.startsWith(CONFIG_ASSIGNMENT);
  if (argv.slice(0, index).some(assigns)) return deny("appTokenExec");
  const more = argv.slice(index + 2);
  return checkExecWrapped(more[0] === "--" ? more.slice(1) : more, depth);
}

// Whether the word after a candidate hands out the token or cannot be known. A named helper that
// is run may not take an expanded subcommand (a brace counts even around quoted text), a brace or
// input from xargs; a run-time word that is run may be the helper, so neither it nor its expanded
// subcommand may spell a token subcommand.
function subcommandDenied({ named, run, word, sub }, xargs) {
  if (sub === "git-credential") return true;
  const expandedSub = isRunTime(sub) || REAL_BRACE.test(sub);
  if (named) return run && (xargs || expandedSub || REAL_BRACE.test(word));
  const braceWord = REAL_BRACE.test(word) && TOKEN_SUBCOMMAND.test(word);
  return braceWord || (expandedSub && TOKEN_SUBCOMMAND.test(sub));
}

// One word of a segment: a named helper anywhere, or a run-time word at or after the word that
// runs a script (a runner, a run-time program word, or the helper itself).
function checkWord(word, index, segment, depth) {
  const run = segment.runner !== null && index >= segment.runner;
  const named = namesHelper(word);
  if (!named && !(run && isRunTime(word))) return ALLOW;
  const sub = segment.argv[index + 1] ?? "";
  if (subcommandDenied({ named, run, word, sub }, segment.xargs)) return deny("credential");
  return sub === "exec" ? checkHelperExec(index, segment.argv, depth) : ALLOW;
}

function checkAppToken(argv, depth) {
  const xargs = argv.some((word) => isProgram(word, "xargs"));
  const program = programOf(argv);
  if (isCredentialFill(argv) || argv.some(hidesSubcommand)) return deny("credential");
  if (xargs && xargsCredential(argv, program)) return deny("credential");
  const segment = { argv, xargs, runner: scriptRunner(argv, program) };
  for (const [index, word] of argv.entries()) {
    const verdict = checkWord(word, index, segment, depth);
    if (!verdict.allowed) return verdict;
  }
  return ALLOW;
}

// `tools/setup/github.mjs --apply` (#131) writes repository settings and the ruleset: the owner's
// step. The script is matched by its file name (`cd tools/setup && node github.mjs --apply`), so
// `--apply` after `tools/ticket/github.mjs` is denied too. Denied in any segment: the file name
// followed by `--apply`, whatever runs it (`npx tsx`, `nodejs`, `arch -arm64 $N`). Denied only in a
// segment that runs a script (a runner such as node behind any wrapper, a run-time program word,
// or the script itself), from the word that runs it on: the file name followed by a word the shell
// expands at run time or fed by xargs, a word the shell expands (it may name the script) followed
// by `--apply`, and `--apply` under xargs.
const SETUP_SCRIPT = /(^|\/)github\.mjs$/;

function isApply(word) {
  return word === "--apply" || word.startsWith("--apply=");
}

function namesSetup(word) {
  return SETUP_SCRIPT.test(word.toLowerCase());
}

// The words from the one that runs a script on, or null when the segment runs none.
function runWords(argv) {
  const program = programOf(argv);
  const runner = namesSetup(program.word) ? program.index : scriptRunner(argv, program);
  return runner === null ? null : argv.slice(runner);
}

// In a segment that runs a script: the file name followed by an expanded word or fed by xargs,
// an expanded word followed by `--apply`, or `--apply` under xargs.
function setupRunDenied(words, xargs) {
  const named = words.findIndex(namesSetup);
  if (named !== -1 && (xargs || words.slice(named + 1).some(isRunTime))) return true;
  const expanded = words.findIndex(isRunTime);
  if (expanded !== -1 && words.slice(expanded + 1).some(isApply)) return true;
  return xargs && words.some(isApply);
}

function checkSetup(argv) {
  const literal = argv.findIndex(namesSetup);
  if (literal !== -1 && argv.slice(literal + 1).some(isApply)) return deny("setupApply");
  const words = runWords(argv);
  const xargs = argv.some((word) => isProgram(word, "xargs"));
  return words !== null && setupRunDenied(words, xargs) ? deny("setupApply") : ALLOW;
}

// One simple command: the general rules, the setup rule, then the App token rules.
function checkSegment(argv, depth) {
  const verdict = checkArgv(argv, depth);
  if (!verdict.allowed) return verdict;
  const setup = checkSetup(argv);
  return setup.allowed ? checkAppToken(argv, depth) : setup;
}

function inspect(cmd, depth) {
  if (depth > MAX_DEPTH) return ALLOW;
  const { segments, nested } = parse(cmd);
  for (const argv of segments) {
    const verdict = checkSegment(argv, depth);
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

// Fails closed: a command it cannot read is denied, not waved through.
function hookVerdict() {
  let command;
  try {
    command = String(JSON.parse(fs.readFileSync(0, "utf8"))?.tool_input?.command ?? "");
  } catch (error) {
    return {
      allowed: false,
      reason: `${PREFIX}unreadable hook input (${error.message}); the command was not checked, so it is denied.`,
    };
  }
  return checkCommand(command);
}

if (import.meta.main) {
  const verdict = hookVerdict();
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
