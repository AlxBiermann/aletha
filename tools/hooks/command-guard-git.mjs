// The `git` rules of the command guard, split off from `command-guard.mjs` (#867): a push that
// forces, skips the pre-push gate or targets main, a commit that skips the hooks, and a change of
// `core.hooksPath`. `gitVerdict` returns the key of the guard's `REASONS`, or null; the guard
// turns it into its deny message.

export const HOOKS_PATH = /core\.hookspath/i;

// True when `arg` is `full` or an unambiguous git-style abbreviation of it (at least `min` chars).
export function isLongOption(arg, full, min) {
  const name = arg.split("=")[0];
  return name.length >= min && full.startsWith(name);
}

// What one option word means to the scan: a denial (`reason`), the number of following words it
// takes as its value (`skip`), or a positional word.
const NO_VALUE = Object.freeze({ skip: 0 });
const ONE_VALUE = Object.freeze({ skip: 1 });
const POSITIONAL = Object.freeze({ skip: 0, positional: true });

function denied(reason) {
  return { reason, skip: 0 };
}

const PUSH_VALUE_LONG = new Set(["--push-option", "--repo", "--receive-pack", "--exec"]);

function isForce(arg) {
  return arg === "--force" || isLongOption(arg, "--force-with-lease", 9) || arg === "--mirror";
}

// A cluster of short push options (`-fu`, `-ovalue`): `-f` forces; `-o` takes the rest of the
// word, or the next word when it ends the cluster.
function pushShortCluster(arg) {
  for (const letter of arg.slice(1)) {
    if (letter === "f") return denied("force");
    if (letter === "o") return arg.endsWith("o") ? ONE_VALUE : NO_VALUE;
  }
  return NO_VALUE;
}

function pushWord(arg) {
  if (isForce(arg)) return denied("force");
  if (isLongOption(arg, "--no-verify", 9)) return denied("pushNoVerify");
  if (arg === "--all" || arg === "--branches") return denied("pushMain");
  if (arg.startsWith("--")) return PUSH_VALUE_LONG.has(arg) ? ONE_VALUE : NO_VALUE;
  if (/^-[a-zA-Z]+$/.test(arg)) return pushShortCluster(arg);
  return POSITIONAL;
}

// The refspecs after the remote: a `+` forces, a destination `main` pushes to main.
function refspecVerdict(refspecs) {
  for (const refspec of refspecs) {
    if (refspec.startsWith("+")) return "force";
    const destination = refspec.slice(refspec.lastIndexOf(":") + 1);
    if (destination === "main" || destination === "refs/heads/main") return "pushMain";
  }
  return null;
}

function pushVerdict(args) {
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    const word = pushWord(args[i]);
    if (word.reason !== undefined) return word.reason;
    if (word.positional === true) positional.push(args[i]);
    i += word.skip;
  }
  return refspecVerdict(positional.slice(1));
}

const COMMIT_VALUE_SHORT = "mFcCt";
// Short options whose value can only be attached (`-uno`, `-Skeyid`): the rest of the word is the
// value.
const COMMIT_ATTACHED_SHORT = "uS";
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

// A cluster of short commit options (`-anm`): `-n` skips the hooks; a value option takes the rest
// of the word, or the next word when it ends the cluster.
function commitShortCluster(arg) {
  for (let j = 1; j < arg.length; j++) {
    if (arg[j] === "n") return denied("commitNoVerify");
    if (COMMIT_VALUE_SHORT.includes(arg[j])) return j === arg.length - 1 ? ONE_VALUE : NO_VALUE;
    if (COMMIT_ATTACHED_SHORT.includes(arg[j])) return NO_VALUE;
  }
  return NO_VALUE;
}

function commitWord(arg) {
  if (isLongOption(arg, "--no-verify", 9)) return denied("commitNoVerify");
  if (arg.startsWith("--")) return COMMIT_VALUE_LONG.has(arg) ? ONE_VALUE : NO_VALUE;
  if (/^-[a-zA-Z]/.test(arg)) return commitShortCluster(arg);
  return NO_VALUE;
}

function commitVerdict(args) {
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const word = commitWord(args[i]);
    if (word.reason !== undefined) return word.reason;
    i += word.skip;
  }
  return null;
}

const GIT_VALUE_GLOBALS = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);

// Index of git's subcommand after its global options.
export function gitSubcommandIndex(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i += GIT_VALUE_GLOBALS.has(args[i]) ? 2 : 1;
  return i;
}

// A global `-c` or `--config-env` that sets core.hooksPath, attached or as the next word.
function setsHooksPath(arg, value) {
  const config = arg.startsWith("-c") || arg.startsWith("--config-env");
  if (config && HOOKS_PATH.test(arg)) return true;
  return (arg === "-c" || arg === "--config-env") && HOOKS_PATH.test(value ?? "");
}

function globalsSetHooksPath(args) {
  for (let i = 0; i < args.length && args[i].startsWith("-");) {
    if (setsHooksPath(args[i], args[i + 1])) return true;
    i += GIT_VALUE_GLOBALS.has(args[i]) ? 2 : 1;
  }
  return false;
}

const SUBCOMMANDS = new Map([
  ["push", pushVerdict],
  ["commit", commitVerdict],
  ["config", (rest) => (rest.some((arg) => HOOKS_PATH.test(arg)) ? "hooksPath" : null)],
]);

// The words after `git`: the key of the guard's `REASONS` that denies them, or null.
export function gitVerdict(args) {
  if (globalsSetHooksPath(args)) return "hooksPath";
  const i = gitSubcommandIndex(args);
  const verdict = SUBCOMMANDS.get(args[i] ?? "");
  return verdict === undefined ? null : verdict(args.slice(i + 1));
}
