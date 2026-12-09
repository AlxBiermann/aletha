// The request rules of the command guard, split off from `command-guard.mjs` (#872): `gh` (merges,
// settings, comment reads, aliases, `gh auth`) and the URL or request body of a `curl` or `wget`
// call. `ghVerdict`, `curlVerdict` and `wgetVerdict` return the key of the guard's `REASONS`, or
// null; the guard turns it into its deny message, and a key it does not know into `unknownRule`.
import { ghRule, isApiMerge, requestRule } from "./command-guard-rules.mjs";

const DYNAMIC_WORD = /[$`]/;
// A brace the shell expands (`{a,b}`, `{1..3}`; not `{`, `{}` or a brace group).
export const REAL_BRACE = /\{[^{}]*(,|\.\.)[^{}]*\}/;

// The verdict of a rule from `command-guard-rules.mjs`, which returns a reason key or undefined:
// undefined allows (null), a non-empty string is passed on as the key, anything else denies with
// `unknownRule`, so a rule that breaks its contract fails closed.
export function ruleVerdict(value) {
  if (value === undefined) return null;
  return typeof value === "string" && value !== "" ? value : "unknownRule";
}

// What one argument word adds to the scan: positional words, `[name, value]` options, and how many
// following words it took.
function scanned(positional, options, skip) {
  return { positional, options, skip };
}

// `--`: every later word is positional.
function endOfOptions(args, i) {
  const rest = args.slice(i + 1);
  return scanned(rest, [], rest.length);
}

// `--name=value`, or `--name` with the next word as its value when it takes one.
function longOption(arg, next, valueFlags) {
  const eq = arg.indexOf("=");
  if (eq !== -1) return scanned([], [[arg.slice(0, eq), arg.slice(eq + 1)]], 0);
  if (!valueFlags.has(arg)) return scanned([], [[arg, null]], 0);
  return scanned([], [[arg, next ?? ""]], 1);
}

// A cluster of short options (`-fo`, `-Ro/r`): the first one taking a value takes the rest of the
// word, or the next word when it ends the cluster.
function shortCluster(arg, next, valueFlags) {
  const options = [];
  for (let j = 1; j < arg.length; j++) {
    const name = `-${arg[j]}`;
    if (valueFlags.has(name)) {
      const attached = j + 1 < arg.length;
      options.push([name, attached ? arg.slice(j + 1) : (next ?? "")]);
      return scanned([], options, attached ? 0 : 1);
    }
    options.push([name, null]);
  }
  return scanned([], options, 0);
}

function scanWord(args, i, valueFlags) {
  const arg = args[i];
  if (arg === "--") return endOfOptions(args, i);
  if (arg.startsWith("--")) return longOption(arg, args[i + 1], valueFlags);
  if (arg.length > 1 && arg.startsWith("-")) return shortCluster(arg, args[i + 1], valueFlags);
  return scanned([arg], [], 0);
}

// Splits argv into positional words and `[name, value]` options. `valueFlags` names the options
// that take a separate value; `--name=value` and attached short values (`-Ro/r`, `-sd@body`) are
// split as well. Options outside `valueFlags` get the value `null`.
export function scanArgs(args, valueFlags) {
  const positional = [];
  const options = [];
  for (let i = 0; i < args.length; i++) {
    const word = scanWord(args, i, valueFlags);
    positional.push(...word.positional);
    options.push(...word.options);
    i += word.skip;
  }
  return { positional, options };
}

function optionValues(options, names) {
  return options.filter(([name]) => names.has(name)).map(([, value]) => value);
}

// gh options that take a separate value, so their value is not read as a subcommand or endpoint.
export const GH_VALUE_FLAGS = new Set([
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
  "--json",
]);
const GH_FIELD_FLAGS = new Set(["-f", "--raw-field", "-F", "--field"]);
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
    if (AUTH_DENIED.has(word)) return AUTH_DENIED.get(word);
    if (group === "auth" && isExpanded(word)) return "authLogin";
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

// The words after `gh`: the key of the guard's `REASONS` that denies them, or null.
export function ghVerdict(args) {
  const { positional, options } = scanArgs(args, GH_VALUE_FLAGS);
  const [group = "", command = ""] = positional;
  const denied = ruleVerdict(ghRule(positional, options));
  if (denied !== null) return denied;
  if (group === "pr" && DYNAMIC_WORD.test(command)) return "merge";
  const auth = authVerdict(args, positional);
  if (auth !== null) return auth;
  if (group !== "api") return null;
  const request = [...positional.slice(1), ...optionValues(options, GH_FIELD_FLAGS)];
  return request.some(isApiMerge) ? "merge" : null;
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

// An API merge, or a read of comments, in the URL or request body of a curl or wget call.
function checkHttp(args, valueFlags, requestFlags) {
  const { positional, options } = scanArgs(args, valueFlags);
  return ruleVerdict(requestRule([...positional, ...optionValues(options, requestFlags)]));
}

// The words after `curl`: the key of the guard's `REASONS` that denies them, or null.
export function curlVerdict(args) {
  return checkHttp(args, CURL_VALUE_FLAGS, CURL_REQUEST_FLAGS);
}

// The words after `wget`: the key of the guard's `REASONS` that denies them, or null.
export function wgetVerdict(args) {
  return checkHttp(args, WGET_VALUE_FLAGS, WGET_REQUEST_FLAGS);
}
