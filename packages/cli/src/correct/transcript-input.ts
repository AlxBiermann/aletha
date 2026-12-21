// The private session input of L-4 (#1149): with explicit consent for one call, one named,
// already normalized session (#1145) from the private corrections cache, prepared next to the
// standard correction queue as one immutable snapshot for local-only analysis (#235) by the
// loopback model a trusted policy names. Read only: nothing is sent, run, fetched or written, and
// no client or credential is made or looked up; transcript-screen.ts asks, transcript.ts is the
// command. docs/architecture/correction-loop.md, "Private session input".
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { CORRECTIONS_PATH, DEFAULT_BASE, transcriptCandidates } from "@aletha/core";
import type { Correction, Policy, TranscriptCandidate } from "@aletha/core";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { CorrectFailure, queueIn, readQueue } from "./queue.ts";
import { fsFailure, trustedRepository } from "./screen-access.ts";
import type { ScreenRefusal, TrustPurpose } from "./screen-access.ts";
import { SESSION_FOLDER, privateName, readSession } from "./transcript-file.ts";

type LocalModel = Extract<NonNullable<Policy["decisionModel"]>, { provider: "local" }>;

/** A policy whose decision model is a local one, on a loopback `baseUrl` (`parsePolicy`). */
export type LocalPolicy = Policy & { readonly decisionModel: LocalModel };

export interface TranscriptInputOptions {
  /** Where to look for the repository; a subfolder of its work tree works too. */
  readonly cwd: string;
  /** The caller's environment: what says CI, gate or proof run, and where git is. Nothing else. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Explicit consent, for this call only, to read the one session `session` names: `true`. */
  readonly consent?: boolean | undefined;
  /** The session file's basename in `.aletha/.cache/corrections/`, ending in `.json`. */
  readonly session?: string | undefined;
}

/** The standard queue as read before the run. */
export interface TranscriptQueue {
  /** `sha256:<hex>` of its text; a missing queue is the empty one. */
  readonly revision: string;
  /** `missing`, or the file's device, inode, size and time: another file of equal text differs. */
  readonly identity: string;
  readonly entries: readonly Correction[];
}

/** The standard queue with its text, which an append keeps byte for byte. */
interface QueueSnapshot {
  readonly text: string;
  readonly queue: TranscriptQueue;
}

/** One prepared session, bound to what it was checked against; deeply frozen, in memory only. */
export interface TranscriptInput {
  /** The work tree whose trusted policy, queue and private cache were read. */
  readonly worktree: string;
  /** The policy committed on the trusted base, the opt-in this preparation was checked against. */
  readonly policy: LocalPolicy;
  readonly queue: TranscriptQueue;
  /** One per human turn of the session, in its order (`transcriptCandidates`). */
  readonly candidates: readonly TranscriptCandidate[];
}

/** Why nothing was prepared and how to go on: fixed texts that quote no input. */
export type TranscriptInputRefusal = ScreenRefusal;

const OPT_IN = `opt in on main: a reviewed change to ${DEFAULT_POLICY_PATH} that names a local decisionModel on a loopback baseUrl and lists the file in protectedPaths`;

const NONLOCAL = {
  refused: 'L-4 runs locally: set decisionModel.provider to "local"',
  fix: OPT_IN,
};

const isLocal = (policy: Policy): policy is LocalPolicy =>
  policy.decisionModel?.provider === "local";

/** The member `key` of `value` when that is an object, else undefined. */
const member = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * L-4's opt-in: a local decision model only, never a hosted one, whatever access it has. A base
 * policy file that is invalid but names a `decisionModel` with another or no provider gets the
 * same nonlocal refusal; it stays refused either way.
 */
const LOCAL: TrustPurpose<LocalPolicy> = {
  verb: "prepare",
  optIn: OPT_IN,
  opts: (base) => (isLocal(base) ? base : NONLOCAL),
  invalid: (raw) => {
    const model = member(raw, "decisionModel");
    const other = typeof model === "object" && model !== null;
    return other && member(model, "provider") !== "local" ? NONLOCAL : null;
  },
};

const QUEUE_FIX = `keep ${CORRECTIONS_PATH} a regular file with one name in the work tree's own ${dirname(CORRECTIONS_PATH)}/ folder`;

const REFUSED = {
  consent: {
    refused: "no explicit consent to read a private session",
    fix: `consent for this run only, naming one session file in ${SESSION_FOLDER}/`,
  },
  tracker: {
    refused: `local task mode: tracker.adapter is "local" in the work tree's ${DEFAULT_POLICY_PATH}`,
    fix: `prepare with the policy main has: git restore --source ${DEFAULT_BASE} ${DEFAULT_POLICY_PATH}`,
  },
  alias: {
    refused: `${CORRECTIONS_PATH} is a link, has more than one name or is not a regular file`,
    fix: QUEUE_FIX,
  },
  queue: {
    refused: `${CORRECTIONS_PATH} is unreadable or invalid`,
    fix: "run aletha correct check and correct each line it names",
  },
  changed: {
    refused: `${CORRECTIONS_PATH} changed while it was read`,
    fix: "run again once nothing writes the queue",
  },
} as const satisfies Record<string, ScreenRefusal>;

/** The queue's identity as `lstat` sees it: `missing`, or device, inode, size and time. */
function queueIdentity(top: string): string {
  const entry = lstatSync(join(top, CORRECTIONS_PATH), { throwIfNoEntry: false });
  if (entry === undefined) return "missing";
  if (!entry.isFile() || entry.nlink !== 1) return "alias";
  return [entry.dev, entry.ino, entry.size, entry.mtimeMs].join(":");
}

/** The standard queue at `top`, read by the shared reader, a missing one as empty; or why not. */
function readStandardQueue(top: string): QueueSnapshot | ScreenRefusal {
  const folder = lstatSync(join(top, dirname(CORRECTIONS_PATH)), { throwIfNoEntry: false });
  const identity = queueIdentity(top);
  if (folder?.isDirectory() !== true || identity === "alias") return REFUSED.alias;
  let read: { text: string; entries: Correction[] };
  try {
    read = readQueue(queueIn(top), { command: "correct", consequence: "nothing prepared" });
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    return REFUSED.queue;
  }
  if (queueIdentity(top) !== identity) return REFUSED.changed;
  const revision = `sha256:${createHash("sha256").update(read.text).digest("hex")}`;
  return { text: read.text, queue: { revision, identity, entries: read.entries } };
}

/**
 * The standard queue under the state root `top` (the work tree, which holds the policy): refused
 * when it or its folder is a link, it has another name or is no regular file, it changed while
 * read, or it is unreadable or invalid. A failing file system call is a refusal too.
 */
export function queueSnapshot(top: string): QueueSnapshot | ScreenRefusal {
  try {
    return readStandardQueue(top);
  } catch (error) {
    if (!fsFailure(error)) throw error;
    return REFUSED.queue;
  }
}

/** `value` with every object in it frozen, in place. */
function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const inner of Object.values(value) as unknown[]) frozen(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * Prepares one private session for local-only analysis, or says why not, in this order: explicit
 * `consent` (exactly `true`); one `session` basename ending in `.json`; `trustedRepository`,
 * whose base policy must name a local decision model (the nonlocal refusal comes before any
 * other model check, and no access, key or endpoint is tried); no local tracker in the work
 * tree's policy either; the standard queue, no alias, valid; the session in the private cache,
 * checked by `readSession`. Releases one deeply frozen snapshot binding the work tree, that
 * policy, the queue's revision and entries, and the session's candidates; a refusal releases
 * nothing.
 */
export function prepareTranscriptInput(
  options: TranscriptInputOptions,
): TranscriptInput | TranscriptInputRefusal {
  if (options.consent !== true) return REFUSED.consent;
  const name = privateName(options.session, "session");
  if (typeof name !== "string") return name;
  const trusted = trustedRepository(options.cwd, options.env, LOCAL);
  if ("refused" in trusted) return trusted;
  if (trusted.workTree.tracker?.adapter === "local") return REFUSED.tracker;
  const standard = queueSnapshot(trusted.top);
  if ("refused" in standard) return standard;
  const session = readSession(trusted.top, trusted.git, name);
  if ("refused" in session) return session;
  const { top: worktree, policy } = trusted;
  return frozen({
    worktree,
    policy,
    queue: standard.queue,
    candidates: transcriptCandidates(session),
  });
}
