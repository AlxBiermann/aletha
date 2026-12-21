// Offline evaluation of transcript screening (L-4, #1152): an explicit workspace operation, no
// command, gate or hook. With the owner's consent for one call it reads the private files named,
// replays the production steps against the recordings (core, correction-transcript-replay.ts) and
// returns counts. It imports no decision client: nothing is sent, recorded, staged or written.
// docs/architecture/correction-loop.md, "Transcript replay".
import { createHash } from "node:crypto";
import {
  TranscriptReplayError,
  approvedRecordings,
  parseTranscriptLabels,
  parseTranscriptRecordings,
  replayTranscriptScreening,
  transcriptCandidates,
  transcriptReplayReport,
} from "@aletha/core";
import type { TranscriptReplayResult } from "@aletha/core";
import { privateWorkTree } from "./screen-access.ts";
import type { Git, ScreenRefusal } from "./screen-access.ts";
import { privateName, readPrivate, readSession } from "./transcript-file.ts";
import type { PrivateKind } from "./transcript-file.ts";

export interface TranscriptReplayOptions {
  /** Inside the repository whose private corrections cache holds the files. */
  readonly cwd: string;
  /** The caller's environment: what says CI, gate or proof run, and where git is. Nothing else. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The owner's consent, for this call only, to read the files named here: `true`. */
  readonly consent?: boolean | undefined;
  /** Basenames in `.aletha/.cache/corrections/`, each ending in `.json`; nothing is searched. */
  readonly sessions?: readonly string[] | undefined;
  readonly labels?: string | undefined;
  readonly recordings?: string | undefined;
}

/** Refused, or without the inputs a measurement needs, or the counts. */
export type TranscriptReplay =
  | ScreenRefusal
  | { readonly measured: false; readonly missing: readonly string[] }
  | (TranscriptReplayResult & { readonly report: readonly string[] });

/** The files one call names. */
interface Selection {
  readonly sessions: readonly string[];
  readonly labels: string;
  readonly recordings: string;
}

const CONSENT: ScreenRefusal = {
  refused: "no explicit consent to read private replay files",
  fix: "the owner consents for this call only, naming each file",
};
const TWICE: ScreenRefusal = {
  refused: "a file is named twice",
  fix: "name each session, the labels and the recordings once",
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Throws the refusal in `value`, else returns it: one way out of every step below. */
function accepted<T extends object | string>(value: T | ScreenRefusal): T {
  if (typeof value === "object" && "refused" in value) {
    throw new TranscriptReplayError(value.refused, value.fix);
  }
  return value;
}

/** The named files, each a basename ending in `.json`; or what is not named. */
function selected({
  sessions = [],
  labels,
  recordings,
}: TranscriptReplayOptions): Selection | string[] {
  const missing = [
    ...(sessions.length > 0 ? [] : ["sessions"]),
    ...(labels === undefined ? ["labels"] : []),
    ...(recordings === undefined ? ["recordings"] : []),
  ];
  if (missing.length > 0) return missing;
  const selection = {
    sessions: sessions.map((name) => accepted(privateName(name, "session"))),
    labels: accepted(privateName(labels, "labels")),
    recordings: accepted(privateName(recordings, "recordings")),
  };
  const names = [...selection.sessions, selection.labels, selection.recordings];
  // In any case: on a case-insensitive file system another case names the same file.
  if (new Set(names.map((name) => name.toLowerCase())).size < names.length) accepted(TWICE);
  return selection;
}

/** The replay of `selection` in the private cache of the work tree `top`. */
function replay(selection: Selection, top: string, git: Git): TranscriptReplay {
  const read = (name: string, kind: PrivateKind) =>
    accepted(readPrivate(top, git, name, kind)).text;
  const recordings = parseTranscriptRecordings(read(selection.recordings, "recordings"));
  // Without approved answers there is nothing to measure, so no label or session is opened.
  if (!approvedRecordings(recordings)) {
    return { measured: false, missing: ["approved recordings of a model"] };
  }
  const labels = parseTranscriptLabels(read(selection.labels, "labels"));
  const sessions = selection.sessions.map((name) =>
    transcriptCandidates(accepted(readSession(top, git, name))),
  );
  const result = replayTranscriptScreening(sessions, labels, recordings, sha256);
  return { ...result, report: transcriptReplayReport(result) };
}

/**
 * Evaluates transcript screening offline on the private files `options` names, in this order:
 * `consent` (exactly `true`); every file named, else what is missing, `not measured` and nothing
 * read; an ordinary shell in a git work tree, never CI, the gate or a proof; the recordings, which
 * must be approved ones of a model before the labels and sessions are opened; the replay. Any
 * fault refuses the whole replay with fixed texts, never a count.
 */
export function replayTranscripts(options: TranscriptReplayOptions): TranscriptReplay {
  if (options.consent !== true) return CONSENT;
  try {
    const selection = selected(options);
    if (Array.isArray(selection)) return { measured: false, missing: selection };
    const { top, git } = accepted(privateWorkTree(options.cwd, options.env, "replay"));
    return replay(selection, top, git);
  } catch (error) {
    if (!(error instanceof TranscriptReplayError)) throw error;
    return { refused: error.message, fix: error.fix };
  }
}
