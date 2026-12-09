// What the commands of `tools/ticket.mjs` share: their context, argument parsing, output, the
// wait loops' clock, the issue comment, and this checkout's worktrees.
import { join } from "node:path";
import { loadPolicy } from "../lib/policy.mjs";
import { ROOT, sleep } from "../lib/sh.mjs";
import { identityOf } from "./actor.mjs";
import { Refusal, ghOk, gitOk, withTempFile } from "./github.mjs";
import { refuseLocalTracker } from "./tracker/index.mjs";
import { GIT_DIRS, linkedWorktree, parseWorktrees } from "./worktree.mjs";

/** A wrong command line: the CLI prints the message and the usage. */
export class UsageError extends Error {}

/** Fields of listed `main-red` issues: `trustedMainRed` reads the labels and the author. */
export const RED_FIELDS = "number,title,labels,author";

function readPolicy() {
  try {
    return { policy: loadPolicy() };
  } catch (error) {
    return { error };
  }
}

/**
 * The `ctx` of command `name`: `policy`, `.aletha/policy.json` read on first use (a broken one
 * refuses), and `identity`, `identityOf` the policy and the command, settled on first use.
 */
export function commandContext(name) {
  let policy;
  let identity;
  const ctx = {
    get policy() {
      if (policy === undefined) {
        const loaded = readPolicy();
        if (loaded.error) throw new Refusal(loaded.error.message, "fix .aletha/policy.json");
        refuseLocalTracker(loaded.policy);
        policy = loaded.policy;
      }
      return policy;
    },
    get identity() {
      identity ??= identityOf(ctx.policy, name);
      return identity;
    },
  };
  return ctx;
}

export function say(text) {
  process.stdout.write(`${text}\n`);
}

/** The clock, sleep and output of `ship`'s wait loops (`tools/ticket/checks.mjs`). */
export const WAIT_OPS = { sleep, now: Date.now, say };

/** `--name value` for `valueFlags`, `--name` alone (true) for `switches`; the rest positional. */
export function parseArgs(argv, valueFlags = [], switches = []) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (switches.includes(name)) {
      flags[name] = true;
      continue;
    }
    if (!valueFlags.includes(name)) throw new UsageError(`unknown flag ${arg}`);
    const value = argv[++i];
    if (value === undefined || value === "") throw new UsageError(`${arg} needs a value`);
    flags[name] = value;
  }
  return { positional, flags };
}

export function issueNumber(raw) {
  const match = /^#?(\d+)$/.exec(raw ?? "");
  if (!match) throw new UsageError(`expected an issue number, got "${raw ?? ""}"`);
  return Number(match[1]);
}

export function markerPath(n, root = ROOT) {
  return join(root, ".aletha", ".cache", `blocked-${n}`);
}

/** Posts `text` as a comment on issue `n` of `repo`. */
export function postComment(repo, n, text) {
  withTempFile(text, (bodyFile) =>
    ghOk(["issue", "comment", String(n), "-R", repo, "--body-file", bodyFile]),
  );
}

/** This repository's worktrees (`parseWorktrees`); the first is the main checkout. */
export function worktrees() {
  return parseWorktrees(gitOk(["worktree", "list", "--porcelain", "-z"]));
}

/** The toplevel of the checkout these tools run in, as git spells it in `worktree list`. */
export function toplevel() {
  return gitOk(["rev-parse", "--show-toplevel"]).trim();
}

/** Whether these tools run in a linked worktree (`linkedWorktree`). */
export function inLinkedWorktree() {
  return linkedWorktree(gitOk(GIT_DIRS));
}
