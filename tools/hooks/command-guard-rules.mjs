// Rules of the command guard (`tools/hooks/command-guard.mjs`) split off with #59 and #75, with
// their tables: the wrappers with a grammar of their own (`timeout`, `xargs`, the package
// runners), the command lines that the proof wrappers and the runners' shell options hand to a
// shell, and the `gh` calls denied by their words (`gh pr merge`, `gh repo edit` and its API form,
// settings endpoints, an alias definition, `gh auth status --show-token`, and every read of issue
// or pull-request comments, reviews or the timeline, #740). Pure functions over the words the
// guard's parser returns; the guard imports them and holds the reasons.

import { masked } from "./command-guard-parse.mjs";

/** Options of `timeout` (GNU and BSD) that take a separate value before the duration. */
const TIMEOUT_VALUE_FLAGS = ["-s", "--signal", "-k", "--kill-after"];
// xargs (GNU and BSD, #134): short options that take a value, attached or as the next word, also
// at the end of a cluster (`-n1`, `-tn 1`, `-0I x`); short options whose optional value can only
// be attached (`-i`, `-iR`); long options that take a value (`--max-args 1`, `--max-args=1`, also
// abbreviated); the replace strings `-I R`, `-J R`, `-i[R]` and `--replace[=R]`, by default `{}`.
const XARGS_VALUE_LETTERS = "adEIJLnPRSs";
const XARGS_OPTIONAL_LETTERS = "eil";
const XARGS_REPLACE_LETTERS = "IJi";
const XARGS_LONG_VALUES = [
  "--arg-file",
  "--delimiter",
  "--max-args",
  "--max-chars",
  "--max-procs",
  "--process-slot-var",
];
const XARGS_REPLACE = "--replace";
const DEFAULT_REPLACE = "{}";
const PACKAGE_FLAGS = ["-p", "--package"];
// Package runners: the subcommands that make them run a program (none: the runner itself does),
// their options that take a separate value, and whether any other first word is run as well
// (pnpm falls back to exec for a word that is not one of its commands).
const RUNNERS = new Map([
  ["npx", { subcommands: [], valueFlags: PACKAGE_FLAGS }],
  ["bunx", { subcommands: [], valueFlags: PACKAGE_FLAGS }],
  ["bun", { subcommands: ["x"], valueFlags: PACKAGE_FLAGS }],
  [
    "npm",
    { subcommands: ["exec", "x"], valueFlags: [...PACKAGE_FLAGS, "-w", "--workspace", "--prefix"] },
  ],
  ["pnpm", { subcommands: ["exec", "dlx"], valueFlags: ["--package"], fallback: true }],
]);
// Runner options whose value (npx, npm) or next word (pnpm) is a command line run by a shell.
const SHELL_FLAGS = new Set(["-c", "--call", "--shell-mode"]);
const CALL_PREFIX = "--call=";
// The proof wrappers that run the words after `--` with `bash -c`, by file name, with the
// subcommand that does (null: the script itself).
const PROOF_WRAPPERS = new Map([
  ["evidence.mjs", "run"],
  ["with-copy.mjs", null],
]);
// `gh <group> <command>` pairs and the reason key they are denied with. An alias (`set`,
// `import`) may later spell any denied command under a name the guard cannot know.
const GH_DENIED = new Map([
  ["pr merge", "merge"],
  ["workflow disable", "settings"],
  ["repo edit", "settings"],
  ["alias set", "alias"],
  ["alias import", "alias"],
]);
const TOKEN_FLAG = /^(-t|--show-token(=.*)?)$/;
// The repository endpoint itself (`repos/o/r`, `/repos/{owner}/{repo}`, `repositories/<id>`, with
// host or query).
const REPO_ENDPOINT =
  /^(https?:\/\/[^/]+)?\/?(repos\/[^/\s]+\/[^/\s?#]+|repositories\/[^/\s?#]+)\/?([?#].*)?$/;
const METHOD_FLAGS = new Set(["-X", "--method"]);
const BODY_FLAGS = new Set(["-f", "--raw-field", "-F", "--field", "--input"]);
const SETTINGS_ENDPOINT = /rulesets|branches\/\S+\/protection/;
// Reads of issue and pull-request comments, reviews and the timeline (#740): text from anyone,
// which reaches an agent only through `node tools/ticket.mjs answers <N>`. `-c`/`--comments` of
// `gh issue|pr view`, a `--json` field of `view|list|status`, a REST path (`issues/comments`,
// `issues/<n>/comments|timeline`, `pulls/comments`, `pulls/<n>/comments|reviews`, the commit
// comments `repos/o/r/comments` and `commits/<sha>/comments`, with host, leading slash or query;
// for `gh api`, `curl` and `wget`), a GraphQL query naming them or read from a file or stdin, and
// a `gh api` endpoint or GraphQL query the shell still expands, which the guard cannot read.
const COMMENT_FLAGS = new Set(["-c", "--comments"]);
const JSON_COMMANDS = new Set(["view", "list", "status"]);
const COMMENT_FIELDS = new Set(["comments", "reviews", "latestReviews"]);
const COMMENT_ENDPOINTS = [
  /(^|\/)(issues|pulls)\/([^/\s?#]+\/)?(comments|timeline|reviews)([/?#]|$)/,
  /(^|\/)(commits\/[^/\s?#]+|repos\/[^/\s?#]+\/[^/\s?#]+)\/comments([/?#]|$)/,
];
const COMMENT_QUERY = /comments|reviews|timelineItems/i;
const FILE_FIELD_FLAGS = new Set(["-F", "--field"]);
const QUERY_FIELD = "query=";
// The GraphQL endpoint as gh posts to it: `graphql`, `/graphql`, with host, GHES's `api/graphql`.
const GRAPHQL_ENDPOINT = /^(https?:\/\/[^/]+)?\/?(api\/)?graphql\/?([?#].*)?$/;
// What the shell still expands in a word: a variable, a substitution, a brace list or range.
const EXPANDED = /[$`]|\{[^{}]*(,|\.\.)[^{}]*\}/;
const API_MERGE = /pulls\/[^/\s]+\/merge\b|\b(mergePullRequest|enablePullRequestAutoMerge)\b/;

/** True for a word the shell still expands, judged on its copy with quoted characters masked. */
function isExpanded(word) {
  return EXPANDED.test(masked(word));
}

// An option value the shell still expands: judged on the word it came from, a separate word
// (`-f q`), a long option with `=` (`--field=q`) or an attached short one (`-fq`). The parser
// knows only that word; the others read unmasked, so the value counts only if all of them do.
function isExpandedValue(name, value) {
  return [value, `${name}=${value}`, `${name}${value}`].every(isExpanded);
}

/** True for a text naming a REST comment, review or timeline path. */
function isCommentPath(text) {
  return COMMENT_ENDPOINTS.some((pattern) => pattern.test(text));
}

/** True for a URL or request body that merges a pull request (REST or GraphQL). */
export function isApiMerge(text) {
  return API_MERGE.test(text);
}

/** The reason key for the URLs and request bodies of a curl or wget call, or undefined. */
export function requestRule(texts) {
  if (texts.some(isApiMerge)) return "merge";
  return texts.some(isCommentPath) ? "comments" : undefined;
}

function basename(word) {
  return word.slice(word.lastIndexOf("/") + 1);
}

/** Skips the options of a wrapper; `valueFlags` take a separate value. Returns the next index. */
export function skipOptions(argv, start, valueFlags) {
  let i = start;
  while (i < argv.length && argv[i].startsWith("-") && argv[i] !== "-") {
    if (argv[i] === "--") return i + 1;
    i += valueFlags.includes(argv[i]) ? 2 : 1;
  }
  return i;
}

// A short option letter of xargs at `k` in the word at `i`: the next index and the replace string
// it sets (null: none); undefined when the letter takes no value and the cluster goes on.
function xargsLetter(argv, i, k) {
  const [letter, rest] = [argv[i][k], argv[i].slice(k + 1)];
  const replaces = XARGS_REPLACE_LETTERS.includes(letter);
  if (XARGS_OPTIONAL_LETTERS.includes(letter)) {
    return { next: i + 1, replace: replaces ? rest || DEFAULT_REPLACE : null };
  }
  if (!XARGS_VALUE_LETTERS.includes(letter)) return undefined;
  const value = rest === "" ? (argv[i + 1] ?? "") : rest;
  return { next: rest === "" ? i + 2 : i + 1, replace: replaces ? value : null };
}

// One option word of xargs at `i` (`-tI x`, `-n1`, `--replace=R`, `--max-args 1`).
function xargsOption(argv, i) {
  const word = argv[i];
  if (word.startsWith("--")) {
    const [name, ...value] = word.split("=");
    const named = (full) => name.length > 2 && full.startsWith(name);
    if (named(XARGS_REPLACE)) return { next: i + 1, replace: value.join("=") || DEFAULT_REPLACE };
    const separate = value.length === 0 && XARGS_LONG_VALUES.some(named);
    return { next: separate ? i + 2 : i + 1, replace: null };
  }
  for (let k = 1; k < word.length; k++) {
    const option = xargsLetter(argv, i, k);
    if (option !== undefined) return option;
  }
  return { next: i + 1, replace: null };
}

/** The index of the program the `xargs` at `i` runs, and the replace strings of its options. */
function xargsCall(argv, i) {
  const replaces = [];
  let k = i + 1;
  while (k < argv.length && argv[k].startsWith("-") && argv[k] !== "-") {
    if (argv[k] === "--") return { start: k + 1, replaces };
    const option = xargsOption(argv, k);
    if (option.replace !== null) replaces.push(option.replace);
    k = option.next;
  }
  return { start: k, replaces };
}

/** The replace strings of every `xargs` call in `argv` (`-I R`, `-tI R`, `-JR`, `--replace=R`). */
export function xargsReplaces(argv) {
  return argv.flatMap((word, i) =>
    basename(word).toLowerCase() === "xargs" ? xargsCall(argv, i).replaces : [],
  );
}

/**
 * The index of the program that `timeout`, `xargs` or a package runner at `i` runs
 * (`timeout -s KILL 5`, `xargs -tn 1`, `npx`, `bunx`, `bun x`, `npm exec|x`, `pnpm exec|dlx`,
 * `pnpm <program>`), always after `i`; -1 when `argv[i]` is none of them or runs no program
 * (`npm install`, `pnpm --version`).
 */
export function commandStart(argv, i) {
  const name = basename(argv[i] ?? "");
  if (name === "timeout") return skipOptions(argv, i + 1, TIMEOUT_VALUE_FLAGS) + 1;
  if (name === "xargs") return xargsCall(argv, i).start;
  const runner = RUNNERS.get(name);
  if (runner === undefined) return -1;
  const next = argv[i + 1] ?? "";
  if (runner.subcommands.includes(next)) return skipOptions(argv, i + 2, runner.valueFlags);
  if (runner.subcommands.length === 0) return skipOptions(argv, i + 1, runner.valueFlags);
  return runner.fallback === true && /^[^-]/.test(next) ? i + 1 : -1;
}

/** The words after `--` as one command line, joined like `shellJoin` in tools/evidence.mjs. */
function shellJoin(words) {
  if (words.length === 1) return words[0];
  return words
    .map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}

function isProofWrapper(argv, i) {
  const sub = PROOF_WRAPPERS.get(basename(argv[i]).toLowerCase());
  return sub === null || (sub !== undefined && argv[i + 1] === sub);
}

/** The command line the first proof wrapper in `argv` runs: its words after `--`. */
function proofCommands(argv) {
  const at = argv.findIndex((_, i) => isProofWrapper(argv, i));
  const separator = at === -1 ? -1 : argv.indexOf("--", at + 1);
  return separator === -1 ? [] : [shellJoin(argv.slice(separator + 1))];
}

/** The shell strings of the package runners in `argv` (`npx -c '…'`, `pnpm exec -c '…'`). */
function runnerShells(argv) {
  return argv.flatMap((word, i) => {
    const start = RUNNERS.has(basename(word)) ? commandStart(argv, i) : -1;
    const shells = [];
    for (let k = i + 1; k < start; k++) {
      if (SHELL_FLAGS.has(argv[k])) shells.push(argv[k + 1] ?? "");
      else if (argv[k].startsWith(CALL_PREFIX)) shells.push(argv[k].slice(CALL_PREFIX.length));
    }
    return shells;
  });
}

/**
 * The command lines the simple commands `segments` hand to a shell besides `sh -c` and `eval`:
 * the words after `--` of `node tools/evidence.mjs run` and `with-copy.mjs`, and the shell
 * strings of the package runners. The guard checks them like any other command.
 */
export function wrappedCommands(segments) {
  return segments.flatMap((argv) => [...proofCommands(argv), ...runnerShells(argv)]);
}

/** The HTTP method of a `gh api` call: `-X`/`--method`, else POST with a body, else GET. */
function apiMethod(options) {
  const methods = options.filter(([name]) => METHOD_FLAGS.has(name));
  if (methods.length > 0) return (methods.at(-1)[1] ?? "").toUpperCase();
  return options.some(([name]) => BODY_FLAGS.has(name)) ? "POST" : "GET";
}

/** `gh auth` with `-t`/`--show-token`, also after `--` (`gh auth status --show-token`). */
function authRule(positional, options) {
  const words = [...positional, ...options.map(([name]) => name)];
  return words.some((word) => TOKEN_FLAG.test(word)) ? "token" : undefined;
}

/** A `gh issue|pr` call that reads comments: `view -c|--comments`, or a `--json` comment field. */
function commentRule(positional, options) {
  const command = positional[1] ?? "";
  if (command === "view" && options.some(([name]) => COMMENT_FLAGS.has(name))) return "comments";
  if (!JSON_COMMANDS.has(command)) return undefined;
  const json = options.filter(([name]) => name === "--json");
  const fields = json.flatMap(([, value]) => (value ?? "").split(","));
  return fields.some((field) => COMMENT_FIELDS.has(field.trim())) ? "comments" : undefined;
}

/**
 * True for a GraphQL query naming comments, reviews or the timeline, or one the guard cannot
 * read: from a file (`-F query=@file`, `--input`) or with a part the shell still expands.
 */
function graphqlReadsComments(options) {
  if (options.some(([name]) => name === "--input")) return true;
  return options.some(([name, value]) => {
    const field = value ?? "";
    if (!BODY_FLAGS.has(name) || !field.startsWith(QUERY_FIELD)) return false;
    const query = field.slice(QUERY_FIELD.length);
    if (COMMENT_QUERY.test(query) || isExpandedValue(name, field)) return true;
    return FILE_FIELD_FLAGS.has(name) && query.startsWith("@");
  });
}

/**
 * `gh api` on a settings endpoint or a write to the repository endpoint itself
 * (`gh api -X PATCH repos/o/r`, the API form of `gh repo edit`), or a read of comments.
 */
function apiRule(positional, options) {
  const endpoints = positional.slice(1);
  if (endpoints.some((word) => SETTINGS_ENDPOINT.test(word))) return "settings";
  if (endpoints.some((word) => isCommentPath(word) || isExpanded(word))) return "comments";
  const graphql = endpoints.some((word) => GRAPHQL_ENDPOINT.test(word));
  if (graphql && graphqlReadsComments(options)) return "comments";
  const repo = endpoints.some((word) => REPO_ENDPOINT.test(word));
  return repo && apiMethod(options) !== "GET" ? "settings" : undefined;
}

const GROUP_RULES = new Map([
  ["auth", authRule],
  ["api", apiRule],
  ["issue", commentRule],
  ["pr", commentRule],
]);

/**
 * The reason key of a `gh` call denied by its words, from its positional words and its
 * `[name, value]` options as the guard's `scanArgs` splits them, or undefined: a pair of
 * `GH_DENIED`, `gh auth status --show-token`, a settings endpoint, a write to the repository
 * endpoint itself, or a read of issue or pull-request comments.
 */
export function ghRule(positional, options) {
  const [group = "", command = ""] = positional;
  const denied = GH_DENIED.get(`${group} ${command}`);
  return denied ?? GROUP_RULES.get(group)?.(positional, options);
}
